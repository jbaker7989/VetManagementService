// #243: run the real `npm run test:browser` runner flags over chosen test files in a child `node --test`, and report
// which Chrome browser processes the launcher started (VET_CHROME_LAUNCH_LOG) and whether any is still alive.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

// The flags `npm run test:browser` passes to `node --test`, without its file glob.
export async function browserRunnerFlags() {
  const pkg = JSON.parse(await readFile(path.join(repoRoot, 'package.json'), 'utf8'));
  const words = pkg.scripts['test:browser'].trim().split(/\s+/);
  if (words[0] !== 'node' || words[1] !== '--test') throw new Error(`unexpected test:browser script: ${pkg.scripts['test:browser']}`);
  return words.slice(2).filter((word) => word.startsWith('--'));
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

export async function runBrowserRunner(t, files, { timeout = 240000, env = {} } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vet-browser-runner-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const launchLog = path.join(dir, 'chrome-launches.jsonl');
  const flags = await browserRunnerFlags();
  const childEnv = { ...process.env, ...env, VET_CHROME_LAUNCH_LOG: launchLog };
  delete childEnv.VET_CHROME_WS; // the nested run must start (and stop) its own Chrome, not borrow the outer run's
  delete childEnv.NODE_TEST_CONTEXT; // a normal top-level runner, not a child of this test process
  const started = Date.now();
  const child = spawn(process.execPath, ['--test', ...flags, ...files], { cwd: repoRoot, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  const stopChild = () => child.kill('SIGTERM'); // an interrupted outer run must not leave this run (and its Chrome) behind
  process.once('exit', stopChild);
  let output = '';
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
  const code = await new Promise((resolve) => child.on('close', resolve));
  clearTimeout(timer);
  process.removeListener('exit', stopChild);
  const ms = Date.now() - started;
  const launches = existsSync(launchLog) ? (await readFile(launchLog, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
  const count = (label) => Number(new RegExp(`^ℹ ${label} (\\d+)$`, 'm').exec(output)?.[1] ?? NaN);
  return {
    code, ms, output, launches, flags,
    pass: count('pass'), fail: count('fail'), tests: count('tests'),
    stillRunning: launches.filter((l) => alive(l.pid)),
    profilesLeft: launches.filter((l) => l.profile && existsSync(l.profile)),
  };
}
