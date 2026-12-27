// #243 E2E: the `test:browser` runner (the flags `npm run test:browser` uses) over real browser test files that drive
// the real public/ app in Chrome, including the issue's #185 rx-outage file. All pass, one Chrome serves the run,
// and nothing is left running afterwards. The 20 full-suite runs are in specs/243-browser-launch-contention/.
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { runBrowserRunner } from '../helpers/browserRunner.js';

const FILES = ['rx-outage', 'rx-missing-patient', 'roster-independent', 'network', 'security-headers', 'dev-mode-banner']
  .map((name) => `test/browser/${name}.browser.test.js`);

test('243 e2e (AC2/AC3): the test:browser runner passes real browser files with one Chrome and leaves nothing running', { timeout: 300000 }, async (t) => {
  assert.ok(process.env.QA_CHROME, 'Set QA_CHROME to Chromium or Chrome');
  const run = await runBrowserRunner(t, FILES);
  const summary = `exit ${run.code}, ${run.pass}/${run.tests} pass, ${run.fail} fail in ${run.ms} ms, ${run.launches.length} Chrome launches, flags ${run.flags.join(' ')}, load ${os.loadavg().map((l) => l.toFixed(1)).join(' ')}`;
  t.diagnostic(summary);
  assert.equal(run.fail, 0, `${summary}\n${run.output.slice(-4000)}`);
  assert.ok(run.pass >= 20, `the real files ran: ${summary}`);
  assert.equal(run.pass, run.tests, summary);
  assert.equal(run.code, 0, summary);
  assert.equal(run.launches.length, 1, `one Chrome for the whole run: ${summary}`);
  assert.deepEqual(run.stillRunning, [], 'no Chrome is left running');
  assert.deepEqual(run.profilesLeft, [], 'the temporary profile is removed');
});
