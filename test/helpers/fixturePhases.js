// #264: named, finite fixture phases with sanitized diagnostics and bounded reverse-order cleanup.
// A phase races its work against its own deadline and the test runner's signal; on either, the
// work's AbortSignal fires so the in-flight operation (a request, a child process) is cancelled.
// Cleanup releases every deferred resource in reverse order, each under its own deadline, and a
// stalled or failed release never blocks the ones after it.

const STEP_LIMIT = 120;

export class FixturePhaseError extends Error {
  constructor(code, message, fixture, options) {
    super(message, options);
    this.name = "FixturePhaseError";
    this.code = code;
    this.fixture = fixture;
  }
}

// Keeps only "METHOD /path": no origin, query, fragment, cookie or bearer value reaches a log.
export function sanitizeStep(label, limit = STEP_LIMIT) {
  const text = String(label ?? "");
  if (/cookie|bearer|authorization|__host-|token=/i.test(text)) return "[redacted]";
  const cleaned = text
    .replace(/https?:\/\/[^/\s]+/gi, "")
    .replace(/[?#]\S*/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.slice(0, limit);
}

const elapsed = (since, now) => Math.round(now() - since);

export function createFixturePhases({
  fixture,
  phaseMs = 10000,
  cleanupMs = 5000,
  signal,
  log = () => {},
  now = () => performance.now(),
} = {}) {
  const report = { fixture, phases: [], cleanup: [], resources: {} };
  const releases = [];
  let cleaning = null;

  const summary = () => report.phases.filter(({ outcome }) => outcome === "completed").map(({ name, ms }) => `${name} ${ms} ms`).join(", ") || "none";

  async function phase(name, work, { ms = phaseMs } = {}) {
    const started = now();
    const entry = { name, outcome: "running", ms: 0, step: null };
    report.phases.push(entry);
    const controller = new AbortController();
    const step = (label) => { entry.step = sanitizeStep(label); };
    let timer;
    let onAbort;
    const fail = (code, reason) => {
      entry.ms = elapsed(started, now);
      const message = `${fixture} fixture phase "${name}" ${reason}${entry.step ? ` (step: ${entry.step})` : ""}; completed: ${summary()}`;
      const error = new FixturePhaseError(code, message, report);
      controller.abort(error);
      log(message);
      return error;
    };
    const stopped = new Promise((_, reject) => {
      timer = setTimeout(() => {
        entry.outcome = "timed-out";
        reject(fail("FIXTURE_PHASE_TIMEOUT", `did not settle within ${ms} ms`));
      }, ms);
      onAbort = () => {
        entry.outcome = "cancelled";
        reject(fail("FIXTURE_PHASE_CANCELLED", `was cancelled by the test runner after ${elapsed(started, now)} ms`));
      };
      if (signal?.aborted) onAbort();
      else signal?.addEventListener("abort", onAbort, { once: true });
    });
    try {
      const value = await Promise.race([Promise.resolve().then(() => work(controller.signal, step)), stopped]);
      entry.outcome = "completed";
      entry.ms = elapsed(started, now);
      return value;
    } catch (error) {
      if (entry.outcome !== "running") throw error; // already a timed-out or cancelled FixturePhaseError
      entry.outcome = "failed";
      entry.ms = elapsed(started, now);
      const message = `${fixture} fixture phase "${name}" failed after ${entry.ms} ms: ${sanitizeStep(error?.message ?? error, 200)}${entry.step ? ` (step: ${entry.step})` : ""}; completed: ${summary()}`;
      log(message);
      throw new FixturePhaseError("FIXTURE_PHASE_FAILED", message, report, { cause: error });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      stopped.catch(() => {});
    }
  }

  function defer(name, release) {
    releases.push({ name, release });
  }

  async function releaseOne({ name, release }) {
    const started = now();
    let timer;
    const outcome = await Promise.race([
      Promise.resolve().then(release).then(() => ({ outcome: "released" }), (error) => ({ outcome: "failed", error: sanitizeStep(error?.message ?? error) })),
      new Promise((resolve) => { timer = setTimeout(() => resolve({ outcome: "stalled" }), cleanupMs); }),
    ]);
    clearTimeout(timer);
    return { name, ...outcome, ms: elapsed(started, now) };
  }

  async function runCleanup() {
    for (const entry of releases.reverse()) report.cleanup.push(await releaseOne(entry));
    const incomplete = report.cleanup.filter(({ outcome }) => outcome !== "released");
    if (!incomplete.length) return report;
    const details = incomplete.map(({ name, outcome, error }) => (outcome === "stalled" ? `${name} stalled after ${cleanupMs} ms` : `${name} failed: ${error}`)).join("; ");
    const message = `${fixture} fixture cleanup incomplete: ${details}`;
    log(message);
    throw new FixturePhaseError("FIXTURE_CLEANUP_INCOMPLETE", message, report);
  }

  return {
    phase,
    defer,
    cleanup: () => (cleaning ??= runCleanup()),
    track(key, value) { report.resources[key] = value; },
    report,
  };
}
