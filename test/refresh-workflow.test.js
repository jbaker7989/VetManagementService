import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, mkdir, cp, symlink, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

test('workflow: schedule, dispatch, execution and artifact contracts', async () => {
  const yaml = await readFile(new URL('../.github/workflows/fda-catalog-refresh.yml', import.meta.url), 'utf8');
  assert.match(yaml, /#.*06:00.*EST[^\n]*\n\s*- cron: '0 11 1-8 1 \*'/);
  assert.match(yaml, /#.*06:00.*EDT[^\n]*\n\s*- cron: '0 10 1-8 7 \*'/);
  for (const pattern of [/workflow_dispatch:/, /cycle:/, /dry-run:/, /type: boolean/, /concurrency: fda-catalog-refresh/, /timeout-minutes: 60/, /retention-days: 400/, /ref: main/, /node-version: 24/, /npm test/, /node scripts\/build-catalog.js/, /node scripts\/refresh-cycle.js status/, /is-last-retry/]) assert.match(yaml, pattern);
});

test('workflow: App-only authentication and gated publishing and failures', async () => {
  const yaml = await readFile(new URL('../.github/workflows/fda-catalog-refresh.yml', import.meta.url), 'utf8');
  for (const pattern of [/actions\/create-github-app-token@/, /vars.REFRESH_APP_ID/, /secrets.REFRESH_APP_PRIVATE_KEY/, /GH_TOKEN: \$\{\{ steps.app.outputs.token \}\}/, /failure\(\)/, /failure-issue/, /refresh-cycle.js publish/, /env.DRY_RUN != 'true'/]) assert.match(yaml, pattern);
  assert.doesNotMatch(yaml, /GITHUB_TOKEN/);
  assert.match(yaml, /permissions:\s*\n\s*contents: read/);
});

test('end-to-end: catalog test gate accepts a refreshed manifest with real provenance', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'refresh-gate-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'test'));
  await mkdir(path.join(root, 'agent-home/rx'), { recursive: true });
  await writeFile(path.join(root, 'package.json'), '{"type":"module"}');
  await cp('lib/rx', path.join(root, 'lib/rx'), { recursive: true });
  await cp('agent-home/rx/extra-label-drugs.json', path.join(root, 'agent-home/rx/extra-label-drugs.json'));
  await cp('agent-home/rx/name-detection-exclusions.json', path.join(root, 'agent-home/rx/name-detection-exclusions.json'));
  await cp('test/catalog-manifest.test.js', path.join(root, 'test/catalog-manifest.test.js'));
  await symlink(path.resolve('node_modules'), path.join(root, 'node_modules'), 'dir');
  const data = JSON.parse(await readFile('agent-home/rx/fda-approved-drugs.json', 'utf8'));
  data.asOf = '2027-06-30';
  await writeFile(path.join(root, 'agent-home/rx/fda-approved-drugs.json'), JSON.stringify(data));
  await writeFile(path.join(root, 'agent-home/rx/catalog-manifest.json'), JSON.stringify({
    schemaVersion: 1, catalogVersion: '2027-07', builtAt: '2027-07-01T10:00:00Z',
    sources: { ecfr: { asOf: '2027-06-30', fetchedAt: '2027-07-01T10:00:00Z', recordCount: data.drugs.length, url: 'https://example.test', inputs: [{ sha256: 'a'.repeat(64) }] } },
  }));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['--test', '--test-name-pattern=bundled', 'test/catalog-manifest.test.js'], { cwd: root, encoding: 'utf8', env });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
