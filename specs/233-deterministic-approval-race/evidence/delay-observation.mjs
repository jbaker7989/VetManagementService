// #233 AC3: delayed-observation preload (test evidence only, never loaded by the app or the suite).
// Usage: node --import ./specs/233-deterministic-approval-race/evidence/delay-observation.mjs --test <files>
// Stands in for a slow or descheduled runner: the first VET_DELAY_COUNT real timers asking for at most
// VET_DELAY_MAX_MS fire after VET_DELAY_TO_MS instead (defaults: the first timer of 10 ms or less fires at 400 ms,
// as in the issue's reproduction). VET_DELAY_COUNT=all delays every such timer. The preload's own env is read once.
// To reproduce the old failure, delay the right timer: run only the target test with --test-name-pattern, or set
// VET_DELAY_COUNT=all. Otherwise the first short timer may belong to another test in the file and the run can pass.
const count = process.env.VET_DELAY_COUNT === "all" ? Infinity : Number(process.env.VET_DELAY_COUNT ?? 1);
const maxMs = Number(process.env.VET_DELAY_MAX_MS ?? 10);
const toMs = Number(process.env.VET_DELAY_TO_MS ?? 400);
const real = globalThis.setTimeout;
let delayed = 0;
globalThis.setTimeout = function delayedSetTimeout(callback, ms, ...args) {
  if (delayed < count && typeof callback === "function" && (Number(ms) || 0) <= maxMs) {
    delayed++;
    return real.call(this, callback, toMs, ...args);
  }
  return real.call(this, callback, ms, ...args);
};
process.on("exit", () => { if (process.env.VET_DELAY_REPORT) process.stderr.write(`delay-observation: delayed ${delayed} timer(s) to ${toMs} ms\n`); });
