import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const clean = async () => JSON.parse(await readFile(new URL('./fixtures/catalog-diff-clean.json', import.meta.url)));
async function temporary(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'catalog-gates-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
const evaluate = async (diff, options) => (await import('../lib/rx/catalogGates.js')).evaluateGates(diff, options);

test('unit: clean fixture passes all four gates; longstanding unmatched rows do not gate', async () => {
  const diff = await clean();
  diff.crossCheck.unmatchedCfr.push('520.1');
  const result = await evaluate(diff);
  assert.equal(result.pass, true);
  assert.equal(result.gates.length, 4);
  assert.ok(result.gates.every((g) => !g.tripped && g.reason));
});
for (const id of ['large-removal', 'count-floor', 'source-disagreement', 'unparseable-rows']) {
  test(`unit: ${id} trips independently`, async () => {
    const diff = await clean();
    if (id === 'large-removal') Object.assign(diff.totals, { removed: 20, withdrawn: 11 });
    if (id === 'count-floor') diff.totals.new = 499;
    if (id === 'source-disagreement') diff.sourceDisagreements.push({ kind: 'status-conflict', detail: 'Withdrawn in Green Book' });
    if (id === 'unparseable-rows') diff.importers.greenBook.unparseable = 1;
    assert.deepEqual((await evaluate(diff)).gates.filter((g) => g.tripped).map((g) => g.id), [id]);
  });
}
test('unit: removal and count boundaries and configurable floor', async () => {
  const diff = await clean();
  Object.assign(diff.totals, { old: 10000, new: 500, removed: 400, withdrawn: 100 });
  assert.equal((await evaluate(diff)).pass, true);
  diff.totals.withdrawn++;
  assert.equal((await evaluate(diff)).gates[0].tripped, true);
  diff.totals.withdrawn--;
  diff.totals.new = 499;
  assert.equal((await evaluate(diff)).pass, false);
  assert.equal((await evaluate(diff, { minDrugs: 499 })).pass, true);
  assert.equal((await evaluate(diff, { maxRemovalPercent: 4 })).pass, false);
});
for (const [field, id] of [['sourceDisagreements', 'source-disagreement'], ['importers', 'unparseable-rows']]) {
  test(`unit: missing ${field} fails closed`, async () => {
    const diff = await clean();
    delete diff[field];
    const result = await evaluate(diff);
    assert.equal(result.pass, false);
    assert.equal(result.gates.find((g) => g.id === id).reason, 'missing from diff');
  });
}
test('unit: malformed safety inputs fail closed and thresholds are inclusive', async () => {
  for (const mutation of [
    (d) => { d.totals.old = 0; }, (d) => { d.totals.removed = -1; },
    (d) => { d.totals.new = '600'; }, (d) => { d.sourceDisagreements = {}; },
    (d) => { delete d.importers.ecfr; }, (d) => { d.importers.ecfr.unparseable = '0'; },
    (d) => { delete d.importers.greenBook.unparseableThreshold; },
  ]) {
    const diff = await clean(); mutation(diff);
    assert.equal((await evaluate(diff)).pass, false);
  }
  const diff = await clean();
  diff.importers.ecfr.unparseable = diff.importers.ecfr.unparseableThreshold = 3;
  assert.equal((await evaluate(diff)).pass, true);
  diff.importers.ecfr.unparseable++;
  assert.equal((await evaluate(diff)).pass, false);
});
test('unit: disabled or failed Green Book cross-check blocks source-disagreement', async () => {
  for (const status of ['disabled', 'failed', 'unknown']) {
    const diff = JSON.parse(await readFile(new URL('./fixtures/catalog-diff-disabled.json', import.meta.url)));
    diff.importers.greenBook.status = status;
    const result = await evaluate(diff);
    assert.equal(result.pass, false);
    const gate = result.gates.find((g) => g.id === 'source-disagreement');
    assert.equal(gate.tripped, true);
    assert.equal(gate.reason, 'Green Book cross-check disabled: FDA machine-readable source not verified');
  }
  const diff = await clean();
  diff.importers.greenBook.status = 'ok';
  assert.equal((await evaluate(diff)).pass, true);
});
test('integration: CLI persists gates with diff content and emits Markdown and output', async (t) => {
  const { catalogGatesCli } = await import('../scripts/catalog-gates.js');
  const root = await temporary(t), file = path.join(root, 'diff.json'), output = path.join(root, 'output');
  const diff = await clean(); delete diff.importers;
  await writeFile(file, JSON.stringify(diff));
  const report = await catalogGatesCli(['--diff', file], { output });
  assert.match(report, /unparseable-rows/);
  assert.match(report, /missing from diff/);
  assert.match(await readFile(output, 'utf8'), /pass=false\n/);
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(saved.totals, diff.totals);
  assert.equal(saved.gates.length, 4);
});
test('end-to-end: gates executable produces passing report and GITHUB_OUTPUT', async (t) => {
  const root = await temporary(t), file = path.join(root, 'diff.json'), output = path.join(root, 'output');
  await writeFile(file, JSON.stringify(await clean()));
  const result = spawnSync(process.execPath, [path.resolve('scripts/catalog-gates.js'), '--diff', file], {
    encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: output },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Catalog safety gates/);
  assert.match(await readFile(output, 'utf8'), /pass=true\n/);
});

const protection = { required_pull_request_reviews: { required_approving_review_count: 0 },
  required_status_checks: { contexts: ['test', 'eval', 'docker'] } };
function fakeGh({ setup = true, legacy = true, rules = [], enabled = false } = {}) {
  const calls = [];
  const gh = async (args) => {
    calls.push(args);
    if (args[0] === 'api') {
      if (args[1].endsWith('/protection')) { if (!legacy) throw Error('404'); return JSON.stringify(protection); }
      if (args[1].endsWith('/rules/branches/main')) return JSON.stringify(rules);
      return JSON.stringify({ allow_auto_merge: setup });
    }
    if (args[1] === 'view') return JSON.stringify({ autoMergeRequest: enabled ? {} : null });
    return '';
  };
  return { gh, calls };
}
test('integration: clean policy enables auto-merge only with required protection', async () => {
  const { applyCatalogAutoMerge } = await import('../lib/rx/refreshCycle.js');
  for (const legacy of [true, false]) {
    const fake = fakeGh({ legacy, rules: [{ type: 'pull_request' }, { type: 'required_status_checks', parameters: { required_status_checks: ['test', 'eval', 'docker'].map((context) => ({ context })) } }] });
    const result = await applyCatalogAutoMerge({ diff: await clean(), pr: 7, repo: 'owner/repo', ...fake });
    assert.equal(result.autoMerge, true);
    assert.deepEqual(fake.calls.find((a) => a[0] === 'pr' && a[1] === 'merge'), ['pr', 'merge', '7', '--auto', '--merge']);
  }
});
test('integration: every tripped gate labels/comments and never enables auto-merge', async () => {
  const { applyCatalogAutoMerge } = await import('../lib/rx/refreshCycle.js');
  for (const mutation of [(d) => { d.totals.removed = 31; }, (d) => { d.totals.new = 499; },
    (d) => { d.sourceDisagreements.push({ kind: 'new-cfr-only' }); }, (d) => { delete d.importers; }]) {
    const diff = await clean(); mutation(diff);
    const fake = fakeGh({ enabled: true });
    const result = await applyCatalogAutoMerge({ diff, pr: 7, repo: 'owner/repo', ...fake });
    assert.equal(result.autoMerge, false);
    assert.ok(fake.calls.some((a) => a.includes('--add-label') && a.includes('catalog-needs-review')));
    assert.ok(fake.calls.some((a) => a[1] === 'comment' && a.at(-1).includes('Catalog safety gates')));
    assert.ok(fake.calls.some((a) => a.includes('--disable-auto')));
    assert.ok(!fake.calls.some((a) => a.includes('--auto')));
  }
});
test('integration: missing setup, missing checks and API failures fail closed; dry-run never writes', async () => {
  const { applyCatalogAutoMerge } = await import('../lib/rx/refreshCycle.js');
  for (const options of [{ setup: false }, { legacy: false }, { legacy: false, rules: [{ type: 'pull_request' }] }]) {
    const fake = fakeGh(options);
    assert.equal((await applyCatalogAutoMerge({ diff: await clean(), pr: 7, repo: 'owner/repo', ...fake })).autoMerge, false);
    assert.ok(fake.calls.some((a) => a[1] === 'comment' && a.at(-1).includes('repository not set up for auto-merge (#101)')));
    assert.ok(!fake.calls.some((a) => a.includes('--auto')));
  }
  const fake = fakeGh();
  await applyCatalogAutoMerge({ diff: await clean(), pr: 7, repo: 'owner/repo', dryRun: true, ...fake });
  assert.equal(fake.calls.length, 0);
});
test('integration: publish appends gates and diff artifact link to PR body', async (t) => {
  const { refreshCycleCli } = await import('../scripts/refresh-cycle.js');
  const root = await temporary(t);
  await mkdir(path.join(root, 'agent-home/rx'), { recursive: true });
  await writeFile(path.join(root, 'agent-home/rx/catalog-manifest.json'), JSON.stringify({ sources: { ecfr: { asOf: '2027-07-01' } } }));
  await writeFile(path.join(root, 'agent-home/rx/catalog-diff.json'), JSON.stringify(await clean()));
  await writeFile(path.join(root, 'agent-home/rx/catalog-diff.md'), '# Catalog diff\n');
  const calls = [];
  await refreshCycleCli(['publish', '--cycle', '2027-07', '--run-url', 'https://example.test/run/1'], {
    cwd: root, git: async () => '', gh: async (args) => { calls.push(args); return args[1] === 'list' ? '[{"number":7}]' : ''; },
  });
  const body = await readFile(path.join(root, 'agent-home/rx/catalog-diff.md'), 'utf8');
  assert.match(body, /Catalog safety gates/);
  assert.match(body, /https:\/\/example.test\/run\/1/);
  assert.ok(calls.some((a) => a.includes('--body-file')));
});
test('integration: each missing required CI check prevents auto-merge, even with clean persisted gates', async () => {
  const { applyCatalogAutoMerge } = await import('../lib/rx/refreshCycle.js');
  for (const missing of ['test', 'eval', 'docker']) {
    const fake = fakeGh({ legacy: false, rules: [{ type: 'pull_request' }, { type: 'required_status_checks', parameters: {
      required_status_checks: ['test', 'eval', 'docker'].filter((c) => c !== missing).map((context) => ({ context })),
    } }] });
    assert.equal((await applyCatalogAutoMerge({ diff: await clean(), pr: 7, repo: 'owner/repo', ...fake })).autoMerge, false);
    assert.ok(!fake.calls.some((a) => a.includes('--auto')));
  }
  const fake = fakeGh();
  const gh = async (args) => { if (args[0] === 'api') throw Error('network unavailable'); return fake.gh(args); };
  assert.equal((await applyCatalogAutoMerge({ diff: await clean(), pr: 7, repo: 'owner/repo', gh })).autoMerge, false);
  assert.ok(fake.calls.some((a) => a.includes('--add-label')));
});
test('end-to-end: auto-merge CLI queues protected PR, blocks missing K1, and skips dry-run', async (t) => {
  const root = await temporary(t);
  await mkdir(path.join(root, 'agent-home/rx'), { recursive: true });
  const diffFile = path.join(root, 'agent-home/rx/catalog-diff.json');
  const callsFile = path.join(root, 'calls');
  const fake = `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync('calls', JSON.stringify(args) + '\\n');
if (args[0] === 'api') console.log(JSON.stringify(args[1].endsWith('/protection') ? ${JSON.stringify(protection)} : { allow_auto_merge: true }));
if (args[1] === 'view') console.log('{"autoMergeRequest":null}');
if (args[1] === 'merge' && !args.includes('--auto')) process.exit(99);
`;
  await writeFile(path.join(root, 'gh'), fake, { mode: 0o755 });
  const args = [path.resolve('scripts/refresh-cycle.js'), 'auto-merge', '--pr', '7', '--repo', 'owner/repo', '--run-url', 'https://example.test/artifact/1'];
  const env = { ...process.env, PATH: `${root}:${process.env.PATH}`, GITHUB_OUTPUT: path.join(root, 'output') };
  await writeFile(diffFile, JSON.stringify(await clean()));
  const run = (extra = []) => spawnSync(process.execPath, [...args, ...extra], { cwd: root, env, encoding: 'utf8' });
  let result = run();
  assert.equal(result.status, 0, result.stderr);
  let calls = (await readFile(callsFile, 'utf8')).trim().split('\n').map(JSON.parse);
  const merge = calls.find((a) => a[1] === 'merge');
  assert.ok(merge.includes('--auto') && merge.includes('--merge') && !merge.includes('--admin'));
  assert.ok(merge.includes('--body') && merge.at(-1).includes('https://example.test/artifact/1'));
  assert.match(await readFile(path.join(root, 'output'), 'utf8'), /autoMerge=true/);
  await writeFile(diffFile, JSON.stringify({ ...(await clean()), importers: undefined, gates: [{ tripped: false }] }));
  await writeFile(callsFile, '');
  result = run();
  assert.equal(result.status, 0, result.stderr);
  calls = (await readFile(callsFile, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(calls.some((a) => a.includes('--add-label')));
  assert.ok(!calls.some((a) => a[1] === 'merge'));
  await writeFile(callsFile, '');
  result = run(['--dry-run', 'true']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await readFile(callsFile, 'utf8'), '');
});
