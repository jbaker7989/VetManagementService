// Round 22 validation: one CLI replay of <tree> under <loops> busy loops; median stage timings and a hash of the scored cases and totals.
// Usage: node specs/round-22-validation/evidence/h2h.mjs <tree> <loops> [extra env as JSON]
import { spawn, fork } from 'node:child_process';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import crypto from 'node:crypto';
import os from 'node:os'; import path from 'node:path';
const [tree, loopsArg, extra] = process.argv.slice(2); const loops = Number(loopsArg);
const { parseTimings } = await import(path.join(tree, 'lib/eval/timings.js'));
const dir = await mkdtemp(path.join(os.tmpdir(), 'vet-r22v-h2h-'));
const load = loops ? fork(path.join(tree, 'specs/265-eval-replay-load/evidence/load-profile.mjs'), [String(loops), '200'], { stdio: 'ignore' }) : null;
if (load) await new Promise(r => setTimeout(r, 3000));
const env = { ...process.env, VET_EVAL_TIMINGS: '1', VET_EVAL_API_KEY: '', EVAL_MAX_CASES: '', ...(extra ? JSON.parse(extra) : {}) };
delete env.NODE_COMPILE_CACHE; if (extra && JSON.parse(extra).NODE_COMPILE_CACHE) env.NODE_COMPILE_CACHE = JSON.parse(extra).NODE_COMPILE_CACHE;
const started = Date.now();
const child = spawn(process.execPath, ['scripts/eval.js', '--replay', '--report', path.join(dir, 'r.json')], { cwd: tree, stdio: ['ignore', 'pipe', 'pipe'], env });
let err = '', out = ''; child.stderr.on('data', d => { err += d; }); child.stdout.on('data', d => { out += d; });
const code = await new Promise(r => child.on("close", r));
const wallMs = Date.now() - started; load?.kill('SIGTERM');
let casesHash = null; try { const rep = JSON.parse(await readFile(path.join(dir, 'r.json'), 'utf8')); casesHash = crypto.createHash('sha256').update(JSON.stringify({ cases: rep.cases, totals: rep.totals })).digest('hex').slice(0, 16); } catch {}
await rm(dir, { recursive: true, force: true });
const cases = parseTimings(err).filter(e => e.stage === 'case');
const median = k => { const v = cases.map(c => c[k]).filter(n => typeof n === 'number').sort((a, b) => a - b); return v.length ? Math.round(v[v.length >> 1]) : null; };
console.log(JSON.stringify({ tree: path.basename(tree), loops, extra: extra ?? '', code, pass: /PASS: capture/.test(out), wallMs, cases: cases.length, medianCaseMs: median('ms'), medianWorkerMs: median('workerMs'), medianWorkerLoadMs: median('workerLoadMs'), medianWorkerBootMs: median('workerBootMs'), casesHash }));
