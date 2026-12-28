// #297: interleaved start-up and memory of eval case workers started from source and from the per-run bundle.
// Usage: node specs/297-eval-worker-boot/evidence/characterize.mjs [rounds=15]
// Each round forks one source worker and one bundled worker (same compile cache), waits for `ready`, samples its RSS
// with ps, and kills it. Numbers only; no case runs.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnWorker } from '../../../lib/eval/workerPool.js';
import { ROOT } from '../../../lib/eval/runner.js';
import { createWorkerBundle, WORKER_SOURCE } from '../../../lib/eval/workerBundle.js';

const rounds = Number(process.argv[2] ?? 15);
const cache = mkdtempSync(path.join(os.tmpdir(), 'vet-297-cache-'));
const bundler = createWorkerBundle();
const started = performance.now();
const { script: bundle, bundled } = await bundler.script();
const buildMs = performance.now() - started;
if (!bundled) throw new Error('no bundle could be built');
const runs = { source: { boot: [], rss: [] }, bundle: { boot: [], rss: [] } };
const once = async (name, script) => {
  const slot = await spawnWorker({ script, cwd: ROOT, environment: directory => ({ ...process.env, NODE_COMPILE_CACHE: cache, VET_MODE: 'development', VET_DATA_DIR: directory, VET_CLINIC_ID: '' }) });
  await Promise.race([slot.ready, slot.exit]);
  if (slot.bootMs === null) throw new Error(`${name} worker exited before ready`);
  runs[name].boot.push(slot.bootMs);
  runs[name].rss.push(Number(execFileSync('ps', ['-o', 'rss=', '-p', String(slot.pid)], { encoding: 'utf8' }).trim()) / 1024);
  await slot.dispose();
};
try {
  await once('source', WORKER_SOURCE); await once('bundle', bundle); // warm the compile cache
  for (const name of Object.keys(runs)) runs[name] = { boot: [], rss: [] };
  for (let i = 0; i < rounds; i++) { await once('source', WORKER_SOURCE); await once('bundle', bundle); }
} finally { await bundler.release(); rmSync(cache, { recursive: true, force: true }); }
const q = (values, p) => { const s = [...values].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.floor(s.length * p))]); };
console.log(`node ${process.version}, ${os.availableParallelism()} CPUs, load average ${os.loadavg().map(n => n.toFixed(1)).join(' ')}; bundle build ${Math.round(buildMs)} ms`);
for (const [name, { boot, rss }] of Object.entries(runs)) {
  console.log(`${name.padEnd(6)} n=${boot.length} workerBootMs median ${q(boot, 0.5)} p10 ${q(boot, 0.1)} p90 ${q(boot, 0.9)}; RSS at ready median ${q(rss, 0.5)} MB p90 ${q(rss, 0.9)} MB`);
}
console.log(`median workerBootMs ratio bundle/source: ${(q(runs.bundle.boot, 0.5) / q(runs.source.boot, 0.5)).toFixed(2)}`);
