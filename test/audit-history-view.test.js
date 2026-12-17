import test from "node:test";
import assert from "node:assert/strict";
import { buildAuditEvent } from "../lib/auditEvents.js";
import { createApp } from "../server.js";
import { createTempStore, startTestApp } from "./helpers/app.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";
import { call, clinicEnv, serve, signIn, machine, TOKENS, seedAuditRows, systemActor } from "./helpers/audit-history.js";

async function deployment(t, subject = "oidc|admin-1") {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const provider = await startOidcProvider({ subject });
  t.after(() => provider.close());
  const app = await serve(createApp({ dataStore: temp.store, env: clinicEnv({ issuer: provider.issuer }), allowLoopbackOIDCForTests: true }));
  t.after(() => app.close());
  const headers = await signIn(app.base, provider);
  return { temp, app, get: (route) => call(app.base, route, { headers }) };
}

for (const [subject, role, allowed] of [["oidc|admin-1", "admin", true], ["oidc|vet-1", "veterinarian", false]]) {
  test(`/api/me gives ${role} only the existing audit permissions without identity data`, async (t) => {
    const { get, app } = await deployment(t, subject);
    const res = await get("/api/me");
    assert.equal(res.status, 200);
    assert.equal(res.headers["cache-control"], "no-store");
    assert.deepEqual(JSON.parse(res.body), { role, capabilities: { auditRead: allowed, auditExport: allowed } });
    assert.equal((await call(app.base, "/api/me", { headers: { Origin: "https://clinic.test", "X-Requested-With": "vet-agent" } })).status, 401);
    assert.equal((await call(app.base, "/api/me", { headers: machine(TOKENS.auditRead) })).status, 403);
  });
}

test("/api/me local anonymous use has no audit capabilities", async (t) => {
  const app = await startTestApp();
  t.after(() => app.close());
  const res = await app.fetch("/api/me");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), { role: null, capabilities: { auditRead: false, auditExport: false } });
});

test("history view HTTP integration pages a redacted record snapshot and audits reads and role denials", async (t) => {
  const { get, temp } = await deployment(t);
  await seedAuditRows(temp, ["north", "north", "south"].map((clinicId) => ({ raw: {
    ...buildAuditEvent({ actor: systemActor(clinicId), action: "patient.update", outcome: "success", target: { type: "patient", id: "p-view" } }, { boundClinicId: clinicId }),
    protectedRevisionRef: "private-revision", owner: { phone: "private-phone" },
  } })));
  const first = await get("/api/audit/history?recordId=p-view&limit=1");
  assert.equal(first.status, 200);
  assert.ok(!first.body.includes("private-revision") && !first.body.includes("private-phone"));
  const page1 = JSON.parse(first.body);
  assert.equal(page1.items.length, 1);
  const page2 = JSON.parse((await get(`/api/audit/history?recordId=p-view&limit=1&cursor=${encodeURIComponent(page1.page.nextCursor)}`)).body);
  assert.equal(page2.items.length, 1);
  assert.ok(page1.items[0].sequence < page2.items[0].sequence);
  assert.ok([...page1.items, ...page2.items].every((e) => e.clinicId === "north" && !('protectedRevisionRef' in e)));
  const empty = JSON.parse((await get("/api/audit/history?recordId=foreign-record")).body);
  assert.deepEqual(empty.items, []);
  for (const query of ["from=invalid", `actorId=${'x'.repeat(1000)}`, "clinicId=south"]) assert.equal((await get(`/api/audit/history?${query}`)).status, 400);
  const foreignCursor = JSON.parse(Buffer.from(page1.page.nextCursor, "base64url").toString());
  foreignCursor.c = "south";
  assert.equal((await get(`/api/audit/history?recordId=p-view&limit=1&cursor=${Buffer.from(JSON.stringify(foreignCursor)).toString('base64url')}`)).status, 400);
  const vet = await deployment(t, "oidc|vet-1");
  assert.equal((await vet.get("/api/audit/history?recordId=p-view")).status, 403);
  assert.ok((await vet.temp.store.listAuditEvents({ limit: 1000 })).some((e) => e.action === "audit_history_read" && e.outcome === "denied"));
  assert.ok((await temp.store.listAuditEvents({ limit: 1000 })).filter((e) => e.action === "audit_history_read" && e.outcome === "success").length >= 3);
});
