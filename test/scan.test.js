import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { scanVault, planOps, applyPlan } from "../src/scan.js";

const root = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "test-fixtures",
  "sample-vault"
);

test("scanVault finds files and keys", async () => {
  const report = await scanVault(root);
  assert.ok(report.fileCount >= 5);
  assert.ok(report.keys.some((k) => k.key === "status"));
  assert.ok(report.rows.some((r) => !r.hasFrontmatter));
});

test("dry-run set status does not write", async () => {
  const before = await fs.readFile(path.join(root, "projects/alpha.md"), "utf8");
  const results = await planOps(root, [{ type: "set", key: "status", value: "published" }]);
  const touched = results.filter((r) => r.wouldChange);
  assert.ok(touched.length >= 2);
  await applyPlan(results, { dryRun: true });
  const after = await fs.readFile(path.join(root, "projects/alpha.md"), "utf8");
  assert.equal(before, after);
});

test("apply rename tags -> keywords with backup", async () => {
  const tmp = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "test-fixtures",
    "tmp-vault"
  );
  await fs.rm(tmp, { recursive: true, force: true });
  await fs.cp(root, tmp, { recursive: true });

  const results = await planOps(tmp, [{ type: "rename", from: "tags", to: "keywords" }]);
  const backupDir = path.join(tmp, ".matterbatch-backup");
  const applied = await applyPlan(results, { dryRun: false, backupDir });
  assert.ok(applied.some((r) => r.written));

  const alpha = await fs.readFile(path.join(tmp, "projects/alpha.md"), "utf8");
  assert.match(alpha, /keywords:/);
  assert.doesNotMatch(alpha, /^tags:/m);

  const backup = await fs.readFile(path.join(backupDir, "projects/alpha.md.bak"), "utf8");
  assert.match(backup, /tags:/);

  await fs.rm(tmp, { recursive: true, force: true });
});
