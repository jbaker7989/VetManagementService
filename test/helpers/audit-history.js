// Shared synthetic helpers for #19 audit history tests. Real sockets, real SQLite, real OIDC fixture.
import { request } from "node:http";
import { once } from "node:events";
import { createHash } from "node:crypto";
import path from "node:path";
import { AUTHORITY_FILE } from "../../lib/store.js";
import { buildAuditEvent } from "../../lib/auditEvents.js";

export const ORIGIN = "https://clinic.test";
export const sha256 = (value) => createHash("sha256").update(value).digest("hex");
export const TOKENS = Object.freeze({
  read: "readTokenSynthetic_0123456789abcdefghijkl",
  auditRead: "auditReadSynthetic_0123456789abcdefghijk",
  auditExport: "auditExportSynthetic_0123456789abcdefghi",
});

export const clinicEnv = ({ clinicId = "north", issuer = "https://issuer.test", members } = {}) => ({
  HOST: "127.0.0.1", PORT: "3000", ALLOWED_ORIGINS: ORIGIN, VET_CLINIC_ID: clinicId,
  VET_OIDC_ISSUER: issuer, VET_OIDC_CLIENT_ID: "vet-test-client", VET_OIDC_REDIRECT_URI: `${ORIGIN}/auth/callback`,
  VET_STAFF_MEMBERS: JSON.stringify(members ?? [
    { sub: "oidc|admin-1", id: "admin-1", role: "admin" },
    { sub: "oidc|vet-1", id: "vet-1", role: "veterinarian" },
  ]),
  VET_API_CLIENTS: JSON.stringify([
    { id: "reader", sha256: sha256(TOKENS.read), permissions: ["read"] },
    { id: "auditor", sha256: sha256(TOKENS.auditRead), permissions: ["audit-read"] },
    { id: "exporter", sha256: sha256(TOKENS.auditExport), permissions: ["audit-export"] },
  ]),
});

export const machine = (token) => ({ Authorization: `Bearer ${token}`, Origin: ORIGIN });

// `signal` (optional, #264) destroys the in-flight request so a bounded fixture phase releases its socket.
// A response whose socket closes before the body completes rejects (it would otherwise never settle).
export function call(base, route, { method = "GET", headers = {}, body, signal } = {}) {
  const url = new URL(route, base);
  return new Promise((resolve, reject) => {
    const req = request(url, { method, headers: { Host: "clinic.test", ...headers }, ...(signal ? { signal } : {}) }, (res) => {
      const chunks = [];
      let received = 0;
      res.on("data", (chunk) => { chunks.push(chunk); received += chunk.length; });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
      res.on("error", () => {}); // reported once, with the byte counts, on close
      res.on("close", () => {
        if (res.complete) return;
        const expected = res.headers["content-length"];
        reject(Object.assign(new Error(`response closed before completion (${received}${expected ? ` of ${expected}` : ""} bytes) for ${method} ${url.pathname}`), { code: "FIXTURE_RESPONSE_INCOMPLETE" }));
      });
    });
    req.on("error", reject);
    if (body !== undefined) req.end(JSON.stringify(body)); else req.end();
  });
}

export async function serve(app) {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    async close() { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); },
  };
}

// Completes the real authorization-code flow against the fixture provider; returns browser API headers.
// `signal` and `onStep` (optional, #264) cancel the flow and name its current request (method and path only).
export async function signIn(base, provider, { signal, onStep = () => {} } = {}) {
  onStep("GET /auth/login");
  const login = await call(base, "/auth/login", { signal });
  const state = /__Host-vet-oidc=([^;]+)/.exec(login.headers["set-cookie"].find((cookie) => cookie.startsWith("__Host-vet-oidc=")))[1];
  const authorize = new URL(login.headers.location);
  onStep(`GET ${authorize.pathname}`);
  const authorized = await call(provider.issuer, `${authorize.pathname}${authorize.search}`, { signal });
  const callback = new URL(authorized.headers.location);
  onStep(`GET ${callback.pathname}`);
  const signedIn = await call(base, `${callback.pathname}${callback.search}`, { headers: { Cookie: `__Host-vet-oidc=${state}` }, signal });
  if (signedIn.status !== 302) throw new Error(`sign-in failed with ${signedIn.status}`);
  const cookie = /__Host-vet-staff=([^;]+)/.exec(signedIn.headers["set-cookie"].find((value) => value.startsWith("__Host-vet-staff=")))[1];
  return { Cookie: `__Host-vet-staff=${cookie}`, Origin: ORIGIN, "X-Requested-With": "vet-agent" };
}

// Seeds rows straight into the real SQLite audit table (bulk, one transaction) for scan-budget and
// copied-authority scenarios. Rows are versioned envelopes built by the production builder unless raw.
export async function seedAuditRows(temp, rows) {
  await temp.store.listAuditEvents({ limit: 1 }); // opens/creates the authority first
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path.join(path.dirname(temp.patientsPath), AUTHORITY_FILE));
  db.exec("PRAGMA busy_timeout = 5000");
  const insert = db.prepare("INSERT INTO audit_events (event_id, request_id, action, fingerprint, event) VALUES (?, ?, ?, ?, ?)");
  try {
    db.exec("BEGIN IMMEDIATE");
    for (const row of rows) {
      const event = row.raw ?? buildAuditEvent(row.input, { boundClinicId: row.boundClinicId ?? null, ...(row.now ? { now: row.now } : {}) });
      insert.run(event.eventId, event.requestId ?? event.eventId, event.action ?? "unknown", "seed", JSON.stringify(event));
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

export const systemActor = (clinicId = "north") => ({ type: "system", id: "seed", clinicId, role: "service" });
