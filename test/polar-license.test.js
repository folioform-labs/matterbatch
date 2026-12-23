import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs/promises";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startMockPolar } from "./mock-polar.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, "..");
const BIN = path.join(PKG, "bin", "matterbatch.js");
const DAY = 24 * 60 * 60 * 1000;

const cfgRoot = await fs.mkdtemp(path.join(os.tmpdir(), "mb-polar-cfg-"));
const polar = await startMockPolar();
const DOWN = "http://127.0.0.1:9";

const KEY = "TESTPRO-AAAA-BBBB-CCCC-1001"; // no activations
const KEY_ACT = "TESTPRO-AAAA-BBBB-CCCC-2002"; // activations enabled, limit 2
const KEY_REV = "TESTPRO-AAAA-BBBB-CCCC-3003";
polar.addKey(KEY);
polar.addKey(KEY_ACT, { activationsEnabled: true, limit: 10 });
polar.addKey(KEY_REV);

function env(cfg, base = polar.url) {
  return { ...process.env, MATTERBATCH_CONFIG_DIR: cfg, MATTERBATCH_POLAR_API_BASE: base, MATTERBATCH_POLAR_ORGANIZATION_ID: polar.state.organizationId };
}
function cli(args, cfg, base) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], { env: env(cfg, base) });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}
const cfgDir = (n) => path.join(cfgRoot, n);
const cachePath = (cfg) => path.join(cfg, "license.json");
async function readCache(cfg) { return JSON.parse(await fs.readFile(cachePath(cfg), "utf8")); }
async function editCache(cfg, patch) {
  const c = await readCache(cfg);
  Object.assign(c, patch);
  await fs.writeFile(cachePath(cfg), JSON.stringify(c));
}
async function status(cfg, base) {
  return JSON.parse((await cli(["license", "status", "--json"], cfg, base)).stdout);
}
async function freshVault(n = 6) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mb-polar-vault-"));
  for (let i = 0; i < n; i++) await fs.writeFile(path.join(dir, "n" + i + ".md"), "---\ntitle: N" + i + "\nstatus: draft\n---\n\nBody\n");
  return dir;
}
async function changed(dir) {
  let n = 0;
  for (const f of await fs.readdir(dir)) if (f.endsWith(".md") && (await fs.readFile(path.join(dir, f), "utf8")).includes("status: published")) n++;
  return n;
}
/** Try a Pro-only apply (6 files). Returns true if Pro was granted. */
async function proApplyWorks(cfg, base) {
  const v = await freshVault(6);
  const r = await cli(["set", "--root", v, "--key", "status", "--value", "published", "--apply"], cfg, base);
  const n = await changed(v);
  if (r.code === 0) { assert.equal(n, 6); return true; }
  assert.equal(r.code, 3, r.stderr);
  assert.equal(n, 0, "nothing written when blocked");
  return false;
}
async function activate(cfg, key = KEY) {
  const r = await cli(["license", "activate", key], cfg);
  assert.equal(r.code, 0, r.stderr);
}

test("polar: valid activation with activations enabled stores the activation id", async () => {
  const cfg = cfgDir("act-enabled");
  await activate(cfg, KEY_ACT);
  const c = await readCache(cfg);
  assert.match(c.activationId, /^[0-9a-f-]{36}$/);
  assert.equal(polar.state.keys.get(KEY_ACT).activations.size, 1);
  assert.equal((await status(cfg)).edition, "pro");
  assert.equal(await proApplyWorks(cfg), true);
});

test("polar: re-activating the same key reuses the activation (no extra slot)", async () => {
  const cfg = cfgDir("act-again");
  await activate(cfg, KEY_ACT);
  const size = polar.state.keys.get(KEY_ACT).activations.size;
  await activate(cfg, KEY_ACT);
  assert.equal(polar.state.keys.get(KEY_ACT).activations.size, size);
});

test("polar: activation limit reached -> activation refused with a clear message", async () => {
  const key = "TESTPRO-LIMIT-1";
  polar.addKey(key, { activationsEnabled: true, limit: 1 });
  await activate(cfgDir("limit-a"), key);
  const r = await cli(["license", "activate", key], cfgDir("limit-b"));
  assert.equal(r.code, 2);
  assert.match(r.stderr, /activation limit/);
});

test("polar: deactivate releases the activation slot on Polar", async () => {
  const cfg = cfgDir("deact-slot");
  const before = polar.state.keys.get(KEY_ACT).activations.size;
  await activate(cfg, KEY_ACT);
  assert.equal(polar.state.keys.get(KEY_ACT).activations.size, before + 1);
  const d = await cli(["license", "deactivate"], cfg);
  assert.equal(d.code, 0);
  assert.match(d.stdout, /slot on Polar was released/);
  assert.equal(polar.state.keys.get(KEY_ACT).activations.size, before);
});

test("polar: revoked key cannot be activated", async () => {
  polar.setStatus(KEY_REV, "revoked");
  const cfg = cfgDir("revoked-activate");
  const r = await cli(["license", "activate", KEY_REV], cfg);
  assert.equal(r.code, 2);
  await assert.rejects(fs.stat(cachePath(cfg)));
});

test("polar: key revoked online -> Pro denied immediately and cache cleared", async () => {
  const key = "TESTPRO-REVOKE-ONLINE";
  polar.addKey(key);
  const cfg = cfgDir("revoke-online");
  await activate(cfg, key);
  assert.equal(await proApplyWorks(cfg), true);
  polar.setStatus(key, "revoked");
  // force revalidation via license status
  const s = await status(cfg);
  assert.equal(s.edition, "free");
  assert.equal(s.reason, "revoked");
  await assert.rejects(fs.stat(cachePath(cfg)));
  assert.equal(await proApplyWorks(cfg), false);
});

test("polar: key revoked online is caught by --apply itself once the daily check is due", async () => {
  const key = "TESTPRO-REVOKE-APPLY";
  polar.addKey(key);
  const cfg = cfgDir("revoke-apply");
  await activate(cfg, key);
  polar.setStatus(key, "disabled");
  const old = Date.now() - 2 * DAY;
  await editCache(cfg, { lastValidatedAt: old, lastAttemptAt: old });
  assert.equal(await proApplyWorks(cfg), false);
  await assert.rejects(fs.stat(cachePath(cfg)));
});

test("polar: disabled key -> denied; unknown (deleted) key -> 404 treated as invalid", async () => {
  const key = "TESTPRO-DELETED";
  polar.addKey(key);
  const cfg = cfgDir("deleted");
  await activate(cfg, key);
  polar.state.keys.delete(key);
  await editCache(cfg, { lastValidatedAt: Date.now() - 2 * DAY, lastAttemptAt: Date.now() - 2 * DAY });
  assert.equal(await proApplyWorks(cfg), false);
});

test("polar: throttled revalidation - repeated Pro uses within a day do not contact Polar", async () => {
  const cfg = cfgDir("throttle");
  await activate(cfg);
  const before = polar.state.requests.length;
  for (let i = 0; i < 3; i++) assert.equal(await proApplyWorks(cfg), true);
  assert.equal(polar.state.requests.length, before, "no Polar calls within the throttle window");
  await editCache(cfg, { lastValidatedAt: Date.now() - DAY - 1000, lastAttemptAt: Date.now() - DAY - 1000 });
  assert.equal(await proApplyWorks(cfg), true);
  assert.ok(polar.state.requests.length > before, "re-checks after a day");
  const c = await readCache(cfg);
  assert.ok(Date.now() - c.lastValidatedAt < 60000, "cache refreshed");
});

test("polar: network down within 7 days -> Pro allowed (offline grace)", async () => {
  const cfg = cfgDir("grace-ok");
  await activate(cfg);
  await editCache(cfg, { lastValidatedAt: Date.now() - 3 * DAY, lastAttemptAt: Date.now() - 3 * DAY });
  assert.equal(await proApplyWorks(cfg, DOWN), true);
  const s = await status(cfg, DOWN);
  assert.equal(s.edition, "pro");
  assert.equal(s.offline, true);
  assert.match(s.message, /Offline: Pro keeps working until/);
  const rec = await cli(["recipe", "list"], cfg, DOWN);
  assert.equal(rec.code, 0, "recipes (Pro) also allowed in grace");
});

test("polar: HTTP 500 from Polar counts as network failure -> grace applies", async () => {
  const cfg = cfgDir("grace-500");
  await activate(cfg);
  await editCache(cfg, { lastValidatedAt: Date.now() - 2 * DAY, lastAttemptAt: Date.now() - 2 * DAY });
  polar.state.mode = "http500";
  try {
    assert.equal(await proApplyWorks(cfg), true);
  } finally {
    polar.state.mode = "normal";
  }
});

test("polar: network down after 7 days -> Free with clear message, nothing written", async () => {
  const cfg = cfgDir("grace-expired");
  await activate(cfg);
  await editCache(cfg, { lastValidatedAt: Date.now() - 8 * DAY, lastAttemptAt: Date.now() - 8 * DAY });
  assert.equal(await proApplyWorks(cfg, DOWN), false);
  const s = await status(cfg, DOWN);
  assert.equal(s.edition, "free");
  assert.equal(s.reason, "grace_expired");
  assert.match(s.message, /7-day offline grace period ended/);
  const rec = await cli(["recipe", "list"], cfg, DOWN);
  assert.equal(rec.code, 3);
  // back online -> Pro again
  assert.equal(await proApplyWorks(cfg), true);
});

test("polar: revoked during an offline period -> denied on next online check", async () => {
  const key = "TESTPRO-REVOKE-OFFLINE";
  polar.addKey(key);
  const cfg = cfgDir("revoke-after-offline");
  await activate(cfg, key);
  await editCache(cfg, { lastValidatedAt: Date.now() - 3 * DAY, lastAttemptAt: Date.now() - 3 * DAY });
  assert.equal(await proApplyWorks(cfg, DOWN), true, "offline within grace");
  polar.setStatus(key, "revoked");
  await editCache(cfg, { lastAttemptAt: Date.now() - 3 * DAY });
  assert.equal(await proApplyWorks(cfg), false, "online check sees revocation");
  await assert.rejects(fs.stat(cachePath(cfg)));
});

test("polar: clock rollback -> offline grace is not extended", async () => {
  const cfg = cfgDir("clock");
  await activate(cfg);
  // Simulate the clock being set back: last validation appears to be in the future.
  const future = Date.now() + 30 * DAY;
  await editCache(cfg, { lastValidatedAt: future, lastAttemptAt: future });
  assert.equal(await proApplyWorks(cfg, DOWN), false);
  const s = await status(cfg, DOWN);
  assert.equal(s.reason, "clock_rollback");
  // online, the check succeeds and resets the timestamp
  assert.equal(await proApplyWorks(cfg), true);
  const c = await readCache(cfg);
  assert.ok(c.lastValidatedAt <= Date.now());
});

test("polar: UI API enforces the same rules (revoked -> 402, grace -> 200)", async () => {
  const { startServer } = await import("../src/server.js");
  const key = "TESTPRO-API-REVOKE";
  polar.addKey(key);
  const cfg = cfgDir("api");
  await activate(cfg, key);
  const v = await freshVault(6);
  const prev = { ...process.env };
  Object.assign(process.env, env(cfg));
  const port = 21000 + Math.floor(Math.random() * 10000);
  const server = await startServer({ root: v, port });
  let val = 0;
  const apply = async () => {
    const res = await fetch("http://127.0.0.1:" + port + "/api/apply", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ops: [{ type: "set", key: "counter", value: ++val }] }) });
    return res.status;
  };
  try {
    process.env.MATTERBATCH_POLAR_API_BASE = DOWN;
    await editCache(cfg, { lastValidatedAt: Date.now() - 2 * DAY, lastAttemptAt: Date.now() - 2 * DAY });
    assert.equal(await apply(), 200);
    process.env.MATTERBATCH_POLAR_API_BASE = polar.url;
    polar.setStatus(key, "revoked");
    await editCache(cfg, { lastAttemptAt: Date.now() - 2 * DAY, lastValidatedAt: Date.now() - 2 * DAY });
    assert.equal(await apply(), 402, "revoked key -> paywall");
  } finally {
    server.close();
    for (const k of Object.keys(process.env)) if (!(k in prev)) delete process.env[k];
    Object.assign(process.env, prev);
  }
});

test("polar: applyPlan backstop awaits async license check (grace expired -> refused)", async () => {
  const { planOps, applyPlan } = await import("../src/scan.js");
  const cfg = cfgDir("lib-backstop");
  await activate(cfg);
  await editCache(cfg, { lastValidatedAt: Date.now() - 9 * DAY, lastAttemptAt: Date.now() - 9 * DAY });
  const prev = { ...process.env };
  Object.assign(process.env, env(cfg, DOWN));
  try {
    const v = await freshVault(5);
    const results = await planOps(v, [{ type: "set", key: "status", value: "published" }]);
    await assert.rejects(applyPlan(results, { dryRun: false }), /Free edition limit/);
    assert.equal(await changed(v), 0);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in prev)) delete process.env[k];
    Object.assign(process.env, prev);
  }
});

test("polar: API base override is ignored unless it points at localhost", async () => {
  const { getPolarSettings } = await import("../src/polar-config.js");
  const s = getPolarSettings({ MATTERBATCH_POLAR_API_BASE: "https://fake-polar.example.com", MATTERBATCH_POLAR_ORGANIZATION_ID: polar.state.organizationId });
  assert.equal(s.apiBase, "https://api.polar.sh");
  assert.equal(s.testMode, false);
  const l = getPolarSettings({ MATTERBATCH_POLAR_API_BASE: polar.url, MATTERBATCH_POLAR_ORGANIZATION_ID: polar.state.organizationId });
  assert.equal(l.testMode, true);
  assert.equal(l.configured, true);
});

test("polar: shipped organization ID is the real Folioform Labs UUID -> configured", async () => {
  const { getPolarSettings, isPlaceholderOrganization, POLAR_ORGANIZATION_ID, POLAR_ORGANIZATION_PLACEHOLDER } = await import("../src/polar-config.js");
  assert.equal(isPlaceholderOrganization(), false);
  assert.match(POLAR_ORGANIZATION_ID, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(POLAR_ORGANIZATION_ID, "adafd79a-70cd-4170-8007-ae950246e551");
  assert.equal(isPlaceholderOrganization(POLAR_ORGANIZATION_PLACEHOLDER), true);
  assert.equal(getPolarSettings({}).configured, true);
  assert.equal(getPolarSettings({}).organizationId, POLAR_ORGANIZATION_ID);
});

test.after(async () => {
  polar.close();
  await fs.rm(cfgRoot, { recursive: true, force: true });
});
