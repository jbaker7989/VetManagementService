// Round 25 validation V4: #298 documented the memory of source-started case workers, and #297 then moved replay runs
// to bundled workers. The guide must state both, measured on the integrated head
// (specs/round-25-validation/logs/memory.log): a bundled worker holds about 80 MB, but the per-run esbuild build is a
// separate process of up to about 0.6 GB while it runs (before any worker is forked) and the CLI grows to about 300 MB,
// so a bundled replay peaks near 0.75 GB at any depth up to 4, whatever the worker figure suggests. Round 25 V3 then moved
// the build beside the source workers (logs/memory-v3.log), and V4 gates it on the memory share.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from '../lib/eval/runner.js';
import { WORKER_RSS_MB } from '../lib/eval/workerPool.js';

test('round 25 V4 e2e: docs/devops/eval-suite.md states the memory of bundled replay workers and of the bundle build', async () => {
  const doc = await readFile(path.join(ROOT, 'docs/devops/eval-suite.md'), 'utf8');
  const section = doc.slice(doc.indexOf('Worker bundle (#297)'));
  assert.ok(section.length > 0 && doc.includes('Worker bundle (#297)'));
  assert.match(section, /bundled case worker holds about 80 MB/, 'the bundled per-worker figure');
  assert.match(section, /build[^.]*about 0\.6 GB/, 'the build process, which the per-worker figure leaves out');
  assert.match(section, /beside the source workers/, 'round 25 V3: the build runs while source workers are forked');
  assert.match(section, /bundled replay peaks at about 1\.5 GB/, 'one bundled replay at depth 4');
  assert.match(section, /case 29[^.]*about 2\.3 GB/, 'two concurrent bundled replays (case 29)');
  assert.match(section, new RegExp(`${WORKER_RSS_MB} MB`), 'the per-worker budget');
  assert.match(section, /starts only when[^.]*quarter/, 'V4: the build is gated on the memory share');
  assert.match(section, /`bundle` line/, 'the closed outcome in the timings');
  assert.match(section, /never waits/, 'V3: no fork waits for the build');
  assert.match(section, /`cancelled`/, 'PR #330: a run that ends before its build records cancelled');
  assert.match(section, /`VET_EVAL_BUNDLE=wait`/, 'PR #330: the test seam that waits for the bundle');
  assert.doesNotMatch(section, /set `VET_EVAL_BUNDLE=0` there/, 'the gate is automatic now');
  assert.doesNotMatch(doc, /resident memory at ready is 84 MB against 181 MB/, 'the at-ready figure alone is not the replay\'s memory');
});
