// #292 AC3: the Windows limitation of the eval replay runner is documented beside runReplay and in the eval-suite doc,
// and the documented behaviour is pinned. On win32 runReplay cannot use a process group, so its deadline or abort kills
// only the CLI's PID, as a hard kill that skips the CLI's own SIGINT/SIGTERM clean-up (round 22 validation V1). All cases
// are the synthetic golden fixtures; no model call is made.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HELPER = path.join(ROOT, 'test/helpers/evalReplay.js');
const DOC = path.join(ROOT, 'docs/devops/eval-suite.md');
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
const until = async (check, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 50))) if (await check()) return true; return check(); };

// The run of `//` comment lines directly above `export async function runReplay`.
async function commentAboveRunReplay() {
  const lines = (await readFile(HELPER, 'utf8')).split('\n');
  const at = lines.findIndex(line => line.startsWith('export async function runReplay('));
  assert.ok(at > 0, 'runReplay is exported');
  const comment = [];
  for (let i = at - 1; i >= 0 && lines[i].startsWith('//'); i--) comment.unshift(lines[i]);
  return comment.join('\n');
}

async function platformNotes() {
  const doc = await readFile(DOC, 'utf8');
  const start = doc.search(/^### Platform notes\b/m);
  assert.ok(start >= 0, 'docs/devops/eval-suite.md has a "Platform notes" section');
  const rest = doc.slice(doc.indexOf('\n', start) + 1); // after the heading line
  const end = rest.search(/^#{2,3} /m);
  return end < 0 ? rest : rest.slice(0, end);
}

test('292 unit (AC3): runReplay uses a process group on POSIX and only the CLI\'s PID on win32, and says so above runReplay', async () => {
  const { replayProcessGroup } = await import(pathToFileURL(HELPER).href);
  assert.equal(typeof replayProcessGroup, 'function', 'the platform choice is a named, testable function');
  for (const platform of ['linux', 'darwin']) {
    const group = replayProcessGroup(platform);
    assert.equal(group.detached, true, `${platform}: the CLI gets its own process group`);
    assert.equal(group.killTarget(4242), -4242, `${platform}: the whole group is killed`);
    assert.equal(group.reapGroup, true, `${platform}: workers left after a clean exit are reaped`);
  }
  const windows = replayProcessGroup('win32');
  assert.equal(windows.detached, false, 'win32: no process group');
  assert.equal(windows.killTarget(4242), 4242, 'win32: only the CLI is killed');
  assert.equal(windows.reapGroup, false, 'win32: no group to reap');
  assert.deepEqual(Object.keys(replayProcessGroup()), Object.keys(windows), 'the default is the current platform');

  const comment = await commentAboveRunReplay();
  assert.match(comment, /Windows/, 'the comment above runReplay names Windows');
  assert.match(comment, /only the CLI/i, 'it says only the CLI is killed');
  assert.match(comment, /SIGINT\/SIGTERM clean-up/, 'it says the CLI\'s own clean-up does not run');
});

// A fake CLI that forks a long-lived grandchild (like a per-case eval worker) and then hangs.
const FAKE_CLI = `const { spawn } = require('node:child_process'); const fs = require('node:fs');
const worker = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
fs.writeFileSync(process.env.FAKE_PID_FILE, JSON.stringify({ cli: process.pid, worker: worker.pid }));
setInterval(() => {}, 1000);`;

// runReplay in its own Node process, with process.platform reported as `platform` before the helper loads.
const DRIVER = `const [helper, platform, root, cli] = process.argv.slice(1);
if (platform === 'win32') Object.defineProperty(process, 'platform', { value: 'win32' });
const path = await import('node:path'); const { mkdir, access } = await import('node:fs/promises');
const { runReplay } = await import(helper);
const tmpDir = path.join(root, 'tmp'); await mkdir(tmpDir);
const error = await runReplay({ label: 'win', args: ['-e', cli], deadlineMs: 1500, reportFile: path.join(root, 'r.json'), tmpDir,
  env: { ...process.env, FAKE_PID_FILE: path.join(root, 'pids.json') } }).then(() => null, e => e);
const tmpLeft = await access(tmpDir).then(() => true, () => false);
process.stdout.write(JSON.stringify({ platform: process.platform, kind: error?.kind, tmpLeft }));`;

async function replayOn(t, platform) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vet-292-int-'));
  let pids = null;
  t.after(async () => { if (pids) try { process.kill(pids.worker, 'SIGKILL'); } catch { /* gone */ } await rm(root, { recursive: true, force: true }); });
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', DRIVER, pathToFileURL(HELPER).href, platform, root, FAKE_CLI],
    { cwd: ROOT, timeout: 20000 });
  pids = JSON.parse(await readFile(path.join(root, 'pids.json'), 'utf8'));
  return { ...JSON.parse(stdout), pids };
}

test('292 integration (AC3): on win32 runReplay kills the CLI and removes its tmpDir, but a forked worker survives, as documented', async t => {
  const posix = await replayOn(t, 'posix');
  assert.equal(posix.kind, 'timeout');
  assert.ok(await until(() => !alive(posix.pids.worker), 5000), 'POSIX: the worker dies with the process group');

  const windows = await replayOn(t, 'win32');
  assert.equal(windows.platform, 'win32', 'the helper saw win32');
  assert.equal(windows.kind, 'timeout', 'the deadline still fires and is named');
  assert.equal(windows.tmpLeft, false, 'the replay\'s own tmpDir is removed');
  assert.ok(await until(() => !alive(windows.pids.cli), 5000), 'the CLI itself is killed');
  await new Promise(r => setTimeout(r, 300));
  assert.equal(alive(windows.pids.worker), true, 'win32: the forked worker outlives the CLI (the documented limitation)');

  const comment = await commentAboveRunReplay();
  assert.match(comment, /worker/i, 'the comment says workers can outlive the CLI');
  assert.match(comment, /TMPDIR/, 'it says TMPDIR does not move the workers\' directories on Windows');
  assert.match(comment, /%TEMP%/, 'it names where they go instead');
  assert.match(comment, /at most one empty `vetscribe-eval-\*` directory/, 'it bounds the case directories left, as the doc does');
  assert.match(comment, /spare the CLI\s*(?:\/\/\s*)?was forking/, 'it names the spare being forked');
});

// A stand-in CLI: forks one real eval worker (a pre-warmed spare, in its own vetscribe-eval-* directory, with the
// launcher's worker environment) under the sendAfterParentDeath seam, and SIGKILLs itself once the spare is about to
// send `ready`, after its connected check. Prints the spare's PID first.
const SPARE_CLI = `const [worker, seam, dir, marker] = process.argv.slice(1);
const { fork } = await import('node:child_process'); const { existsSync } = await import('node:fs');
const child = fork(worker, [], { execArgv: ['--import', seam], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  env: { ...process.env, VET_MODE: 'development', VET_DATA_DIR: dir, VET_CLINIC_ID: '', OFFICE_CHARGE_RATE: '0.1', BACKUP_INTERVAL_MS: '0',
    VET_CLINIC_LOCATION: 'Eval Clinic, 1 Example Way, Testville', VET_TEST_SEND_MARKER: marker } });
process.stdout.write(child.pid + '\\n');
setInterval(() => { if (existsSync(marker)) process.kill(process.pid, 'SIGKILL'); }, 5);`;

test('292 integration (AC3): a pre-warmed spare whose CLI is killed just as it reports ready still removes its own directory', { timeout: 60000 }, async t => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'vet-292-spare-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const dir = await mkdtemp(path.join(tmp, 'vetscribe-eval-'));
  const { NODE_TEST_CONTEXT, NODE_COMPILE_CACHE, ...outer } = process.env;
  const cli = spawn(process.execPath, ['--input-type=module', '-e', SPARE_CLI, path.join(ROOT, 'lib/eval/worker.js'),
    pathToFileURL(path.join(ROOT, 'test/helpers/sendAfterParentDeath.mjs')).href, dir, path.join(tmp, 'sending')],
  { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'], env: { ...outer, TMPDIR: tmp, VET_EVAL_API_KEY: '' } });
  let out = '';
  cli.stdout.on('data', chunk => { out += chunk; });
  const closed = await new Promise(resolve => cli.on('close', (code, signal) => resolve({ code, signal })));
  assert.equal(closed.signal, 'SIGKILL', 'the stand-in CLI was killed without any clean-up');
  const spare = Number(out.trim());
  t.after(() => { try { process.kill(spare, 'SIGKILL'); } catch { /* gone */ } });
  assert.ok(Number.isSafeInteger(spare) && spare > 0, 'the spare was forked');
  assert.ok(await until(() => !alive(spare)), 'the spare exits by itself once the CLI is gone');
  assert.deepEqual(await readdir(tmp).then(names => names.filter(n => n.startsWith('vetscribe-eval-'))), [],
    'the spare removed its own directory, although its ready message could not be sent');
});

test('292 end-to-end (AC3): a CLI-only hard kill of the real eval replay leaves the documented leftovers, and the eval-suite doc says what to do', async t => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'vet-292-e2e-'));
  const out = await mkdtemp(path.join(os.tmpdir(), 'vet-292-e2e-report-'));
  const { NODE_TEST_CONTEXT, NODE_COMPILE_CACHE, ...outer } = process.env;
  // Detached only so that this test can find and reap the workers; the kill below targets the CLI's PID alone, which is
  // what runReplay does on Windows (and TerminateProcess is as uncatchable as SIGKILL).
  const child = spawn(process.execPath, ['scripts/eval.js', '--replay', '--report', path.join(out, 'report.json')], { cwd: ROOT, detached: true,
    stdio: ['ignore', 'ignore', 'pipe'], env: { ...outer, TMPDIR: tmp, VET_EVAL_API_KEY: '', VET_EVAL_TIMINGS: '1', VET_EVAL_PREWARM: '4' } });
  t.after(async () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } await Promise.all([rm(tmp, { recursive: true, force: true }), rm(out, { recursive: true, force: true })]); });
  const closed = new Promise(resolve => child.on('close', (code, signal) => resolve({ code, signal })));
  let stderr = '';
  await new Promise((resolve, reject) => {
    child.stderr.on('data', chunk => { stderr += chunk; if (/"stage":"case"/.test(stderr)) resolve(); });
    closed.then(() => reject(new Error('the eval run ended before its first case')));
  });
  process.kill(child.pid, 'SIGKILL');
  assert.equal((await closed).signal, 'SIGKILL', 'the CLI is killed without running its clean-up');
  const groupAlive = () => { try { process.kill(-child.pid, 0); return true; } catch { return false; } };
  assert.ok(await until(() => !groupAlive()), 'every worker exits by itself once the CLI is gone');
  const left = await readdir(tmp);
  assert.equal(left.filter(n => n.startsWith('vetscribe-eval-cache-')).length, 1, `the run's compile cache is left behind: ${left.join(', ')}`);
  // The documented set: every worker removes its own directory (a spare when the CLI is gone, even if it dies as the
  // spare reports ready; a case worker once its case ends), so at most one case directory is left: the empty one of a
  // spare the CLI was forking when it was killed (it creates the directory, then forks, one worker at a time).
  const caseDirs = left.filter(n => /^vetscribe-eval-(?!cache-)/.test(n));
  assert.ok(caseDirs.length <= 1, `at most one case directory is left: ${left.join(', ')}`);
  for (const name of caseDirs) assert.deepEqual(await readdir(path.join(tmp, name)), [], `only an empty, never-forked spare directory can be left: ${name}`);
  assert.deepEqual(left.filter(n => !n.startsWith('vetscribe-eval-')), [], 'nothing else is left');

  const notes = await platformNotes();
  assert.match(notes, /Windows/);
  assert.match(notes, /`runReplay`/, 'the notes point at runReplay');
  assert.match(notes, /Ctrl-C/, 'they say a console Ctrl-C still cleans up');
  assert.match(notes, /SIGTERM/, 'they say SIGTERM from another process does not');
  assert.match(notes, /%TEMP%/, 'they say where the leftovers are');
  assert.match(notes, /`vetscribe-eval-cache-\*`/, 'they name the compile cache');
  assert.match(notes, /`vetscribe-eval-\*`/, 'they name the case directories');
  assert.match(notes, /at most one empty `vetscribe-eval-\*` directory/, 'they bound the case directories left');
  assert.match(notes, /spare the CLI was forking/, 'they name the spare being forked');
  assert.match(notes, /reports ready/, 'they say a loading spare cleans up even as it reports ready');
  assert.match(notes, /once its case ends/, 'they say the running case\'s worker removes its directory once the case ends');
  assert.match(notes, /remove/i, 'they say what the operator should remove');
});
