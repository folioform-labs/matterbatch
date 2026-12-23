import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scanVault, planOps, applyPlan } from "./scan.js";
import { summarizeChanges } from "./ops.js";
import {
  FREE_APPLY_LIMIT,
  PaywallError,
  activateLicense,
  deactivateLicense,
  enforceApplyLimit,
  getLicenseStatus,
} from "./license.js";
import { deleteRecipe, getRecipe, listRecipes, saveRecipe } from "./recipes.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_DIR = path.join(__dirname, "..", "ui");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

function send(res, status, body, type = "application/json; charset=utf-8") {
  const data = typeof body === "string" ? body : JSON.stringify(body, null, 2);
  res.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-store",
  });
  res.end(data);
}

async function licensePayload() {
  const s = await getLicenseStatus();
  return {
    edition: s.edition,
    licenseId: s.licenseId || null,
    storedInvalid: !!s.storedInvalid,
    offline: !!s.offline,
    reason: s.reason || null,
    message: s.message || null,
    freeApplyLimit: FREE_APPLY_LIMIT,
  };
}

export async function startServer({ root, port = 8787 }) {
  const resolved = path.resolve(root);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://127.0.0.1:${port}`);
      const p = url.pathname;

      // Basic cross-site protection: only accept requests addressed to localhost.
      const host = String(req.headers.host || "").split(":")[0];
      if (!["127.0.0.1", "localhost", "[::1]"].includes(host)) {
        return send(res, 403, { error: "Forbidden host" });
      }

      if (req.method === "GET" && p === "/api/health") {
        return send(res, 200, { ok: true, root: resolved });
      }

      if (req.method === "GET" && p === "/api/license") {
        return send(res, 200, await licensePayload());
      }

      if (req.method === "POST" && p === "/api/license/activate") {
        const body = await readBody(req);
        const r = await activateLicense(body.key);
        if (!r.ok) return send(res, 400, { error: r.message, reason: r.reason });
        return send(res, 200, { ok: true, ...(await licensePayload()) });
      }

      if (req.method === "POST" && p === "/api/license/deactivate") {
        const d = await deactivateLicense();
        return send(res, 200, { ok: true, remote: d.remote, ...(await licensePayload()) });
      }

      if (req.method === "GET" && p === "/api/scan") {
        const report = await scanVault(resolved);
        return send(res, 200, {
          root: report.root,
          fileCount: report.fileCount,
          keys: report.keys,
          rows: report.rows.map(({ file, hasFrontmatter, keys, data }) => ({
            file,
            hasFrontmatter,
            keys,
            data,
          })),
        });
      }

      if (req.method === "POST" && p === "/api/plan") {
        const body = await readBody(req);
        if (!Array.isArray(body.ops) || !body.ops.length) {
          return send(res, 400, { error: "ops array required" });
        }
        const results = await planOps(resolved, body.ops);
        const summary = summarizeChanges(results);
        const lic = await licensePayload();
        return send(res, 200, {
          summary,
          edition: lic.edition,
          freeApplyLimit: FREE_APPLY_LIMIT,
          results: results.map((r) => ({
            file: r.file,
            error: r.error || null,
            wouldChange: r.wouldChange,
            changes: r.changes,
            beforePreview: r.beforePreview,
            afterPreview: r.afterPreview,
          })),
        });
      }

      if (req.method === "POST" && p === "/api/apply") {
        const body = await readBody(req);
        let ops = body.ops;
        if (body.recipe) {
          const recipe = await getRecipe(String(body.recipe)); // Pro-gated
          ops = recipe.ops;
        }
        if (!Array.isArray(ops) || !ops.length) {
          return send(res, 400, { error: "ops array required" });
        }
        const results = await planOps(resolved, ops);
        // Code-level paywall: throws PaywallError (HTTP 402) before anything is written.
        const gate = await enforceApplyLimit(results);
        const backupDir = path.join(resolved, ".matterbatch-backup");
        const applied = await applyPlan(results, { dryRun: false, backupDir });
        const summary = summarizeChanges(applied);
        return send(res, 200, {
          summary,
          edition: gate.edition,
          backupDir,
          written: applied.filter((r) => r.written).map((r) => r.file),
        });
      }

      if (p === "/api/recipes" || p.startsWith("/api/recipes/")) {
        if (req.method === "GET" && p === "/api/recipes") {
          return send(res, 200, { recipes: await listRecipes() });
        }
        if (req.method === "POST" && p === "/api/recipes") {
          const body = await readBody(req);
          const saved = await saveRecipe(body.name, body.ops);
          return send(res, 200, { ok: true, recipe: saved });
        }
        if (req.method === "DELETE" && p.startsWith("/api/recipes/")) {
          const name = decodeURIComponent(p.slice("/api/recipes/".length));
          return send(res, 200, { ok: true, deleted: await deleteRecipe(name) });
        }
        return send(res, 405, { error: "Method not allowed" });
      }

      // static UI (resolve under uiRoot; strip leading separators so "/…" cannot escape on POSIX/Windows)
      let rel = p === "/" ? "index.html" : p;
      rel = path.normalize(rel).replace(/^(\.[.][/\\])+/, "").replace(/^[/\\]+/, "");
      const uiRoot = path.resolve(UI_DIR);
      const filePath = path.resolve(uiRoot, rel || "index.html");
      if (filePath !== uiRoot && !filePath.startsWith(uiRoot + path.sep)) {
        return send(res, 403, "Forbidden", "text/plain");
      }
      const data = await fs.readFile(filePath);
      const ext = path.extname(filePath);
      return send(res, 200, data.toString("utf8"), MIME[ext] || "application/octet-stream");
    } catch (err) {
      if (err instanceof PaywallError) {
        return send(res, 402, { error: err.message, code: err.code, ...err.details, written: [] });
      }
      if (err instanceof SyntaxError) return send(res, 400, { error: "Invalid JSON body" });
      if (/^No saved recipe/.test(err.message) || /Recipe/.test(err.message)) {
        return send(res, 400, { error: err.message });
      }
      if (err.code === "ENOENT") return send(res, 404, { error: "Not found" });
      console.error(err);
      send(res, 500, { error: err.message || String(err) });
    }
  });

  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", resolve);
    });
  } catch (err) {
    if (err.code === "EADDRINUSE") {
      console.error(`Port ${port} is already in use. Start MatterBatch on another port, e.g.: node bin/matterbatch.js serve --root <dir> --port ${port + 1}`);
      process.exit(1);
    }
    throw err;
  }
  const lic = await licensePayload();
  console.log(`MatterBatch UI  http://127.0.0.1:${port}`);
  console.log(`Vault root      ${resolved}`);
  console.log(
    lic.edition === "pro"
      ? "Edition         Pro (unlimited apply, saved recipes)"
      : `Edition         Free (apply up to ${FREE_APPLY_LIMIT} files per run; Pro license unlocks unlimited)`
  );
  console.log("Press Ctrl+C to stop.");
  return server;
}
