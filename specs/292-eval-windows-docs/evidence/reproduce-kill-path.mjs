// #292 reproduction: runReplay's kill path with process.platform reported as win32 (stubbed) versus the real POSIX path.
import { mkdtemp, mkdir, readFile, rm, readdir } from 'node:fs/promises';
import os from 'node:os'; import path from 'node:path';
const platform = process.argv[2];
if (platform === 'win32') Object.defineProperty(process, 'platform', { value: 'win32' });
const { runReplay } = await import(path.resolve('test/helpers/evalReplay.js'));
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const CHILD = `const { spawn } = require('node:child_process'); const fs = require('node:fs');
const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
fs.writeFileSync(process.env.FAKE_PID_FILE, String(g.pid)); setInterval(() => {}, 1000);`;
const root = await mkdtemp(path.join(os.tmpdir(), 'vet-292-repro-'));
const tmpDir = path.join(root, 'tmp'); await mkdir(tmpDir);
const pidFile = path.join(root, 'g.pid');
const error = await runReplay({ label: 'repro', args: ['-e', CHILD], deadlineMs: 1500, reportFile: path.join(root, 'r.json'), tmpDir,
  env: { ...process.env, FAKE_PID_FILE: pidFile } }).catch(e => e);
const g = Number(await readFile(pidFile, 'utf8'));
await new Promise(r => setTimeout(r, 500));
console.log(`platform=${process.platform} kind=${error.kind} grandchildAlive=${alive(g)} message="${error.message}"`);
try { process.kill(g, 'SIGKILL'); } catch {}
await rm(root, { recursive: true, force: true });
