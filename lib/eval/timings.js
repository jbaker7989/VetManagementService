// #265: opt-in stage timings for `scripts/eval.js` (VET_EVAL_TIMINGS=1), written to stderr as NDJSON.
// A line carries only a fixed stage name, numeric indices, milliseconds and the run's pre-warm depth (#298): never a case
// id, content or value.
import { performance } from 'node:perf_hooks';

export const TIMING_FLAG = 'VET_EVAL_TIMINGS';
export const TIMING_STAGES = Object.freeze(['modules-loaded', 'cases-loaded', 'case', 'scored', 'report-written', 'done']);
const NUMERIC = ['index', 'of', 'ms', 'elapsedMs', 'seedMs', 'workerMs', 'workerLoadMs', 'workerBootMs', 'prewarm'];

function entryOf(input) {
  if (!TIMING_STAGES.includes(input?.stage)) return null;
  const entry = { evalTiming: 1, stage: input.stage };
  for (const key of NUMERIC) if (typeof input[key] === 'number' && Number.isFinite(input[key])) entry[key] = Math.round(input[key]);
  return entry;
}

export function formatTiming(input) {
  const entry = entryOf(input);
  if (!entry) throw new Error('Unknown eval timing stage');
  return `${JSON.stringify(entry)}\n`;
}

// Reads back only well-formed timing lines; any other stderr text is ignored.
export function parseTimings(text) {
  const entries = [];
  for (const line of String(text).split('\n')) {
    if (!line.startsWith('{"evalTiming":1')) continue;
    let value;
    try { value = JSON.parse(line); } catch { continue; }
    const entry = entryOf(value);
    if (entry && NUMERIC.every(key => value[key] === undefined || entry[key] !== undefined)) entries.push(entry);
  }
  return entries;
}

export function describeStage(entries) {
  const last = entries.at(-1);
  if (!last) return 'process start or module load (no stage reported)';
  return last.stage === 'case' && last.index !== undefined && last.of !== undefined ? `case ${last.index}/${last.of}` : last.stage;
}

export function createTimings({ env = process.env, write = line => process.stderr.write(line), now = () => performance.now() } = {}) {
  const enabled = env[TIMING_FLAG] === '1';
  return { enabled, mark(stage, fields = {}) { if (enabled) write(formatTiming({ ...fields, stage, elapsedMs: now() })); } };
}
