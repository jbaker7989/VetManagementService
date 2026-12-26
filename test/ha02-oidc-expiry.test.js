// #178 HA-02 (validation F2, F5): absolute deadlines are never rebased, and staff sign-in decides token expiry and
// Retry-After on the transaction's clock. Uses the real fixture issuer, the signed authorization-code flow, the real
// staff callback and durable state over a real SQLite authority whose transaction clock is controlled (a database
// clock), with the app host 5 minutes slow or fast.
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { once } from "node:events";
import { createTempStore } from "./helpers/app.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";
import { createStaffOidc } from "../lib/staffOidc.js";
import { createClinicIdentity } from "../lib/clinicIdentity.js";
import { createDurableState, createMemoryState } from "../lib/durableState.js";
import { createRateLimiter } from "../lib/rateLimiter.js";

const SKEWS = [-5 * 60_000, 5 * 60_000];

// A real authority whose t.now() is the controlled "database" clock.
function databaseClockOver(authority, clock) {
  const wrap = (t) => ({ ...t, now: async () => clock.db });
  return { clockSource: "database", read: (work) => authority.read((t) => work(wrap(t))), write: (work, hooks) => authority.write((t) => work(wrap(t)), hooks) };
}

// skewMs shifts the host clock the app is given (now); globalSkewMs shifts the process's own Date.now, which is what
// the OIDC library checks token times against (N1). Token times are set on database time.
async function signIn(t, skewMs, { globalSkewMs = 0, claims = (db) => ({ exp: db / 1000 + 60 }) } = {}) {
  const realNow = Date.now;
  const temp = await createTempStore();
  t.after(() => temp.close());
  const clock = { db: Math.floor(realNow() / 1000) * 1000 };
  const tokenClaims = claims(clock.db);
  const tokenExpiry = tokenClaims.exp * 1000;
  const provider = await startOidcProvider({ subject: "ha02", claims: tokenClaims });
  t.after(() => provider.close());
  if (globalSkewMs) {
    Date.now = () => realNow() + globalSkewMs;
    t.after(() => { Date.now = realNow; });
  }
  const hostNow = () => (globalSkewMs ? Date.now() : clock.db + skewMs);
  const state = createDurableState({ authority: databaseClockOver(temp.store.authority, clock), now: hostNow });
  const app = express();
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const env = { VET_CLINIC_ID: "ha02", VET_OIDC_ISSUER: provider.issuer, VET_OIDC_CLIENT_ID: "vet-test-client", VET_OIDC_REDIRECT_URI: `${url}/auth/callback`,
    VET_STAFF_MEMBERS: JSON.stringify([{ sub: "ha02", id: "ha02", role: "staff" }]) };
  const oidc = createStaffOidc({ env, identity: createClinicIdentity(env), allowLoopbackOIDCForTests: true, state, now: hostNow });
  app.get("/auth/login", oidc.login);
  app.get("/auth/callback", oidc.callback);
  const login = await fetch(`${url}/auth/login`, { redirect: "manual" });
  const cookie = login.headers.getSetCookie().find((c) => c.startsWith("__Host-vet-oidc=")).split(";")[0];
  const authorized = await fetch(login.headers.get("location"), { redirect: "manual" });
  const callback = await fetch(authorized.headers.get("location"), { redirect: "manual", headers: { Cookie: cookie } });
  const staff = callback.headers.getSetCookie().find((c) => c.startsWith("__Host-vet-staff="));
  return { callback, staff, clock, tokenExpiry, state, oidc };
}

for (const skewMs of SKEWS) {
  const label = `host ${skewMs > 0 ? "5 minutes fast" : "5 minutes slow"}`;
  test(`HA-02 F2 integration (${label}): a live token signs in, and the staff session never outlives the token's exp`, async (t) => {
    const { callback, staff, clock, tokenExpiry, state, oidc } = await signIn(t, skewMs);
    assert.equal(callback.status, 302, "a token with a minute of database time left is not refused");
    assert.ok(staff, "a staff session cookie is issued");
    const maxAge = Number(/Max-Age=(\d+)/.exec(staff)[1]);
    assert.ok(maxAge <= 60 && maxAge >= 55, `the cookie lives as long as the token has left on database time (got ${maxAge})`);
    const [row] = await state.list("staff_sessions");
    assert.equal(row.expiresAt, tokenExpiry, "the absolute token expiry is stored as-is, never rebased");
    const req = { headers: { cookie: staff.split(";")[0] } };
    clock.db = tokenExpiry - 1_000;
    assert.equal((await oidc.actorFor(req)).type, "staff", "live until the token expires");
    clock.db = tokenExpiry + 1_000;
    assert.notEqual((await oidc.actorFor(req)).type, "staff", "never authenticated after the signed token's exp");
  });
}

test("HA-02 F2 unit: durable state stores relative TTLs on the transaction clock and absolute deadlines as-is", async () => {
  const calls = [];
  const tx = { now: async () => 9_000_000, putState: async (table, row) => { calls.push(row); }, countState: async () => 0, getState: async () => ({ id: "s", owner: "o", data: {}, expiresAt: 9_500_000 }) };
  const state = createDurableState({ authority: { clockSource: "database", read: async (w) => w(tx), write: async (w) => w(tx) }, now: () => 1_000 });
  await state.put("staff_sessions", { id: "a", data: {}, ttlMs: 60_000 });
  await state.put("staff_sessions", { id: "b", data: {}, notAfter: 9_030_000 });
  await state.put("staff_sessions", { id: "c", data: {}, ttlMs: 60_000, notAfter: 9_030_000 });
  await state.put("staff_sessions", { id: "d", data: {}, ttlMs: 10_000, notAfter: 9_030_000 });
  await state.addCapped("pending_approvals", { id: "e", owner: "o", data: {}, ttlMs: 5_000 }, { max: 3 });
  await state.touch("chat_sessions", "s", { owner: "o", ttlMs: 7_000 });
  assert.deepEqual(calls.map((row) => [row.id, row.expiresAt]), [["a", 9_060_000], ["b", 9_030_000], ["c", 9_030_000], ["d", 9_010_000], ["e", 9_005_000], ["s", 9_007_000]]);
  for (const row of calls) { assert.equal("ttlMs" in row, false); assert.equal("notAfter" in row, false); }

  const memory = createMemoryState({ now: () => 1_000 });
  await memory.put("staff_sessions", { id: "m", data: {}, ttlMs: 60_000, notAfter: 30_000 });
  assert.equal((await memory.get("staff_sessions", "m")).expiresAt, 30_000);
});

for (const skewMs of SKEWS) {
  test(`HA-02 F5 unit (host ${skewMs > 0 ? "fast" : "slow"} by 5 minutes): Retry-After is the window's remaining database time`, async () => {
    const dbNow = 1_000_000;
    const tx = { now: async () => dbNow, hitRateWindow: async ({ now, windowMs }) => ({ count: 2, resetAt: now + windowMs }) };
    const state = createDurableState({ authority: { clockSource: "database", read: async (w) => w(tx), write: async (w) => w(tx) }, now: () => dbNow + skewMs });
    const limiter = createRateLimiter({ state, limit: 1, windowMs: 60_000 });
    const headers = {};
    const res = { set(k, v) { headers[k] = v; return this; }, status(code) { this.code = code; return this; }, json() { return this; } };
    await limiter({ ip: "127.0.0.1" }, res, () => assert.fail("limited"));
    assert.equal(res.code, 429);
    assert.equal(headers["Retry-After"], "60");
  });
}

// N1: the process's own Date.now is skewed, so the OIDC library's exp/nbf checks would run on the wrong clock unless
// they are given database time. iat in the future beyond the 30 s tolerance is refused on database time.
for (const globalSkewMs of SKEWS) {
  const label = `Date.now ${globalSkewMs > 0 ? "5 minutes fast" : "5 minutes slow"}`;
  test(`HA-02 N1 integration (${label}): a token live on database time is accepted and its session ends at exp`, async (t) => {
    const { callback, staff, clock, tokenExpiry, state, oidc } = await signIn(t, 0, { globalSkewMs, claims: (db) => ({ iat: db / 1000, exp: db / 1000 + 60 }) });
    assert.equal(callback.status, 302, "a live token is not refused because the host clock is skewed");
    const [row] = await state.list("staff_sessions");
    assert.equal(row.expiresAt, tokenExpiry);
    const req = { headers: { cookie: staff.split(";")[0] } };
    assert.equal((await oidc.actorFor(req)).type, "staff");
    clock.db = tokenExpiry + 1_000;
    assert.notEqual((await oidc.actorFor(req)).type, "staff");
  });
  test(`HA-02 N1 integration (${label}): a token expired on database time is refused`, async (t) => {
    const { callback, staff, state } = await signIn(t, 0, { globalSkewMs, claims: (db) => ({ iat: db / 1000 - 600, exp: db / 1000 - 60 }) });
    assert.equal(callback.status, 401);
    assert.equal(staff, undefined);
    assert.deepEqual(await state.list("staff_sessions"), []);
  });
  test(`HA-02 N1 integration (${label}): a token issued in the future beyond the allowed skew is refused`, async (t) => {
    const { callback, staff } = await signIn(t, 0, { globalSkewMs, claims: (db) => ({ iat: db / 1000 + 120, exp: db / 1000 + 600 }) });
    assert.equal(callback.status, 401);
    assert.equal(staff, undefined);
  });
}

test("HA-02 N1 control (no skew): live accepted; expired, future-issued and not-yet-valid tokens refused", async (t) => {
  const cases = [
    [(db) => ({ iat: db / 1000, exp: db / 1000 + 60 }), 302],
    [(db) => ({ iat: db / 1000 + 10, exp: db / 1000 + 60 }), 302], // within the 30 s tolerance
    [(db) => ({ iat: db / 1000 - 600, exp: db / 1000 - 60 }), 401],
    [(db) => ({ iat: db / 1000 + 120, exp: db / 1000 + 600 }), 401],
    [(db) => ({ iat: db / 1000, nbf: db / 1000 + 120, exp: db / 1000 + 600 }), 401],
  ];
  for (const [claims, status] of cases) {
    const { callback } = await signIn(t, 0, { claims });
    assert.equal(callback.status, status, JSON.stringify(claims(0)));
  }
});
