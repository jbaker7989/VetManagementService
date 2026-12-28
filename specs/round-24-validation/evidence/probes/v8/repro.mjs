// Mimics test/eval-windows-limitation.test.js:106 (CLI-only SIGKILL at the first "stage":"case") N times; reports leftovers.
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rm, readFile } from 'node:fs/promises';
import os from 'node:os'; import path from 'node:path';
const ROOT = process.cwd(), N = Number(process.argv[2] || 20), TRACE = process.argv[3];
const groupAlive = pid => { try { process.kill(-pid, 0); return true; } catch { return false; } };
let bad = 0;
for (let i = 0; i < N; i++) {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'r292-')); const out = await mkdtemp(path.join(os.tmpdir(), 'r292o-'));
  const log = path.join(out, 'trace.jsonl');
  const { NODE_TEST_CONTEXT, NODE_COMPILE_CACHE, ...outer } = process.env;
  const env = { ...outer, TMPDIR: tmp, VET_EVAL_API_KEY: '', VET_EVAL_TIMINGS: '1', VET_EVAL_PREWARM: '4', ...(TRACE ? { NODE_OPTIONS: `--import=${TRACE}`, VET_TRACE_LOG: log } : {}) };
  const child = spawn(process.execPath, ['scripts/eval.js', '--replay', '--report', path.join(out, 'r.json')], { cwd: ROOT, detached: true, stdio: ['ignore', 'ignore', 'pipe'], env });
  const closed = new Promise(r => child.on('close', r));
  let stderr = '', killedAt;
  await new Promise(res => { child.stderr.on('data', c => { stderr += c; if (/"stage":"case"/.test(stderr)) res(); }); closed.then(res); });
  killedAt = Date.now(); process.kill(child.pid, 'SIGKILL'); await closed;
  for (const end = Date.now() + 60000; groupAlive(child.pid) && Date.now() < end;) await new Promise(r => setTimeout(r, 50));
  const left = await readdir(tmp);
  const cases = left.filter(n => /^vetscribe-eval-(?!cache-)/.test(n));
  const contents = await Promise.all(cases.map(async d => (await readdir(path.join(tmp, d)).catch(() => ['?'])).length));
  const stages = stderr.split('\n').filter(l => l.includes('evalTiming')).map(l => { try { return JSON.parse(l).stage; } catch { return '?'; } });
  let detail = '';
  if (TRACE && cases.length) {
    const ev = (await readFile(log, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(JSON.parse);
    for (const d of cases) detail += `\n    ${d}: ` + ev.filter(e => e.dir === d).map(e => `${e.ev}@${e.t - killedAt}${e.code !== undefined ? `(code ${e.code}${e.dirExists === undefined ? '' : ', dirExists ' + e.dirExists})` : ''}${e.msg ? `[${e.origin} ${e.code ?? ''} ${e.msg}]` : ''}${e.keys ? '[' + e.keys.length + ' keys]' : ''}`).join(' ');
    const workers = new Set(ev.filter(e => e.role === 'worker').map(e => e.dir));
    detail += `\n    workers spawned: ${workers.size}; stages seen: ${stages.join(',')}`;
  }
  if (cases.length > 1) bad++;
  console.log(`run ${i + 1}: groupGone=${!groupAlive(child.pid)} caseDirs=${cases.length} entries=[${contents}] cache=${left.filter(n => n.startsWith('vetscribe-eval-cache-')).length}${detail}`);
  try { process.kill(-child.pid, 'SIGKILL'); } catch {}
  await rm(tmp, { recursive: true, force: true }); await rm(out, { recursive: true, force: true });
}
console.log(`RESULT ${bad}/${N} runs left more than one case directory`);
