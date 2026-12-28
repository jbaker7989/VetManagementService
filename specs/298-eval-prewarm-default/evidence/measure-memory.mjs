// Samples the RSS of one or more concurrent `scripts/eval.js --replay` process trees (ps, every 50 ms).
// usage: node measure.mjs <prewarm> <concurrent replays> [load loops]
import { spawn, execFileSync, fork } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const [prewarm, concurrent = '1', loops = '0'] = process.argv.slice(2);
const ROOT = process.cwd();
const busy = [];
for (let i = 0; i < Number(loops); i++) busy.push(spawn(process.execPath, ['-e', 'for(;;){}'], { stdio: 'ignore' }));
const runs = [];
for (let r = 0; r < Number(concurrent); r++) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vet-298-measure-'));
  const { NODE_COMPILE_CACHE, VET_EVAL_PREWARM, ...env } = process.env;
  const child = spawn(process.execPath, ['scripts/eval.js', '--replay', '--report', path.join(tmp, 'r.json')], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...env, TMPDIR: tmp, VET_EVAL_API_KEY: '', EVAL_MAX_CASES: '', VET_EVAL_TIMINGS: '1', ...(prewarm === 'default' ? {} : { VET_EVAL_PREWARM: prewarm }) } });
  let out = ''; child.stdout.on('data', d => { out += d; }); child.stderr.on('data', () => {});
  runs.push({ child, tmp, done: new Promise(res => child.on('close', code => res({ code, out }))) });
}
const perPid = new Map(); let peakTotal = 0; const peakPerRun = runs.map(() => 0); let peakWorkersAlive = 0;
const sample = () => {
  let rows;
  try { rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss=']).toString().trim().split('\n').map(l => l.trim().split(/\s+/).map(Number)); } catch { return; }
  let total = 0;
  runs.forEach((run, i) => {
    const root = run.child.pid; let sum = 0; let workers = 0;
    for (const [pid, ppid, rss] of rows) {
      if (pid === root) { sum += rss; perPid.set(pid, { role: 'parent', max: Math.max(perPid.get(pid)?.max ?? 0, rss) }); }
      else if (ppid === root) { sum += rss; workers++; perPid.set(pid, { role: 'worker', max: Math.max(perPid.get(pid)?.max ?? 0, rss) }); }
    }
    peakPerRun[i] = Math.max(peakPerRun[i], sum); total += sum; peakWorkersAlive = Math.max(peakWorkersAlive, workers);
  });
  peakTotal = Math.max(peakTotal, total);
};
const timer = setInterval(sample, 50);
const start = Date.now();
const results = await Promise.all(runs.map(r => r.done));
clearInterval(timer);
for (const b of busy) b.kill('SIGKILL');
for (const r of runs) rmSync(r.tmp, { recursive: true, force: true });
const workers = [...perPid.values()].filter(v => v.role === 'worker').map(v => v.max).sort((a, b) => a - b);
const parents = [...perPid.values()].filter(v => v.role === 'parent').map(v => v.max);
const mb = kb => Math.round(kb / 1024);
console.log(JSON.stringify({ prewarm, concurrent: Number(concurrent), loops: Number(loops), seconds: Math.round((Date.now() - start) / 1000),
  exit: results.map(r => r.code), pass: results.map(r => /PASS/.test(r.out)), workers: workers.length,
  workerMedianMB: mb(workers[workers.length >> 1]), workerMaxMB: mb(workers.at(-1)), parentMaxMB: Math.max(...parents.map(mb)),
  peakWorkersAlivePerRun: peakWorkersAlive, peakPerReplayMB: peakPerRun.map(mb), peakTotalMB: mb(peakTotal) }));
