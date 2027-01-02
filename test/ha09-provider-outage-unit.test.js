// #185 HA-09 unit: the deferred job state (K3), the outage error contract and its audit vocabulary. No model calls.
import test from "node:test";
import assert from "node:assert/strict";
import { claimJob, deferredPatch, DEFER_RETRY_MS, STALE_MS } from "../lib/agents/jobs.js";
import { isProviderUnavailable, PROVIDER_UNAVAILABLE, PROVIDER_UNAVAILABLE_MESSAGE } from "../lib/agents/providerOutage.js";
import { buildAuditEvent, METADATA_REASONS, validateMetadata } from "../lib/auditEvents.js";
import { ROUTE_INVENTORY } from "../lib/httpAudit.js";
import { isPublicError, publicMessage } from "../lib/publicError.js";
import { createProviderPoolStub, ProviderUnavailableError } from "./helpers/providerPoolStub.js";

const LEASE = 60_000;
const T0 = 1_800_000_000_000;
const queued = (extra = {}) => ({ agentId: "visit-summary", event: "visit.closed", visitId: "v-1", status: "queued", attempts: 0, queuedAt: T0, nextAt: T0, ...extra });

test("HA-09 unit AC2: a queued job is claimed during an outage (so it can be deferred), a deferred one waits for a provider", () => {
  assert.equal(claimJob(queued(), T0, LEASE, { available: false }).status, "running", "queued work is taken and then deferred, not left queued");
  const deferred = queued({ status: "deferred", deferredAt: T0, nextAt: T0 });
  assert.equal(claimJob(deferred, T0 + 1000, LEASE, { available: false }), null, "no provider: the deferred job waits");
  const resumed = claimJob(deferred, T0 + 1000, LEASE, { available: true });
  assert.equal(resumed.status, "running");
  assert.equal(resumed.attempts, 1);
  assert.equal(resumed.leaseUntil, T0 + 1000 + LEASE);
  assert.equal(claimJob({ ...deferred, nextAt: T0 + 5000 }, T0 + 1000, LEASE, { available: true }), null, "a re-check time is respected");
  assert.equal(claimJob(queued(), T0, LEASE).status, "running", "available is the default: existing callers are unchanged");
});

test("HA-09 unit AC2: deferring gives the attempt back, keeps the first deferral time and source digest", () => {
  const running = { ...queued(), status: "running", attempts: 2, claim: "c", leaseUntil: T0 + LEASE };
  const first = deferredPatch(running, T0 + 10, { digest: "d1" });
  assert.deepEqual(first, { status: "deferred", attempts: 1, deferredAt: T0 + 10, nextAt: T0 + 10, sourceDigest: "d1" });
  const again = deferredPatch({ ...running, ...first, status: "running", attempts: 2 }, T0 + 99, { digest: "d2", retryMs: DEFER_RETRY_MS });
  assert.equal(again.attempts, 1, "a deferral never counts toward the three attempts");
  assert.equal(again.deferredAt, T0 + 10, "the outage started at the first deferral");
  assert.equal(again.sourceDigest, "d1", "sources are compared with what they were when the job was first deferred");
  assert.equal(again.nextAt, T0 + 99 + DEFER_RETRY_MS);
  assert.equal(DEFER_RETRY_MS, 15_000);
});

test("HA-09 unit AC2: a deferred job past 24 hours is claimed even while providers are down, so it can be closed as stale", () => {
  const deferred = queued({ status: "deferred", deferredAt: T0, nextAt: T0 });
  assert.equal(STALE_MS, 86_400_000);
  assert.equal(claimJob(deferred, T0 + STALE_MS, LEASE, { available: false }), null, "exactly 24 hours is still in time");
  assert.equal(claimJob(deferred, T0 + STALE_MS + 1, LEASE, { available: false }).status, "running");
});

test("HA-09 unit AC1: the outage error is public, value-free and recognised by its code", () => {
  const error = new ProviderUnavailableError();
  assert.equal(error.code, PROVIDER_UNAVAILABLE);
  assert.equal(error.message, "The assistant is unavailable right now; nothing was sent to a model.");
  assert.equal(PROVIDER_UNAVAILABLE_MESSAGE, error.message);
  assert.equal(isProviderUnavailable(error), true);
  assert.equal(isProviderUnavailable(Object.assign(new Error("x"), { code: PROVIDER_UNAVAILABLE })), true, "any error with the code (#214's class)");
  for (const other of [new Error("x"), null, undefined, "PROVIDER_UNAVAILABLE", { code: "TIMEOUT" }]) assert.equal(isProviderUnavailable(other), false);
  assert.equal(isPublicError(error), true);
  assert.equal(publicMessage(error, "fallback"), PROVIDER_UNAVAILABLE_MESSAGE);
});

test("HA-09 unit: the K1 stub hands draft agents only the first model and reports value-free status", async () => {
  const pool = createProviderPoolStub({ models: [{ provider: "stub-a", id: "a" }, { provider: "stub-b", id: "b" }] });
  assert.deepEqual(await pool.candidates("visit-summary"), [{ provider: "stub-a", id: "a" }], "a draft agent never fails over in the stub (it has no reports)");
  assert.deepEqual((await pool.candidates("clinic")).map((m) => m.provider), ["stub-a", "stub-b"]);
  pool.down("stub-a");
  assert.deepEqual(await pool.candidates("visit-summary"), []);
  assert.equal(pool.status().available, true, "the secondary still serves evaluated agents");
  pool.down();
  assert.deepEqual(pool.status().providers.map((p) => p.state), ["open", "open"]);
  assert.equal(pool.status().available, false);
  await assert.rejects(pool.run("clinic", async () => "never"), { code: PROVIDER_UNAVAILABLE });
  pool.up();
  assert.equal(pool.status().available, true);
});

test("HA-09 unit: the outage audit events and reason are accepted by the closed vocabulary", () => {
  assert.ok(METADATA_REASONS.includes("provider_unavailable"));
  assert.deepEqual(validateMetadata({ source: "workflow", reason: "provider_unavailable", attempt: 1 }), { source: "workflow", reason: "provider_unavailable", attempt: 1 });
  for (const action of ["agent.provider_unavailable", "agent.job_deferred"]) {
    const event = buildAuditEvent({ action, outcome: "failure", actor: { type: "system", id: "agent", clinicId: null, role: "service" },
      target: { type: "visit", id: "v-1" }, metadata: { source: "workflow", reason: "provider_unavailable" } });
    assert.equal(event.action, action);
    assert.equal(event.metadata.reason, "provider_unavailable");
  }
});

test("HA-09 unit AC1: GET /api/agents/status is in the route inventory, open to staff, never a disclosure", () => {
  const route = ROUTE_INVENTORY.find((entry) => entry.method === "GET" && entry.path === "/api/agents/status");
  assert.ok(route, "add a ROUTE_INVENTORY entry");
  assert.equal(route.auth, "api");
  assert.equal(route.kind, "none");
  assert.deepEqual(route.audit, ["request_guard"]);
});

// Codex N2: during a provider outage Ask Rx's 503 carries PROVIDER_UNAVAILABLE and must show the server's message,
// not the recommendation-log text that every other 503 maps to.
test("HA-09 unit AC1: the Ask Rx page shows the outage message for a PROVIDER_UNAVAILABLE 503, and log outages keep theirs", async () => {
  const { failureMessage, rxMessage } = await import("../public/rx.js");
  const outage = Object.assign(new Error(PROVIDER_UNAVAILABLE_MESSAGE), { status: 503, code: PROVIDER_UNAVAILABLE });
  assert.equal(failureMessage(outage), PROVIDER_UNAVAILABLE_MESSAGE);
  const log = Object.assign(new Error("anything"), { status: 503 });
  assert.equal(failureMessage(log), rxMessage(503), "a 503 without the code is still the log-unavailable text");
});
