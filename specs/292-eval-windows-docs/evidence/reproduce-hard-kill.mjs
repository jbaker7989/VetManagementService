import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises'; import os from 'node:os'; import path from 'node:path';
const tmp = await mkdtemp(path.join(os.tmpdir(), 'vet-292-hk-')); const out = await mkdtemp(path.join(os.tmpdir(), 'vet-292-hko-'));
const { NODE_COMPILE_CACHE, NODE_TEST_CONTEXT, ...outer } = process.env;
const child = spawn(process.execPath, ['scripts/eval.js', '--replay', '--report', path.join(out, 'r.json')], { detached: true, stdio: ['ignore', 'ignore', 'pipe'],
  env: { ...outer, TMPDIR: tmp, VET_EVAL_API_KEY: '', VET_EVAL_TIMINGS: '1', VET_EVAL_PREWARM: '4' } });
let err = ''; await new Promise(r => child.stderr.on('data', c => { err += c; if (/"stage":"case"/.test(err)) r(); }));
const before = await readdir(tmp);
process.kill(child.pid, 'SIGKILL'); // what runReplay does on win32: the CLI only
const groupAlive = () => { try { process.kill(-child.pid, 0); return true; } catch { return false; } };
const t0 = Date.now(); while (groupAlive() && Date.now() - t0 < 20000) await new Promise(r => setTimeout(r, 50));
console.log('before', before.length, before.map(n => n.replace(/-[^-]+$/, '-*')).join(','));
console.log('groupEmptyAfterMs', Date.now() - t0, 'stillAlive', groupAlive());
console.log('left', (await readdir(tmp)).map(n => n.replace(/-[^-]+$/, '-*')).join(','));
try { process.kill(-child.pid, 'SIGKILL'); } catch {}
await rm(tmp, { recursive: true, force: true }); await rm(out, { recursive: true, force: true });
