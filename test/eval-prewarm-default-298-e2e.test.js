// #298 end to end: the replay CLI picks its pre-warm depth from the host rule and reports it with VET_EVAL_TIMINGS=1, and
// docs/devops/eval-suite.md states the per-worker and peak memory and the rule. The host is stubbed with a preload
// (`node --import`) that replaces os.availableParallelism(), os.totalmem() and process.constrainedMemory() in the CLI
// process; replay makes no model calls and uses only the synthetic golden fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from '../lib/eval/runner.js';
import { parseTimings } from '../lib/eval/timings.js';
import { PREWARM_FLAG, WORKER_RSS_MB } from '../lib/eval/workerPool.js';

const GiB = 1024 ** 3;
const STUB = `import os from 'node:os';
const cpus = Number(process.env.VET_298_STUB_CPUS), memory = Number(process.env.VET_298_STUB_MEMORY);
os.availableParallelism = () => cpus; os.totalmem = () => memory; process.constrainedMemory = () => 0;
`;

async function replay(tmp, name, { cpus, memory, prewarm }) {
  const childTmp = path.join(tmp, name);
  await mkdir(childTmp);
  const { [PREWARM_FLAG]: _p, NODE_COMPILE_CACHE: _c, ...env } = process.env;
  return new Promise(resolve => {
    const child = spawn(process.execPath, ['--import', pathToFileURL(path.join(tmp, 'stub.mjs')).href, 'scripts/eval.js', '--replay', '--report', path.join(childTmp, 'report.json')], {
      cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...env, TMPDIR: childTmp, VET_EVAL_TIMINGS: '1', VET_EVAL_API_KEY: '', EVAL_MAX_CASES: '4',
        VET_298_STUB_CPUS: String(cpus), VET_298_STUB_MEMORY: String(memory), ...(prewarm === undefined ? {} : { [PREWARM_FLAG]: prewarm }) } });
    let stdout = '', stderr = '';
    child.stdout.on('data', d => { stdout += d; }); child.stderr.on('data', d => { stderr += d; });
    child.on('close', async code => {
      const entries = parseTimings(stderr);
      resolve({ code, stdout, stderr, entries, prewarm: entries.find(e => e.stage === 'cases-loaded')?.prewarm, leftover: await readdir(childTmp) });
    });
  });
}

test('298 end-to-end: the replay CLI uses the host rule when VET_EVAL_PREWARM is unset and reports the chosen depth', { timeout: 120000 }, async t => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'vet-298-e2e-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  await writeFile(path.join(tmp, 'stub.mjs'), STUB);
  const [runner, twoCpu, lowMemory, explicit, invalid] = await Promise.all([
    replay(tmp, 'runner', { cpus: 4, memory: 16e9 }), // GitHub ubuntu-latest: 4 vCPU, 16 GB
    replay(tmp, 'two-cpu', { cpus: 2, memory: 8 * GiB }),
    replay(tmp, 'low-memory', { cpus: 4, memory: 4 * GiB }),
    replay(tmp, 'explicit', { cpus: 2, memory: 4 * GiB, prewarm: '8' }),
    replay(tmp, 'invalid', { cpus: 4, memory: 16e9, prewarm: '9' }),
  ]);
  for (const [run, depth] of [[runner, 3], [twoCpu, 1], [lowMemory, 0], [explicit, 8]]) {
    assert.equal(run.code, 0, run.stdout);
    assert.match(run.stdout, /PASS: capture 100\.00%, safety 100\.00%; 4 cases/);
    assert.equal(run.prewarm, depth, `the cases-loaded timing line reports pre-warm depth ${depth}`);
    assert.equal(run.entries.filter(e => e.stage === 'case').length, 4);
    assert.deepEqual(run.leftover.filter(name => name !== 'report.json'), [], 'no case directory, spare or compile cache is left behind');
  }
  assert.notEqual(invalid.code, 0, 'an invalid VET_EVAL_PREWARM is still refused');
  assert.equal(invalid.entries.some(e => e.stage === 'case'), false, 'before any case runs');
});

test('298 end-to-end: docs/devops/eval-suite.md states the per-worker and peak memory and the default rule', async () => {
  const doc = await readFile(path.join(ROOT, 'docs/devops/eval-suite.md'), 'utf8');
  assert.match(doc, /about 185 MB/, 'the measured per-worker resident memory');
  assert.match(doc, /about 1\.0 GB/, 'the peak of one replay at the default depth of 4');
  assert.match(doc, /about 1\.6 GB/, 'the peak of one replay at depth 8');
  assert.match(doc, /about 1\.9 GB/, 'case 29: two concurrent replays at depth 4');
  assert.match(doc, /min\(4, max\(1, availableParallelism\(\) - 1\)\)/, 'the CPU rule');
  assert.match(doc, /a quarter of (the host's|its) memory/, 'the memory cap');
  assert.match(doc, new RegExp(`${WORKER_RSS_MB} MB`), 'the per-worker budget the rule uses');
  assert.match(doc, /4-vCPU, 16 GB[^.]*\b3\b/, 'the default for GitHub\'s ubuntu-latest runner');
  assert.match(doc, /VET_EVAL_TIMINGS=1[^.]*`prewarm`/, 'how to see the chosen depth');
  assert.doesNotMatch(doc, /\(default 4,/, 'the old constant default is gone');
});
