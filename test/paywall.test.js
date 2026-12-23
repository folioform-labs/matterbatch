import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs/promises";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, "..");
const BIN = path.join(PKG, "bin", "matterbatch.js");
const SAMPLE = path.join(PKG, "test-fixtures", "sample-vault");

// Isolate license/recipe storage from the real home directory.
const cfgRoot = await fs.mkdtemp(path.join(os.tmpdir(), "mb-test-cfg-"));
process.env.MATTERBATCH_CONFIG_DIR = path.join(cfgRoot, "default");

const { startServer } = await import("../src/server.js");
const { startMockPolar } = await import("./mock-polar.mjs");

// Pro keys come from a local mock of Polar's customer-portal license API (no real Polar key exists yet).
const polar = await startMockPolar();
process.env.MATTERBATCH_POLAR_API_BASE = polar.url;
process.env.MATTERBATCH_POLAR_ORGANIZATION_ID = polar.state.organizationId;
const validKey = "TESTPRO-AAAA-BBBB-CCCC-0001";
polar.addKey(validKey);
const licenseTest = {};

async function freshVault(n = 6) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mb-test-vault-"));
  if (n === "sample") {
    await fs.cp(SAMPLE, dir, { recursive: true });
    return dir;
  }
  for (let i = 0; i < n; i++) {
    await fs.writeFile(path.join(dir, "note-" + i + ".md"), "---\ntitle: Note " + i + "\nstatus: draft\n---\n\nBody " + i + "\n");
  }
  return dir;
}

async function snapshot(dir) {
  const out = {};
  for (const f of (await fs.readdir(dir)).sort()) {
    const full = path.join(dir, f);
    if ((await fs.stat(full)).isFile()) out[f] = await fs.readFile(full, "utf8");
  }
  return out;
}

async function countWith(dir, needle) {
  const snap = await snapshot(dir);
  return Object.values(snap).filter((t) => t.includes(needle)).length;
}

function cli(args, cfg, extraEnv = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      env: { ...process.env, MATTERBATCH_CONFIG_DIR: cfg, ...extraEnv },
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

function cfgDir(name) {
  return path.join(cfgRoot, name);
}

async function withServer(root, cfg, fn) {
  const prev = process.env.MATTERBATCH_CONFIG_DIR;
  process.env.MATTERBATCH_CONFIG_DIR = cfg;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const server = await startServer({ root, port });
  const base = "http://127.0.0.1:" + port;
  const api = async (method, p, body) => {
    const res = await fetch(base + p, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json() };
  };
  try {
    return await fn(api);
  } finally {
    server.close();
    process.env.MATTERBATCH_CONFIG_DIR = prev;
  }
}

const DOWN = { MATTERBATCH_POLAR_API_BASE: "http://127.0.0.1:9" }; // nothing listens here -> connection refused

/* ---------------- Free edition ---------------- */

test("free: CLI dry-run preview stays unlimited and writes nothing", async () => {
  const v = await freshVault(6);
  const before = await snapshot(v);
  const r = await cli(["set", "--root", v, "--key", "status", "--value", "published"], cfgDir("free-dry"));
  assert.equal(r.code, 0);
  assert.match(r.stdout, /DRY RUN/);
  assert.match(r.stdout, /Files touched: 6/);
  assert.deepEqual(await snapshot(v), before);
});

test("free: CLI apply within limit (3 files) works", async () => {
  const v = await freshVault("sample");
  const r = await cli(["rename", "--root", v, "--from", "tags", "--to", "keywords", "--apply"], cfgDir("free-cli-ok"));
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /APPLIED/);
  const alpha = await fs.readFile(path.join(v, "projects/alpha.md"), "utf8");
  assert.match(alpha, /keywords:/);
});

test("free: CLI apply over limit (6 files) is refused and nothing is written", async () => {
  const v = await freshVault(6);
  const before = await snapshot(v);
  const r = await cli(["set", "--root", v, "--key", "status", "--value", "published", "--apply"], cfgDir("free-cli-block"));
  assert.equal(r.code, 3);
  assert.match(r.stderr, /PAYWALL_FREE_LIMIT/);
  assert.match(r.stderr, /at most 3 files per run/);
  assert.match(r.stderr, /license activate/);
  assert.deepEqual(await snapshot(v), before);
  await assert.rejects(fs.stat(path.join(v, ".matterbatch-backup")));
});

test("free: API apply within limit works", async () => {
  const v = await freshVault(3);
  await withServer(v, cfgDir("free-api-ok"), async (api) => {
    const lic = await api("GET", "/api/license");
    assert.equal(lic.data.edition, "free");
    const r = await api("POST", "/api/apply", { ops: [{ type: "set", key: "status", value: "published" }] });
    assert.equal(r.status, 200);
    assert.equal(r.data.written.length, 3);
  });
  assert.equal(await countWith(v, "status: published"), 3);
});

test("free: API apply over limit is refused with 402 and nothing is written", async () => {
  const v = await freshVault(6);
  const before = await snapshot(v);
  await withServer(v, cfgDir("free-api-block"), async (api) => {
    const plan = await api("POST", "/api/plan", { ops: [{ type: "set", key: "status", value: "published" }] });
    assert.equal(plan.status, 200, "preview is unlimited on Free");
    assert.equal(plan.data.summary.filesTouched, 6);
    const r = await api("POST", "/api/apply", { ops: [{ type: "set", key: "status", value: "published" }] });
    assert.equal(r.status, 402);
    assert.equal(r.data.code, "PAYWALL_FREE_LIMIT");
    assert.equal(r.data.filesToChange, 6);
  });
  assert.deepEqual(await snapshot(v), before);
});

test("free: applyPlan itself refuses over-limit writes (defense in depth)", async () => {
  const { planOps, applyPlan } = await import("../src/scan.js");
  process.env.MATTERBATCH_CONFIG_DIR = cfgDir("free-lib");
  const v = await freshVault(5);
  const before = await snapshot(v);
  const results = await planOps(v, [{ type: "set", key: "status", value: "published" }]);
  await assert.rejects(applyPlan(results, { dryRun: false }), /Free edition limit/);
  assert.deepEqual(await snapshot(v), before);
});

/* ---------------- License keys (Polar) ---------------- */

test("license: empty, malformed and legacy MB1 keys are rejected without contacting Polar", async () => {
  const before = polar.state.requests.length;
  for (const k of ["", "x", "MB1.abc.def", "bad key with spaces!"]) {
    const act = await cli(["license", "activate", k], cfgDir("bad-" + k.length));
    assert.equal(act.code, 2, k);
  }
  const legacy = await cli(["license", "activate", "MB1.abc.def"], cfgDir("legacy"));
  assert.match(legacy.stderr, /no longer used/);
  assert.equal(polar.state.requests.length, before);
});

test("license: unknown key is rejected by Polar (404) and nothing is saved", async () => {
  const cfg = cfgDir("unknown");
  const act = await cli(["license", "activate", "TESTPRO-UNKNOWN-9999"], cfg);
  assert.equal(act.code, 2);
  assert.match(act.stderr, /did not accept/);
  await assert.rejects(fs.stat(path.join(cfg, "license.json")));
  const st = JSON.parse((await cli(["license", "status", "--json"], cfg)).stdout);
  assert.equal(st.edition, "free");
});

test("license: valid Polar key activates (validate path, activations disabled) and stores cache", async () => {
  const cfg = cfgDir("valid");
  const act = await cli(["license", "activate", validKey], cfg);
  assert.equal(act.code, 0, act.stderr);
  const saved = JSON.parse(await fs.readFile(path.join(cfg, "license.json"), "utf8"));
  assert.equal(saved.key, validKey);
  assert.equal(saved.activationId, null);
  assert.ok(Date.now() - saved.lastValidatedAt < 60000);
  const st = JSON.parse((await cli(["license", "status", "--json"], cfg)).stdout);
  assert.equal(st.edition, "pro");
  assert.ok(polar.state.requests.every((r) => r.auth === null), "no Authorization header is ever sent");
});

test("license: activation needs network (offline activation fails, nothing saved)", async () => {
  const cfg = cfgDir("activate-offline");
  const act = await cli(["license", "activate", validKey], cfg, DOWN);
  assert.equal(act.code, 2);
  assert.match(act.stderr, /Could not reach Polar/);
  await assert.rejects(fs.stat(path.join(cfg, "license.json")));
});

test("pro: valid key unlocks unlimited apply via CLI (stored + --license flag)", licenseTest, async () => {
  const cfg = cfgDir("pro-cli");
  await cli(["license", "activate", validKey], cfg);
  const v1 = await freshVault(6);
  const r1 = await cli(["set", "--root", v1, "--key", "status", "--value", "published", "--apply"], cfg);
  assert.equal(r1.code, 0, r1.stderr);
  assert.match(r1.stdout, /\[Pro\]/);
  assert.equal(await countWith(v1, "status: published"), 6);

  const v2 = await freshVault(8);
  const r2 = await cli(["set", "--root", v2, "--key", "status", "--value", "published", "--apply", "--license", validKey], cfg, DOWN);
  assert.equal(r2.code, 0, r2.stderr);
  assert.equal(await countWith(v2, "status: published"), 8);

  const v3 = await freshVault(8);
  const r3 = await cli(["set", "--root", v3, "--key", "status", "--value", "published", "--apply", "--license", validKey], cfgDir("pro-flag-unactivated"));
  assert.equal(r3.code, 3);
  assert.match(r3.stderr, /LICENSE_INVALID/);
});

test("pro: valid key unlocks unlimited apply via UI API", licenseTest, async () => {
  const v = await freshVault(7);
  const cfg = cfgDir("pro-api");
  await withServer(v, cfg, async (api) => {
    const bad = await api("POST", "/api/license/activate", { key: "TESTPRO-NOPE-0000" });
    assert.equal(bad.status, 400);
    const ok = await api("POST", "/api/license/activate", { key: validKey });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.edition, "pro");
    const r = await api("POST", "/api/apply", { ops: [{ type: "set", key: "status", value: "published" }] });
    assert.equal(r.status, 200);
    assert.equal(r.data.written.length, 7);
  });
  assert.equal(await countWith(v, "status: published"), 7);
});

test("pro: deactivation returns to Free limit", licenseTest, async () => {
  const cfg = cfgDir("deact");
  await cli(["license", "activate", validKey], cfg);
  await cli(["license", "deactivate"], cfg);
  const v = await freshVault(4);
  const r = await cli(["remove", "--root", v, "--key", "status", "--apply"], cfg);
  assert.equal(r.code, 3);
});

/* ---------------- Saved recipes ---------------- */

test("recipes: gated on Free (CLI + API)", async () => {
  const cfg = cfgDir("recipes-free");
  const save = await cli(["recipe", "save", "pub", "set", "--key", "status", "--value", "published"], cfg);
  assert.equal(save.code, 3);
  assert.match(save.stderr, /PAYWALL_PRO_ONLY/);
  const list = await cli(["recipe", "list"], cfg);
  assert.equal(list.code, 3);
  const v = await freshVault(2);
  await withServer(v, cfg, async (api) => {
    assert.equal((await api("GET", "/api/recipes")).status, 402);
    assert.equal((await api("POST", "/api/recipes", { name: "x", ops: [{ type: "remove", key: "a" }] })).status, 402);
  });
});

test("recipes: Pro can save, list, run and delete", licenseTest, async () => {
  const cfg = cfgDir("recipes-pro");
  await cli(["license", "activate", validKey], cfg);
  const save = await cli(["recipe", "save", "pub", "set", "--key", "status", "--value", "published"], cfg);
  assert.equal(save.code, 0, save.stderr);
  const list = await cli(["recipe", "list", "--json"], cfg);
  assert.equal(JSON.parse(list.stdout)[0].name, "pub");
  const v = await freshVault(5);
  const run = await cli(["recipe", "run", "pub", "--root", v, "--apply"], cfg);
  assert.equal(run.code, 0, run.stderr);
  assert.equal(await countWith(v, "status: published"), 5);
  const del = await cli(["recipe", "delete", "pub"], cfg);
  assert.equal(del.code, 0);
  assert.equal(JSON.parse((await cli(["recipe", "list", "--json"], cfg)).stdout).length, 0);
});

test("recipes: a legacy v0.2 license.key file does not unlock Pro", async () => {
  const cfg = cfgDir("recipes-legacy-file");
  await fs.mkdir(cfg, { recursive: true });
  await fs.writeFile(path.join(cfg, "license.key"), "MB1.eyJwIjoibWF0dGVyYmF0Y2gifQ.AAAA\n");
  const list = await cli(["recipe", "list"], cfg);
  assert.equal(list.code, 3);
  const v = await freshVault(6);
  const r = await cli(["set", "--root", v, "--key", "status", "--value", "published", "--apply"], cfg);
  assert.equal(r.code, 3);
});

test.after(async () => {
  polar.close();
  await fs.rm(cfgRoot, { recursive: true, force: true });
});
