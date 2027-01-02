// #264 unit: fixture phase deadlines, sanitized diagnostics, cancellation and bounded reverse cleanup.
import test from "node:test";
import assert from "node:assert/strict";
import { createFixturePhases, sanitizeStep } from "./helpers/fixturePhases.js";

const never = () => new Promise(() => {});

test("a stalled phase fails at its deadline naming the fixture, phase, step and completed phases, and aborts its signal", async () => {
  const phases = createFixturePhases({ fixture: "conversation-viewer", phaseMs: 20 });
  assert.equal(await phases.phase("store", async () => "ready"), "ready");
  let seen;
  const started = performance.now();
  await assert.rejects(phases.phase("sign-in", (signal, step) => {
    seen = signal;
    step("GET /authorize?client_id=vet&state=s3cret-state#frag");
    return never();
  }), (error) => {
    assert.equal(error.code, "FIXTURE_PHASE_TIMEOUT");
    assert.match(error.message, /^conversation-viewer fixture phase "sign-in" did not settle within 20 ms/);
    assert.match(error.message, /step: GET \/authorize\)?/);
    assert.match(error.message, /completed: store \d+ ms/);
    assert.doesNotMatch(error.message, /s3cret|client_id|frag/);
    assert.equal(error.fixture.phases.at(-1).outcome, "timed-out");
    return true;
  });
  assert.ok(performance.now() - started < 1000, "the deadline, not the work, ends the phase");
  assert.equal(seen.aborted, true, "the stalled operation is told to cancel");
});

test("step labels keep only method and path; query, fragment, cookies and bearer tokens are dropped", () => {
  assert.equal(sanitizeStep("GET /auth/callback?code=abc&state=def"), "GET /auth/callback");
  assert.equal(sanitizeStep("GET http://127.0.0.1:1234/authorize?x=1#y"), "GET /authorize");
  assert.equal(sanitizeStep("Cookie: __Host-vet-staff=secret"), "[redacted]");
  assert.equal(sanitizeStep("Bearer abc.def"), "[redacted]");
  assert.ok(sanitizeStep("x".repeat(500)).length <= 120);
});

test("an aborted test signal cancels the current phase with a diagnostic", async () => {
  const controller = new AbortController();
  const messages = [];
  const phases = createFixturePhases({ fixture: "conversation-viewer", phaseMs: 60000, signal: controller.signal, log: (message) => messages.push(message) });
  const pending = phases.phase("seed-messages", () => never());
  setImmediate(() => controller.abort());
  await assert.rejects(pending, (error) => {
    assert.equal(error.code, "FIXTURE_PHASE_CANCELLED");
    assert.match(error.message, /phase "seed-messages" was cancelled by the test runner after \d+ ms/);
    return true;
  });
  assert.ok(messages.some((message) => message.includes('phase "seed-messages"')), "the diagnostic reaches the test log");
});

test("cleanup releases in reverse order, bounds each release, continues past stalls and failures, and reports them", async () => {
  const order = [];
  const phases = createFixturePhases({ fixture: "conversation-viewer", cleanupMs: 20 });
  phases.defer("temp-directory", async () => { order.push("temp-directory"); });
  phases.defer("store", () => { order.push("store"); return never(); });
  phases.defer("provider", () => { order.push("provider"); throw new Error("synthetic close failure"); });
  phases.defer("relay", async () => { order.push("relay"); });
  const started = performance.now();
  await assert.rejects(phases.cleanup(), (error) => {
    assert.equal(error.code, "FIXTURE_CLEANUP_INCOMPLETE");
    assert.match(error.message, /store stalled after 20 ms/);
    assert.match(error.message, /provider failed: synthetic close failure/);
    return true;
  });
  assert.ok(performance.now() - started < 1000);
  assert.deepEqual(order, ["relay", "provider", "store", "temp-directory"]);
  assert.deepEqual(phases.report.cleanup.map(({ name, outcome }) => [name, outcome]), [["relay", "released"], ["provider", "failed"], ["store", "stalled"], ["temp-directory", "released"]]);
  // A second cleanup (for example a duplicate after hook) does not release twice.
  await assert.rejects(phases.cleanup(), { code: "FIXTURE_CLEANUP_INCOMPLETE" });
  assert.equal(order.length, 4);
});

test("a clean cleanup resolves with every resource released", async () => {
  const phases = createFixturePhases({ fixture: "conversation-viewer" });
  phases.defer("a", async () => {});
  phases.defer("b", () => undefined);
  const report = await phases.cleanup();
  assert.deepEqual(report.cleanup.map(({ outcome }) => outcome), ["released", "released"]);
});

test("a phase whose work fails is reported with the phase, step and completed phases, keeping the cause", async () => {
  const phases = createFixturePhases({ fixture: "conversation-viewer", phaseMs: 60000 });
  await phases.phase("store", async () => {});
  const cause = Object.assign(new Error("response closed before completion (4 of 40 bytes) for GET /authorize?state=s3cret"), { code: "FIXTURE_RESPONSE_INCOMPLETE" });
  await assert.rejects(phases.phase("sign-in", async (_signal, step) => { step("GET /authorize"); throw cause; }), (error) => {
    assert.equal(error.code, "FIXTURE_PHASE_FAILED");
    assert.match(error.message, /^conversation-viewer fixture phase "sign-in" failed after \d+ ms: response closed before completion \(4 of 40 bytes\) for GET \/authorize \(step: GET \/authorize\); completed: store \d+ ms$/);
    assert.doesNotMatch(error.message, /s3cret/);
    assert.equal(error.cause, cause);
    assert.equal(error.fixture.phases.at(-1).outcome, "failed");
    return true;
  });
});

// Integration-run finding (Codex, 48f2d29): a short test deadline must cover only the controlled stall,
// never the ordinary work before it. tighten(ms) starts that deadline once the stall is reached.
test("tighten() applies a short deadline only from the stalled step onward; slow ordinary work before it is not cut off", async () => {
  const phases = createFixturePhases({ fixture: "conversation-viewer", phaseMs: 60000 });
  await assert.rejects(phases.phase("sign-in", async (_signal, step, tighten) => {
    step("GET /auth/login");
    await new Promise((resolve) => setTimeout(resolve, 60)); // ordinary work slower than the stall deadline
    step("GET /authorize");
    tighten(20);
    return never();
  }), (error) => {
    assert.equal(error.code, "FIXTURE_PHASE_TIMEOUT");
    assert.match(error.message, /phase "sign-in" did not settle within 20 ms of reaching its stalled step \(phase ran \d+ ms\) \(step: GET \/authorize\)/);
    return true;
  });
});

test("a per-resource cleanup deadline bounds only that resource; others keep the default", async () => {
  const phases = createFixturePhases({ fixture: "conversation-viewer", cleanupMs: 2000 });
  phases.defer("store", () => never(), { ms: 20 });
  phases.defer("app-server", () => new Promise((resolve) => setTimeout(resolve, 60))); // slower than 20 ms, within 2000
  await assert.rejects(phases.cleanup(), (error) => {
    assert.equal(error.code, "FIXTURE_CLEANUP_INCOMPLETE");
    assert.equal(error.message, "conversation-viewer fixture cleanup incomplete: store stalled after 20 ms");
    return true;
  });
  assert.deepEqual(phases.report.cleanup.map(({ name, outcome }) => [name, outcome]), [["app-server", "released"], ["store", "stalled"]]);
});

test("a resource deferred after cleanup began (late work of a timed-out phase) is released at once", async () => {
  const phases = createFixturePhases({ fixture: "conversation-viewer" });
  await phases.cleanup();
  let released = false;
  phases.defer("store-directory", async () => { released = true; });
  await phases.settled();
  assert.equal(released, true);
  assert.deepEqual(phases.report.cleanup.map(({ name, outcome, late }) => [name, outcome, late]), [["store-directory", "released", true]]);
});
