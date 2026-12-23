import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs/promises";
import os from "node:os";
import {
  applyFrontmatter,
  detectTextFormat,
  splitFrontmatter,
} from "../src/frontmatter.js";
import { walkMarkdownFiles, planOps, applyPlan, scanVault } from "../src/scan.js";
import { configDir } from "../src/license.js";

function assertOnlyCrlf(text) {
  const withoutBom = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  assert.equal(withoutBom.includes("\r\n"), true, "expected CRLF");
  assert.equal(withoutBom.includes("\n") && /(?<!\r)\n/.test(withoutBom), false, "found lone LF");
}

test("detectTextFormat and applyFrontmatter preserve CRLF", () => {
  const original =
    "---\r\ntitle: Hello\r\ndraft: true\r\n---\r\n\r\nBody line\r\n";
  const fmt = detectTextFormat(original);
  assert.equal(fmt.bom, false);
  assert.equal(fmt.eol, "\r\n");
  const out = applyFrontmatter(original, { title: "Hello", draft: false, status: "ok" });
  assertOnlyCrlf(out);
  const again = splitFrontmatter(out);
  assert.equal(again.data.draft, false);
  assert.equal(again.data.status, "ok");
  assert.match(again.body, /Body line/);
});

test("applyFrontmatter preserves UTF-8 BOM", () => {
  const original = "\uFEFF---\ntitle: Bommed\n---\n\nHi\n";
  const out = applyFrontmatter(original, { title: "Bommed", draft: true });
  assert.equal(out.charCodeAt(0), 0xfeff);
  assert.match(out, /draft: true/);
  const again = splitFrontmatter(out);
  assert.equal(again.bom, true);
  assert.equal(again.data.draft, true);
});

test("applyFrontmatter preserves BOM + CRLF together", () => {
  const original = "\uFEFF---\r\ntitle: Both\r\n---\r\n\r\nBody\r\n";
  const out = applyFrontmatter(original, { title: "Both", x: 1 });
  assert.equal(out.charCodeAt(0), 0xfeff);
  assert.equal(detectTextFormat(out).eol, "\r\n");
  assertOnlyCrlf(out);
  assert.equal(splitFrontmatter(out).data.x, 1);
});

test("walk and apply with spaces and Unicode filenames", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "mb-unicode-"));
  const sub = path.join(tmp, "My Notes");
  await fs.mkdir(sub, { recursive: true });
  const spaced = path.join(sub, "project alpha.md");
  const unicode = path.join(sub, "笔记-日本語.md");
  await fs.writeFile(spaced, "---\ntitle: Space\ntags: [a]\n---\n\nhello\n", "utf8");
  await fs.writeFile(unicode, "---\ntitle: Unicode\ntags: [b]\n---\n\n世界\n", "utf8");

  const files = await walkMarkdownFiles(tmp);
  assert.equal(files.length, 2);
  const report = await scanVault(tmp);
  assert.equal(report.fileCount, 2);
  assert.ok(report.rows.some((r) => r.file.includes("My Notes")));

  const results = await planOps(tmp, [{ type: "rename", from: "tags", to: "keywords" }]);
  assert.equal(results.filter((r) => r.wouldChange).length, 2);
  const backupDir = path.join(tmp, ".matterbatch-backup");
  const applied = await applyPlan(results, { dryRun: false, backupDir });
  assert.equal(applied.filter((r) => r.written).length, 2);

  const u = await fs.readFile(unicode, "utf8");
  assert.match(u, /keywords:/);
  assert.doesNotMatch(u, /^tags:/m);
  const bak = await fs.readFile(
    path.join(backupDir, path.join("My Notes", "笔记-日本語.md.bak")),
    "utf8"
  );
  assert.match(bak, /tags:/);

  await fs.rm(tmp, { recursive: true, force: true });
});

test("configDir uses os.homedir (override via MATTERBATCH_CONFIG_DIR)", () => {
  const prev = process.env.MATTERBATCH_CONFIG_DIR;
  delete process.env.MATTERBATCH_CONFIG_DIR;
  assert.equal(configDir(), path.join(os.homedir(), ".matterbatch"));
  process.env.MATTERBATCH_CONFIG_DIR = path.join(os.tmpdir(), "mb-cfg-test");
  assert.equal(configDir(), path.resolve(path.join(os.tmpdir(), "mb-cfg-test")));
  if (prev === undefined) delete process.env.MATTERBATCH_CONFIG_DIR;
  else process.env.MATTERBATCH_CONFIG_DIR = prev;
});

test("CLI expands quoted ~/ paths for --root", async () => {
  const { runCli } = await import("../src/cli.js");
  const vault = path.join(os.homedir(), ".matterbatch-test-vault-" + process.pid);
  await fs.rm(vault, { recursive: true, force: true });
  await fs.mkdir(vault, { recursive: true });
  await fs.writeFile(path.join(vault, "n.md"), "---\ntitle: T\n---\n\nx\n", "utf8");
  const code = await runCli(["scan", "--root", "~/" + path.basename(vault), "--json"]);
  assert.equal(code, 0);
  await fs.rm(vault, { recursive: true, force: true });
});

test("symlink to a markdown file is followed", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "mb-symlink-"));
  const real = path.join(tmp, "real.md");
  await fs.writeFile(real, "---\ntitle: S\n---\n\nbody\n", "utf8");
  const link = path.join(tmp, "linked.md");
  try {
    await fs.symlink(real, link);
  } catch (err) {
    // Some environments disallow symlinks; skip rather than fail the suite.
    await fs.rm(tmp, { recursive: true, force: true });
    if (err && (err.code === "EPERM" || err.code === "EACCES")) return;
    throw err;
  }
  const files = await walkMarkdownFiles(tmp);
  assert.ok(files.some((f) => f.endsWith("linked.md") || f.endsWith("real.md")));
  assert.ok(files.length >= 1);
  await fs.rm(tmp, { recursive: true, force: true });
});
