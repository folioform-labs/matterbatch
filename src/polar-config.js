/**
 * Polar.sh licensing configuration for MatterBatch Pro.
 *
 * Polar is the only checkout and license-key provider. Pro is unlocked by a Polar
 * license key, which MatterBatch checks against Polar's public customer-portal
 * endpoints (no access token is needed, and none is shipped).
 *
 * POLAR_ORGANIZATION_ID is NOT a secret (Polar shows it under Settings -> Identifiers).
 * It scopes checks to the Folioform Labs organization so a key from another Polar
 * organization cannot unlock MatterBatch.
 *
 * POLAR_ORGANIZATION_ID is the Folioform Labs organization on Polar (filled in v0.3.1).
 * POLAR_ORGANIZATION_PLACEHOLDER is kept only so the ready-to-sell check can detect an
 * unconfigured build.
 */
export const POLAR_ORGANIZATION_PLACEHOLDER = "REPLACE_WITH_POLAR_ORGANIZATION_ID";
export const POLAR_ORGANIZATION_ID = "adafd79a-70cd-4170-8007-ae950246e551";

/**
 * Optional: the Polar benefit ID of the "MatterBatch Pro" License Keys benefit.
 * Leave null until there is more than one license-key product in the organization.
 * When set, a key issued for a different benefit will not unlock MatterBatch.
 */
export const POLAR_BENEFIT_ID = null;

/** Production Polar API. The sandbox is https://sandbox-api.polar.sh. */
export const POLAR_API_BASE = "https://api.polar.sh";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isLocalTestUrl(u) {
  try {
    const url = new URL(u);
    return url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
}

/**
 * Resolve the effective Polar settings.
 * Test-only overrides (used by the automated tests with a local mock server):
 *   MATTERBATCH_POLAR_API_BASE          - only honoured for http://127.0.0.1 / localhost
 *   MATTERBATCH_POLAR_ORGANIZATION_ID   - only honoured together with a local test API base
 * A buyer cannot point the check at a remote fake server through these variables.
 */
export function getPolarSettings(env = process.env) {
  let apiBase = POLAR_API_BASE;
  let organizationId = POLAR_ORGANIZATION_ID;
  let testMode = false;
  const override = env.MATTERBATCH_POLAR_API_BASE;
  if (override && isLocalTestUrl(override)) {
    apiBase = override.replace(/\/+$/, "");
    testMode = true;
    if (env.MATTERBATCH_POLAR_ORGANIZATION_ID) organizationId = env.MATTERBATCH_POLAR_ORGANIZATION_ID;
  }
  const configured = UUID_RE.test(String(organizationId || "")) && organizationId !== POLAR_ORGANIZATION_PLACEHOLDER;
  return {
    apiBase,
    organizationId,
    benefitId: POLAR_BENEFIT_ID && UUID_RE.test(POLAR_BENEFIT_ID) ? POLAR_BENEFIT_ID : null,
    configured,
    testMode,
  };
}

export function isPlaceholderOrganization(id = POLAR_ORGANIZATION_ID) {
  return id === POLAR_ORGANIZATION_PLACEHOLDER || !UUID_RE.test(String(id || ""));
}
