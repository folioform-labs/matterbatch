/**
 * MatterBatch licensing + code-level paywall (Polar.sh license keys).
 *
 * Free edition : scan, unlimited dry-run preview, apply to at most FREE_APPLY_LIMIT files per run.
 * Pro edition  : unlocked by a Polar license key checked against Polar's public
 *                customer-portal endpoints (no token). 7-day offline grace after a
 *                successful online check.
 *
 * Outcomes of an online check:
 *   valid    - HTTP 200 and status "granted" (and not expired)
 *   invalid  - Polar answered that the key is not usable (404 = unknown / revoked /
 *              disabled / expired / activation mismatch; 400; activate 403 that is not
 *              "activations not enabled"). Pro is denied immediately and the cache cleared.
 *   network  - no usable answer (DNS failure, refused connection, timeout, 5xx, 429,
 *              redirects, unexpected responses). Cached Pro is kept within the grace window.
 *   config   - Polar rejected the request format (422) or this build has no organization ID.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { getPolarSettings } from "./polar-config.js";

export const FREE_APPLY_LIMIT = 3;
export const PRODUCT = "matterbatch";

export const GRACE_MS = 7 * 24 * 60 * 60 * 1000; // offline grace window
export const REVALIDATE_EVERY_MS = 24 * 60 * 60 * 1000; // online re-check at most once per day
export const RETRY_AFTER_NETWORK_FAILURE_MS = 60 * 60 * 1000; // after a failed attempt, retry at most hourly (only while grace is still valid)
export const CLOCK_SKEW_TOLERANCE_MS = 5 * 60 * 1000; // tolerate small clock drift
export const REQUEST_TIMEOUT_MS = 8000;

const DAY = 24 * 60 * 60 * 1000;

export const UPGRADE_HINT =
  "MatterBatch Pro unlocks unlimited apply and saved recipes (early bird US$12, later US$29). " +
  "After purchase you receive a Polar license key; activate it with: node bin/matterbatch.js license activate <KEY> " +
  "(or paste it into the License box in the UI). Activation needs an internet connection once.";

/** Directory that stores the activated license and saved recipes. */
export function configDir() {
  if (process.env.MATTERBATCH_CONFIG_DIR) return path.resolve(process.env.MATTERBATCH_CONFIG_DIR);
  return path.join(os.homedir(), ".matterbatch");
}

export function licenseFilePath() {
  return path.join(configDir(), "license.json");
}

/** Legacy v0.2.x file (old offline signed keys). No longer honoured; removed on activate/deactivate. */
export function legacyLicenseFilePath() {
  return path.join(configDir(), "license.key");
}

export function normalizeKey(key) {
  return String(key ?? "").replace(/\s+/g, "");
}

export function maskKey(key) {
  const k = normalizeKey(key);
  if (k.length <= 8) return "****";
  return k.slice(0, 4) + "…" + k.slice(-4);
}

function fmtDate(ms) {
  return new Date(ms).toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

/* ------------------------------------------------------------------ cache */

async function readCache() {
  let raw;
  try {
    raw = await fs.readFile(licenseFilePath(), "utf8");
  } catch {
    return null;
  }
  try {
    const c = JSON.parse(raw);
    if (!c || c.v !== 1 || typeof c.key !== "string" || !c.key) return { corrupt: true };
    if (!Number.isFinite(c.lastValidatedAt)) return { corrupt: true };
    return c;
  } catch {
    return { corrupt: true };
  }
}

async function writeCache(cache) {
  await fs.mkdir(configDir(), { recursive: true });
  const tmp = licenseFilePath() + "." + process.pid + ".tmp";
  await fs.writeFile(tmp, JSON.stringify(cache, null, 2) + "\n", { mode: 0o600 });
  await fs.rename(tmp, licenseFilePath());
}

async function clearCache() {
  await fs.rm(licenseFilePath(), { force: true });
}

/* ------------------------------------------------------------ Polar calls */

async function polarPost(endpoint, body, settings) {
  const url = settings.apiBase + "/v1/customer-portal/license-keys/" + endpoint;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
      redirect: "manual",
    });
    let data = null;
    if (res.status !== 204) {
      const text = await res.text();
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }
    }
    return { kind: "response", status: res.status, data };
  } catch (err) {
    const code = err?.cause?.code || err?.code || (err?.name === "AbortError" ? "TIMEOUT" : "NETWORK");
    return { kind: "network", code };
  } finally {
    clearTimeout(timer);
  }
}

function checkGranted(lk, settings) {
  if (!lk || typeof lk !== "object") return { outcome: "network", detail: "unexpected response" };
  if (lk.status !== "granted") return { outcome: "invalid", detail: "status " + String(lk.status) };
  if (lk.expires_at && Date.parse(lk.expires_at) <= Date.now()) return { outcome: "invalid", detail: "expired" };
  if (lk.organization_id && String(lk.organization_id).toLowerCase() !== String(settings.organizationId).toLowerCase()) {
    return { outcome: "invalid", detail: "organization mismatch" };
  }
  if (settings.benefitId && lk.benefit_id && String(lk.benefit_id).toLowerCase() !== settings.benefitId.toLowerCase()) {
    return { outcome: "invalid", detail: "benefit mismatch" };
  }
  return { outcome: "valid" };
}

function classifyErrorStatus(status) {
  if (status === 404 || status === 400) return "invalid";
  if (status === 422) return "config";
  return "network"; // 5xx, 429, 3xx, 401/403 on validate, anything unexpected
}

/** Validate a key (with activation when we have one). */
async function polarValidate(key, activationId, settings) {
  const body = { key, organization_id: settings.organizationId };
  if (activationId) body.activation_id = activationId;
  if (settings.benefitId) body.benefit_id = settings.benefitId;
  const r = await polarPost("validate", body, settings);
  if (r.kind === "network") return { outcome: "network", detail: r.code };
  if (r.status === 200) {
    const g = checkGranted(r.data, settings);
    return { ...g, license: r.data };
  }
  return { outcome: classifyErrorStatus(r.status), detail: "HTTP " + r.status, httpStatus: r.status };
}

/** Activate this installation (only meaningful when the benefit limits activations). */
async function polarActivate(key, settings) {
  const label = ("MatterBatch on " + os.platform() + " " + os.arch()).slice(0, 100);
  const body = { key, organization_id: settings.organizationId, label };
  const r = await polarPost("activate", body, settings);
  if (r.kind === "network") return { outcome: "network", detail: r.code };
  if (r.status === 200) {
    const id = r.data?.id;
    const g = checkGranted(r.data?.license_key, settings);
    if (!id) return { outcome: "network", detail: "unexpected response" };
    return { ...g, activationId: id, license: r.data.license_key };
  }
  if (r.status === 403) {
    const detail = String(r.data?.detail || "");
    if (/activation/i.test(detail) && /(not enabled|not supported|does not support|without activation|no activation limit)/i.test(detail)) {
      return { outcome: "no_activations", detail };
    }
    if (/limit/i.test(detail)) return { outcome: "invalid", reason: "activation_limit", detail };
    return { outcome: "invalid", detail: detail || "HTTP 403" };
  }
  if (r.status === 404) return { outcome: "invalid", detail: "HTTP 404" };
  if (r.status === 422) return { outcome: "config", detail: "HTTP 422" };
  return { outcome: "network", detail: "HTTP " + r.status };
}

async function polarDeactivate(key, activationId, settings) {
  return polarPost("deactivate", { key, organization_id: settings.organizationId, activation_id: activationId }, settings);
}

/**
 * Full online verification used at activation time.
 * Works whether or not the Polar benefit has "Limit Activations" turned on.
 */
async function verifyOnlineForActivation(key, settings, existingActivationId) {
  if (existingActivationId) {
    const v = await polarValidate(key, existingActivationId, settings);
    if (v.outcome === "valid") return { ...v, activationId: existingActivationId };
    if (v.outcome !== "invalid") return v;
    // Activation may have been removed (e.g. by the customer in the Polar portal): try a fresh activation below.
  }
  const a = await polarActivate(key, settings);
  if (a.outcome === "valid") {
    const v = await polarValidate(key, a.activationId, settings);
    if (v.outcome === "valid") return { ...v, activationId: a.activationId };
    if (v.outcome === "network") return { outcome: "valid", activationId: a.activationId, license: a.license };
    // The activation exists but validation failed: free the slot again, best effort.
    await polarDeactivate(key, a.activationId, settings).catch(() => {});
    return v;
  }
  if (a.outcome === "no_activations") return polarValidate(key, null, settings);
  if (a.outcome === "invalid" && a.reason !== "activation_limit" && !existingActivationId) {
    // Some Polar setups answer 403 when activations are disabled; confirm with validate.
    const v = await polarValidate(key, null, settings);
    if (v.outcome === "valid") return { ...v, activationId: null };
    if (v.outcome === "network" || v.outcome === "config") return v;
    return a.reason ? a : { ...a, detail: a.detail };
  }
  return a;
}

/* --------------------------------------------------------------- messages */

export function describeReason(reason) {
  switch (reason) {
    case "empty": return "No license key was provided.";
    case "format": return "This does not look like a Polar license key. Copy the whole key from your purchase receipt or the Polar customer portal.";
    case "legacy": return "This is an older MatterBatch (MB1.) key format, which is no longer used. MatterBatch Pro now uses Polar license keys.";
    case "invalid": return "Polar did not accept this license key (unknown, revoked, disabled or expired).";
    case "activation_limit": return "This license key has reached its activation limit. Deactivate it on another computer (node bin/matterbatch.js license deactivate) or in the Polar customer portal, then try again.";
    case "network": return "Could not reach Polar to check the license key. Activation needs an internet connection; check your connection and try again.";
    case "config": return "Polar rejected the license request format.";
    case "not_configured": return "Pro licensing is not configured in this build yet (Polar organization ID missing).";
    default: return "The license key is invalid.";
  }
}

function looksLikeKey(k) {
  if (!k) return "empty";
  if (/^MB1\./i.test(k)) return "legacy";
  if (k.length < 8 || k.length > 256 || !/^[A-Za-z0-9._-]+$/.test(k)) return "format";
  return null;
}

/* ------------------------------------------------------------- activation */

export async function activateLicense(key) {
  const k = normalizeKey(key);
  const bad = looksLikeKey(k);
  if (bad) return { ok: false, reason: bad, message: describeReason(bad) };
  const settings = getPolarSettings();
  if (!settings.configured) return { ok: false, reason: "not_configured", message: describeReason("not_configured") };

  const existing = await readCache();
  const existingActivation = existing && !existing.corrupt && existing.key === k ? existing.activationId || null : null;
  const r = await verifyOnlineForActivation(k, settings, existingActivation);
  if (r.outcome !== "valid") {
    const reason = r.outcome === "invalid" ? r.reason || "invalid" : r.outcome;
    return { ok: false, reason, message: describeReason(reason) + (r.outcome === "network" ? " (" + r.detail + ")" : "") };
  }
  const now = Date.now();
  const cache = {
    v: 1,
    provider: "polar",
    key: k,
    activationId: r.activationId || null,
    licenseKeyId: r.license?.id || null,
    lastValidatedAt: now,
    lastAttemptAt: now,
    lastAttemptOutcome: "valid",
  };
  await writeCache(cache);
  await fs.rm(legacyLicenseFilePath(), { force: true });
  return { ok: true, licenseId: cache.licenseKeyId ? cache.licenseKeyId.slice(0, 8) : maskKey(k), activationId: cache.activationId };
}

export async function deactivateLicense() {
  const cache = await readCache();
  let remote = "none";
  if (cache && !cache.corrupt && cache.activationId) {
    const settings = getPolarSettings();
    if (settings.configured) {
      const r = await polarDeactivate(cache.key, cache.activationId, settings);
      remote = r.kind === "response" && (r.status === 204 || r.status === 404) ? "released" : "not_released";
    }
  }
  await clearCache();
  await fs.rm(legacyLicenseFilePath(), { force: true });
  return { remote };
}

/* ----------------------------------------------------------------- status */

function free(extra = {}) {
  return { edition: "free", ...extra };
}

/**
 * Resolve the current edition. Always async (may contact Polar).
 * explicitKey: a key passed with --license (CLI). It must match the key activated on this
 * computer; Polar keys are bound to an activation, so --license never activates by itself.
 * opts.force: ignore throttling and re-check online now (license status).
 */
export async function getLicenseStatus({ explicitKey, force = false } = {}) {
  const cache = await readCache();
  const hasExplicit = explicitKey !== undefined && explicitKey !== true;

  if (!cache) {
    let legacy = false;
    try { await fs.access(legacyLicenseFilePath()); legacy = true; } catch {}
    if (hasExplicit) return free({ source: "flag", invalidExplicit: true, reason: "not_activated",
      message: "This key is not activated on this computer. Run: node bin/matterbatch.js license activate <KEY> (needs internet once)." });
    return free({ source: "none", legacyKeyIgnored: legacy,
      message: legacy ? "An older MB1 license file was found and is no longer used. Activate your Polar license key." : undefined });
  }
  if (cache.corrupt) {
    return free({ source: "stored", storedInvalid: true, reason: "corrupt",
      message: "The saved license file is unreadable. Activate your Polar license key again." });
  }
  if (hasExplicit && normalizeKey(explicitKey) !== cache.key) {
    return free({ source: "flag", invalidExplicit: true, reason: "not_activated",
      message: "--license does not match the key activated on this computer. Activate it first: node bin/matterbatch.js license activate <KEY>." });
  }

  return evaluateCache(cache, { force });
}

async function evaluateCache(cache, { force }) {
  const now = Date.now();
  const settings = getPolarSettings();
  const last = cache.lastValidatedAt;
  const clockRolledBack = now < last - CLOCK_SKEW_TOLERANCE_MS;
  const age = now - last;
  const graceEndsAt = last + GRACE_MS;
  const base = { source: "stored", licenseId: cache.licenseKeyId ? cache.licenseKeyId.slice(0, 8) : maskKey(cache.key), lastValidatedAt: last };

  const withinThrottle =
    !force &&
    !clockRolledBack &&
    ((cache.lastAttemptOutcome === "valid" && now - (cache.lastAttemptAt ?? last) < REVALIDATE_EVERY_MS && age < REVALIDATE_EVERY_MS) ||
      (cache.lastAttemptOutcome === "network" && now >= (cache.lastAttemptAt ?? 0) && now - cache.lastAttemptAt < RETRY_AFTER_NETWORK_FAILURE_MS &&
        age <= GRACE_MS));

  const graceResult = (why) => {
    if (clockRolledBack) {
      return free({ ...base, reason: "clock_rollback", offline: true,
        message: "The system clock is earlier than the last successful license check (" + fmtDate(last) + "), so the offline grace period cannot be trusted. " +
          "Pro is paused until MatterBatch can check the license with Polar online or the clock is corrected. (" + why + ")" });
    }
    if (age <= GRACE_MS) {
      const daysLeft = Math.max(0, (graceEndsAt - now) / DAY);
      return { ...base, edition: "pro", offline: true, graceEndsAt, daysLeft: Math.round(daysLeft * 10) / 10,
        message: "Offline: Pro keeps working until " + fmtDate(graceEndsAt) + " (" + (Math.ceil(daysLeft * 10) / 10) + " days left) unless the license is checked online again. (" + why + ")" };
    }
    return free({ ...base, reason: "grace_expired", offline: true,
      message: "The 7-day offline grace period ended on " + fmtDate(graceEndsAt) + " because the license could not be re-checked with Polar. " +
        "Running on the Free edition until an online license check succeeds. (" + why + ")" });
  };

  if (!settings.configured) return graceResult("Pro licensing is not configured in this build");
  if (withinThrottle) {
    if (clockRolledBack) return graceResult("clock");
    if (cache.lastAttemptOutcome === "network") return graceResult("Polar unreachable at last attempt");
    return { ...base, edition: "pro", offline: false, cached: true };
  }

  let r;
  if (cache.activationId) {
    r = await polarValidate(cache.key, cache.activationId, settings);
  } else {
    r = await polarValidate(cache.key, null, settings);
  }

  if (r.outcome === "valid") {
    const t = Date.now();
    await writeCache({ ...cache, lastValidatedAt: t, lastAttemptAt: t, lastAttemptOutcome: "valid" }).catch(() => {});
    return { ...base, edition: "pro", offline: false, lastValidatedAt: t };
  }

  if (r.outcome === "invalid" && !cache.activationId) {
    // Activations may have been enabled on the benefit after this key was activated without one.
    const re = await polarActivate(cache.key, settings);
    if (re.outcome === "valid") {
      const t = Date.now();
      await writeCache({ ...cache, activationId: re.activationId, lastValidatedAt: t, lastAttemptAt: t, lastAttemptOutcome: "valid" }).catch(() => {});
      return { ...base, edition: "pro", offline: false, lastValidatedAt: t };
    }
    if (re.outcome === "network" || re.outcome === "config") r = re;
  }

  if (r.outcome === "invalid" && cache.activationId) {
    // The activation might have been removed while the key itself is still granted.
    const plain = await polarValidate(cache.key, null, settings);
    if (plain.outcome === "valid") {
      await writeCache({ ...cache, activationId: null, lastValidatedAt: Date.now(), lastAttemptAt: Date.now(), lastAttemptOutcome: "valid" }).catch(() => {});
      return { ...base, edition: "pro", offline: false };
    }
    if (plain.outcome === "invalid") {
      const re = await polarActivate(cache.key, settings);
      if (re.outcome === "valid") {
        const t = Date.now();
        await writeCache({ ...cache, activationId: re.activationId, lastValidatedAt: t, lastAttemptAt: t, lastAttemptOutcome: "valid" }).catch(() => {});
        return { ...base, edition: "pro", offline: false, lastValidatedAt: t };
      }
      if (re.outcome === "network") r = re;
      else if (re.outcome === "config") r = re;
      // otherwise invalid (revoked / disabled / expired / unknown / limit) -> fall through
    } else {
      r = plain;
    }
  }

  if (r.outcome === "invalid") {
    await clearCache();
    return free({ ...base, source: "stored", storedInvalid: true, reason: "revoked",
      message: "Polar reports this license key is no longer valid (for example revoked after a refund, disabled or expired). " +
        "The saved license was removed and this computer is back on the Free edition." });
  }

  // network / config problems: keep the cache, apply grace rules
  await writeCache({ ...cache, lastAttemptAt: Date.now(), lastAttemptOutcome: "network" }).catch(() => {});
  return graceResult(r.outcome === "config" ? "Polar rejected the request format" : "could not reach Polar: " + r.detail);
}

/* ---------------------------------------------------------------- paywall */

export class PaywallError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "PaywallError";
    this.code = details.code || "PAYWALL_FREE_LIMIT";
    this.details = details;
  }
}

function statusNote(status) {
  if (status.invalidExplicit) return status.message + " ";
  if (status.edition !== "pro" && status.message) return status.message + " ";
  return "";
}

/**
 * THE paywall. Every write path (CLI --apply, POST /api/apply, recipe apply) must call this
 * before writing. Throws PaywallError when a Free run would change more than FREE_APPLY_LIMIT files.
 */
export async function enforceApplyLimit(results, { explicitKey } = {}) {
  const filesToChange = results.filter((r) => r.wouldChange && !r.error).length;
  const status = await getLicenseStatus({ explicitKey });
  if (status.invalidExplicit) {
    throw new PaywallError(
      `--license was rejected: ${status.message} Nothing was written.`,
      { code: "LICENSE_INVALID", filesToChange, edition: "free" }
    );
  }
  if (status.edition === "pro") return { ...status, filesToChange, limit: null };
  if (filesToChange > FREE_APPLY_LIMIT) {
    throw new PaywallError(
      `Free edition limit: this run would change ${filesToChange} files, but Free can apply to at most ` +
        `${FREE_APPLY_LIMIT} files per run. Nothing was written. Dry-run preview is unlimited. ${statusNote(status)}${UPGRADE_HINT}`,
      { code: "PAYWALL_FREE_LIMIT", filesToChange, limit: FREE_APPLY_LIMIT, edition: "free", licenseReason: status.reason || null }
    );
  }
  return { ...status, filesToChange, limit: FREE_APPLY_LIMIT };
}

/** Require Pro for a feature (saved recipes). */
export async function requirePro(feature, { explicitKey } = {}) {
  const status = await getLicenseStatus({ explicitKey });
  if (status.edition !== "pro") {
    throw new PaywallError(
      `${feature} is a MatterBatch Pro feature. ${statusNote(status)}${UPGRADE_HINT}`,
      { code: "PAYWALL_PRO_ONLY", feature, edition: "free", licenseReason: status.reason || null }
    );
  }
  return status;
}
