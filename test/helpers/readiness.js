import { setTimeout as sleep } from "node:timers/promises";

// A probe just after repair can share the previous in-flight storage check. Bound the entire retry,
// including HTTP requests, with one signal; callers pass it to fetch rather than changing server timing.
export async function waitForReady(probe, { timeoutMs = 5000, delayMs = 50 } = {}) {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    while (!signal.aborted) {
      const response = await probe(signal);
      if (response.status === 200) return response;
      await sleep(delayMs, undefined, { signal });
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  }
  throw new Error("readiness did not recover before the bounded deadline");
}
