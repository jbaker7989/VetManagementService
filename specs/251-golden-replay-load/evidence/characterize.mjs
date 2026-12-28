// #251: one CLI replay with VET_EVAL_TIMINGS=1, optionally under N busy loops (#265's load profile), summarised as numbers only.
// Usage: node specs/251-golden-replay-load/evidence/characterize.mjs <busyLoops> [label]
import { spawn, fork } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseTimings } from '../../../lib/eval/timings.js';
const loops = Number(process.argv[2] ?? 0), label = process.argv[3] ?? '';
const dir = await mkdtemp(path.join(os.tmpdir(), 'vet-251-char-'));
const load = loops ? fork(new URL('../../265-eval-replay-load/evidence/load-profile.mjs', import.meta.url), [String(loops), '240'], { stdio: 'ignore' }) : null;
if (load) await new Promise(r => setTimeout(r, 3000));
const started = Date.now();
const child = spawn(process.execPath, ['scripts/eval.js', '--replay', '--report', path.join(dir, 'r.json')], { stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, VET_EVAL_TIMINGS: '1', VET_EVAL_API_KEY: '', EVAL_MAX_CASES: '', NODE_COMPILE_CACHE: path.join(dir, 'cc') } });
let err = '', out = ''; child.stderr.on('data', d => { err += d; }); child.stdout.on('data', d => { out += d; });
const code = await new Promise(r => child.on('close', r));
const wallMs = Date.now() - started;
load?.kill('SIGTERM');
await rm(dir, { recursive: true, force: true });
const cases = parseTimings(err).filter(e => e.stage === 'case');
const median = key => { const v = cases.map(c => c[key]).filter(n => typeof n === 'number').sort((a, b) => a - b); return v.length ? v[v.length >> 1] : null; };
const sum = key => cases.reduce((n, c) => n + (c[key] ?? 0), 0);
console.log(JSON.stringify({ label, loops, code, pass: /PASS: capture/.test(out), wallMs, cases: cases.length, medianCaseMs: median('ms'),
  medianWorkerMs: median('workerMs'), medianWorkerLoadMs: median('workerLoadMs'), medianWorkerBootMs: median('workerBootMs'),
  caseTotalMs: sum('ms'), workerLoadShare: +(sum('workerLoadMs') / sum('ms')).toFixed(2) }));
