// #139 DB-06 unit tests: the in-memory state backend, OIDC state sealing, the durable view of an approval
// action, and the async stores built on the state interface. No database, no network.
import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryState } from "../lib/durableState.js";
import { oidcStateKey, openOidcState, sealOidcState, staffSessionKey } from "../lib/staffOidc.js";
import { durableAction } from "../lib/approvalGate.js";
import { createRateLimiter } from "../lib/rateLimiter.js";
import { createSessionRegistry } from "../lib/sessionRegistry.js";
import { createPendingStore } from "../lib/pendingStore.js";

test("unit: OIDC login state is stored under a hash, and its nonce and verifier are sealed under the state", () => {
  const state = "s".repeat(43);
  const secret = { nonce: "nonce-synthetic-value", verifier: "verifier-synthetic-value" };
  const sealed = sealOidcState(state, secret);
  const stored = JSON.stringify({ id: oidcStateKey(state), data: sealed });
  for (const plain of [state, secret.nonce, secret.verifier]) assert.equal(stored.includes(plain), false, "no plaintext in the stored row");
  assert.match(oidcStateKey(state), /^[0-9a-f]{64}$/);
  assert.notEqual(oidcStateKey(state), oidcStateKey(`${state}x`));
  assert.deepEqual(openOidcState(state, sealed), secret);
  assert.equal(openOidcState("t".repeat(43), sealed), null, "the row is useless without the state value");
  assert.equal(openOidcState(state, { ...sealed, ct: tamper(sealed.ct) }), null, "tampering is detected");
  assert.notDeepEqual(sealOidcState(state, secret), sealed, "every seal uses a fresh IV");
  assert.match(staffSessionKey("cookie-value"), /^[0-9a-f]{64}$/);
  assert.notEqual(staffSessionKey("cookie-value"), "cookie-value");
});

// Tampering must always change the sealed field. Replacing the last characters with a constant ("AA") was a no-op
// when the random ciphertext already ended that way (about 1 seal in 4,096), so CI then saw the secret, not null.
// Flipping one bit of the decoded bytes always changes them.
function tamper(value) {
  const bytes = Buffer.from(value, "base64url");
  bytes[bytes.length - 1] ^= 0x01;
  return bytes.toString("base64url");
}
const sealEndingInAA = (state, secret) => {
  for (let i = 0; i < 200000; i++) { const sealed = sealOidcState(state, secret); if (sealed.ct.endsWith("AA")) return sealed; }
  throw new Error("no ciphertext ending in AA found");
};

test("unit: tampering with the sealed OIDC ciphertext, tag or IV is always detected, even when the ciphertext ends in AA", () => {
  const state = "s".repeat(43);
  const secret = { nonce: "nonce-synthetic-value", verifier: "verifier-synthetic-value" };
  const sealed = sealEndingInAA(state, secret);
  assert.deepEqual(openOidcState(state, sealed), secret);
  for (const field of ["ct", "tag", "iv"]) {
    const changed = tamper(sealed[field]);
    assert.notEqual(changed, sealed[field], `tampering changes ${field}`);
    assert.equal(openOidcState(state, { ...sealed, [field]: changed }), null, `tampered ${field} is detected`);
  }
});

test("unit: the durable view of an approval action keeps every data field (K3 baseVersion) and drops runtime handles", () => {
  const action = {
    tool: "upsert_visit", params: { id: "v1", diagnosis: "synthetic" }, diff: { summary: "Update visit", changes: [] },
    run: { runId: "run-1", source: "mcp" }, sessionId: "s1", source: "mcp", proposalEventId: "e1",
    baseVersion: [{ collection: "visits", id: "v1", updatedAt: "2026-12-24T00:00:00.000Z" }],
    latch: { settle() {} }, apply() {}, settle() {}, resolve() {}, markDone() {}, done: Promise.resolve(),
    recorded: Promise.resolve(), timer: setTimeout(() => {}, 0),
  };
  clearTimeout(action.timer);
  const view = durableAction(action);
  assert.deepEqual(view, {
    tool: "upsert_visit", params: { id: "v1", diagnosis: "synthetic" }, diff: { summary: "Update visit", changes: [] },
    run: { runId: "run-1", source: "mcp" }, sessionId: "s1", source: "mcp", proposalEventId: "e1",
    baseVersion: [{ collection: "visits", id: "v1", updatedAt: "2026-12-24T00:00:00.000Z" }],
  });
  assert.deepEqual(JSON.parse(JSON.stringify(view)), view, "the view is plain JSON");
  view.params.id = "changed";
  assert.equal(action.params.id, "v1", "the view is a copy");
});

test("unit: memory state takes once, expires rows and keeps insertion order", async () => {
  let now = 1000;
  const state = createMemoryState({ now: () => now });
  await state.put("pending_intakes", { id: "a", owner: "s1", data: { n: 1 }, expiresAt: 2000 });
  await state.put("pending_intakes", { id: "b", owner: "s2", data: { n: 2 }, expiresAt: 1500 });
  await state.put("pending_intakes", { id: "c", owner: "s1", data: { n: 3 }, expiresAt: 3000 });
  assert.deepEqual((await state.list("pending_intakes", { owner: "s1" })).map((row) => row.id), ["a", "c"]);
  assert.equal(await state.take("pending_intakes", "a", { owner: "s2" }), null);
  assert.equal((await state.take("pending_intakes", "a", { owner: "s1" })).data.n, 1);
  assert.equal(await state.take("pending_intakes", "a", { owner: "s1" }), null);
  now = 1600;
  assert.equal(await state.get("pending_intakes", "b"), null);
  assert.equal(await state.sweep(), 1);
  assert.equal(await state.addCapped("pending_intakes", { id: "d", owner: "s1", data: {}, expiresAt: 5000 }, { max: 1 }), false, "the per-owner cap holds");
  assert.equal(await state.addCapped("pending_intakes", { id: "d", owner: "s9", data: {}, expiresAt: 5000 }, { max: 1 }), true);
});

test("unit: two rate limiters on one state share their window (two replicas)", async () => {
  let now = 0;
  const state = createMemoryState({ now: () => now });
  const replica = () => createRateLimiter({ limit: 2, windowMs: 1000, state, scope: "chat", keyFor: () => "actor:vet-1" });
  const [a, b] = [replica(), replica()];
  const outcomes = [];
  const call = async (limiter) => {
    const res = { headers: {}, set(name, value) { this.headers[name] = value; return this; }, status(code) { this.code = code; return this; }, json() { outcomes.push(this.code); } };
    await limiter({}, res, () => outcomes.push("next"));
    return res;
  };
  await call(a); await call(b);
  const refused = await call(a);
  assert.deepEqual(outcomes, ["next", "next", 429]);
  assert.equal(refused.headers["Retry-After"], "1");
  const other = createRateLimiter({ limit: 2, windowMs: 1000, state, scope: "upload", keyFor: () => "actor:vet-1" });
  await call(other);
  assert.equal(outcomes.at(-1), "next", "scopes keep separate windows");
  now = 1000;
  await call(b);
  assert.equal(outcomes.at(-1), "next", "a new window starts");
});

test("unit: the session registry and pending store are async and share durable state", async () => {
  let now = 0;
  const state = createMemoryState({ now: () => now });
  const first = createSessionRegistry({ idleMs: 100, now: () => now, state });
  const second = createSessionRegistry({ idleMs: 100, now: () => now, state });
  const id = await first.issue("machine:mcp");
  assert.equal(await second.has(id, "machine:mcp"), true);
  assert.equal(await second.isMachine(id), true);
  assert.equal(await second.has(id, "browser"), false);
  now = 90;
  assert.equal(await second.touch(id, "machine:mcp"), true);
  now = 150;
  assert.equal(await first.has(id, "machine:mcp"), true, "a touch on one replica extends the session on the other");
  now = 300;
  assert.equal(await first.has(id, "machine:mcp"), false);

  const intakesA = createPendingStore({ ttlMs: 100, state, now: () => now });
  const intakesB = createPendingStore({ ttlMs: 100, state, now: () => now });
  const pendingId = await intakesA.add("s1", { items: [{ name: "Synthetic" }] });
  assert.deepEqual(await intakesB.take("s1", pendingId), { items: [{ name: "Synthetic" }] });
  assert.equal(await intakesA.take("s1", pendingId), null, "single use across stores");
});
