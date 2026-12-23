/**
 * Local mock of Polar's public customer-portal license-key endpoints (tests only, never shipped).
 * Mirrors the documented behaviour:
 *   validate: 200 ValidatedLicenseKey (status "granted"); 404 unknown / revoked / disabled / expired /
 *             activation missing or mismatched / benefit mismatch; 422 bad organization_id.
 *   activate: 200 LicenseKeyActivationCreated; 403 revoked/disabled/expired, activations not enabled,
 *             activation limit reached; 404 unknown key.
 *   deactivate: 204; 404 unknown.
 */
import http from "node:http";
import crypto from "node:crypto";

export async function startMockPolar() {
  const state = {
    keys: new Map(), // key -> { status, activationsEnabled, limit, activations: Map, benefit_id, expires_at }
    requests: [],
    mode: "normal", // normal | http500 | hang
    organizationId: crypto.randomUUID(),
  };

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch {}
    const send = (status, data) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(data === undefined ? "" : JSON.stringify(data));
    };
    state.requests.push({ url: req.url, body, auth: req.headers.authorization || null });
    if (state.mode === "http500") return send(500, { error: "InternalServerError" });
    if (state.mode === "hang") return; // never answers -> client timeout

    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!body.organization_id || !uuid.test(body.organization_id)) {
      return send(422, { error: "RequestValidationError", detail: [{ type: "uuid_parsing", loc: ["body", "organization_id"] }] });
    }
    const k = state.keys.get(body.key);
    const sameOrg = body.organization_id.toLowerCase() === state.organizationId.toLowerCase();
    const m = req.url.match(/\/v1\/customer-portal\/license-keys\/(validate|activate|deactivate)$/);
    if (!m) return send(404, { error: "ResourceNotFound", detail: "Not found" });
    const op = m[1];
    const usable = k && sameOrg && k.status === "granted" && !(k.expires_at && Date.parse(k.expires_at) <= Date.now());
    const lk = () => ({
      id: k.id, organization_id: state.organizationId, customer_id: crypto.randomUUID(), benefit_id: k.benefit_id,
      key: body.key, display_key: "****", status: k.status, limit_activations: k.limit ?? null, usage: 0,
      limit_usage: null, validations: 1, last_validated_at: new Date().toISOString(), expires_at: k.expires_at ?? null,
    });

    if (op === "validate") {
      if (!usable) return send(404, { error: "ResourceNotFound", detail: "Not found" });
      if (body.benefit_id && body.benefit_id !== k.benefit_id) return send(404, { error: "ResourceNotFound", detail: "Not found" });
      if (k.activationsEnabled) {
        if (!body.activation_id || !k.activations.has(body.activation_id)) return send(404, { error: "ResourceNotFound", detail: "Not found" });
      }
      k.validations = (k.validations || 0) + 1;
      return send(200, lk());
    }
    if (op === "activate") {
      if (!k || !sameOrg) return send(404, { error: "ResourceNotFound", detail: "Not found" });
      if (!usable) return send(403, { error: "NotPermitted", detail: "License key is no longer granted." });
      if (!k.activationsEnabled) return send(403, { error: "NotPermitted", detail: "License key does not support activations. Use /validate instead." });
      if (k.limit && k.activations.size >= k.limit) return send(403, { error: "NotPermitted", detail: "License key activation limit reached." });
      const id = crypto.randomUUID();
      k.activations.set(id, { label: body.label });
      return send(200, { id, license_key_id: k.id, label: body.label, meta: {}, created_at: new Date().toISOString(), modified_at: null, license_key: lk() });
    }
    if (op === "deactivate") {
      if (!k || !sameOrg || !k.activations.has(body.activation_id)) return send(404, { error: "ResourceNotFound", detail: "Not found" });
      k.activations.delete(body.activation_id);
      res.writeHead(204);
      return res.end();
    }
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  return {
    state,
    url: "http://127.0.0.1:" + port,
    addKey(key, opts = {}) {
      state.keys.set(key, {
        id: crypto.randomUUID(), status: "granted", activationsEnabled: false, limit: null,
        activations: new Map(), benefit_id: crypto.randomUUID(), expires_at: null, ...opts,
      });
      return state.keys.get(key);
    },
    setStatus(key, status) { state.keys.get(key).status = status; },
    countCalls(op) { return state.requests.filter((r) => r.url.endsWith("/" + op)).length; },
    close() { server.closeAllConnections?.(); server.close(); },
  };
}
