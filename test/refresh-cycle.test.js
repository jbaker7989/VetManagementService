import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const helpers = () => import('../lib/rx/refreshCycle.js');
const cli = () => import('../scripts/refresh-cycle.js');
const date = (value) => new Date(`${value}T12:00:00Z`);

test('unit: cycles cover January and July retry windows and explicit cycles', async () => {
  const { cycleFor } = await helpers();
  for (const month of ['01', '07']) {
    for (const day of ['01', '08']) assert.equal(cycleFor(date(`2027-${month}-${day}`)), `2027-${month}`);
    assert.equal(cycleFor(date(`2027-${month}-09`)), null);
  }
  assert.equal(cycleFor(date('2027-02-01')), null);
  assert.equal(cycleFor(date('2027-02-01'), '2027-07'), '2027-07');
  assert.throws(() => cycleFor(date('2027-02-01'), '2027-13'), /YYYY-MM/);
  assert.throws(() => cycleFor(date('2027-02-01'), '2027-01\nmalicious'), /YYYY-MM/);
  assert.throws(() => cycleFor(date('2027-02-01'), '2027-01\n'), /YYYY-MM/);
  assert.equal(cycleFor(new Date('2027-01-09T03:00:00Z')), '2027-01');
});

test('unit: completion uses main version or exact open refresh branch', async () => {
  const { isCycleDone } = await helpers();
  assert.equal(isCycleDone({ cycle: '2027-01', mainCatalogVersion: '2027-01', openPrBranches: [] }), true);
  assert.equal(isCycleDone({ cycle: '2027-01', mainCatalogVersion: '2027-07', openPrBranches: [] }), true);
  assert.equal(isCycleDone({ cycle: '2027-07', mainCatalogVersion: '2027-01', openPrBranches: ['catalog/refresh-2027-07'] }), true);
  assert.equal(isCycleDone({ cycle: '2027-07', mainCatalogVersion: '2027-01', openPrBranches: ['catalog/refresh-2027-07-extra'] }), false);
});

test('unit: only the final scheduled retry is last', async () => {
  const { isLastRetry } = await helpers();
  for (const month of ['01', '07']) {
    assert.equal(isLastRetry(date(`2027-${month}-08`)), true);
    for (const day of ['01', '07', '09']) assert.equal(isLastRetry(date(`2027-${month}-${day}`)), false);
  }
  assert.equal(isLastRetry(date('2027-02-08')), false);
});

test('unit: failure issue opens once and subsequently comments with diagnostics', async () => {
  const { failureIssue } = await helpers();
  const input = { cycle: '2027-07', source: 'ecfr', error: 'HTTP 503', runUrl: 'https://example.test/run/1' };
  const first = failureIssue(input);
  assert.equal(first.action, 'open');
  assert.equal(first.title, 'FDA catalog refresh 2027-07 failed');
  for (const value of ['ecfr', 'HTTP 503', input.runUrl]) assert.ok(first.body.includes(value));
  assert.equal(failureIssue({ ...input, existing: { number: 123 } }).action, 'comment');
});

test('integration: status reads the manifest and open PRs, including dry-run override', async (t) => {
  const { refreshCycleCli } = await cli();
  const root = await mkdtemp(path.join(tmpdir(), 'refresh-status-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'agent-home/rx'), { recursive: true });
  await writeFile(path.join(root, 'agent-home/rx/catalog-manifest.json'), JSON.stringify({ catalogVersion: '2026-12' }));
  const calls = [];
  const gh = async (args) => { calls.push(args); return JSON.stringify([{ headRefName: 'catalog/refresh-2027-01' }]); };
  const result = await refreshCycleCli(['status', '--cycle', '2027-01'], { cwd: root, gh, now: () => date('2027-01-01') });
  assert.equal(result.done, true);
  assert.equal(result.shouldRun, false);
  assert.ok(calls[0].includes('--base'));
  assert.ok(calls[0].includes('main'));
  const dry = await refreshCycleCli(['status', '--cycle', '2027-01', '--dry-run', 'true'], { cwd: root, gh });
  assert.equal(dry.shouldRun, true);
});

test('integration: failure reporting finds exact existing title and comments without duplicates', async () => {
  const { refreshCycleCli } = await cli();
  const calls = [];
  const gh = async (args) => {
    calls.push(args);
    return args[1] === 'list' ? JSON.stringify([{ number: 23, title: 'FDA catalog refresh 2027-07 failed' }]) : '';
  };
  await refreshCycleCli(['failure-issue', '--cycle', '2027-07', '--source', 'ecfr', '--error', '503', '--run-url', 'https://example.test/1'], { gh });
  assert.deepEqual(calls[1].slice(0, 3), ['issue', 'comment', '23']);
  assert.equal(calls.some((args) => args.includes('create')), false);
});

test('end-to-end: CLI process emits status outputs through a real executable gh boundary', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'refresh-process-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'agent-home/rx'), { recursive: true });
  await writeFile(path.join(root, 'agent-home/rx/catalog-manifest.json'), '{"catalogVersion":"2026-12"}');
  await writeFile(path.join(root, 'gh'), '#!/bin/sh\nprintf \'[{"headRefName":"catalog/refresh-2027-07"}]\'\n', { mode: 0o755 });
  const output = path.join(root, 'output');
  const result = spawnSync(process.execPath, [path.resolve('scripts/refresh-cycle.js'), 'status', '--cycle', '2027-07'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${root}:${process.env.PATH}`, GITHUB_OUTPUT: output },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(await readFile(output, 'utf8'), /done=true/);
  assert.match(await readFile(output, 'utf8'), /should-run=false/);
});

test('integration: stamp cycle preserves source asOf when latest issue date is in previous month', async (t) => {
  const { refreshCycleCli } = await cli();
  const root = await mkdtemp(path.join(tmpdir(), 'refresh-stamp-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'agent-home/rx'), { recursive: true });
  const file = path.join(root, 'agent-home/rx/catalog-manifest.json');
  await writeFile(file, JSON.stringify({ catalogVersion: '2027-06', sources: { ecfr: { asOf: '2027-06-30' } } }));
  await refreshCycleCli(['stamp-cycle', '--cycle', '2027-07'], { cwd: root });
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(manifest.catalogVersion, '2027-07');
  assert.equal(manifest.sources.ecfr.asOf, '2027-06-30');
});

test('integration: publishing uses diff file, cycle branch and only catalog directory for staging', async (t) => {
  const { refreshCycleCli } = await cli();
  const root = await mkdtemp(path.join(tmpdir(), 'refresh-publish-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'agent-home/rx'), { recursive: true });
  await writeFile(path.join(root, 'agent-home/rx/catalog-manifest.json'), JSON.stringify({ catalogVersion: '2027-07', sources: { ecfr: { asOf: '2027-06-30' } } }));
  const calls = [];
  const git = async (args) => { calls.push(['git', ...args]); return ''; };
  for (const existing of [false, true]) {
    calls.length = 0;
    const gh = async (args) => { calls.push(['gh', ...args]); return args[1] === 'list' ? JSON.stringify(existing ? [{ number: 7 }] : []) : ''; };
    await refreshCycleCli(['publish', '--cycle', '2027-07'], { cwd: root, gh, git });
    assert.ok(calls.some((args) => args.includes('--allow-empty')));
    assert.deepEqual(calls.find((args) => args[1] === 'add'), ['git', 'add', '--', 'agent-home/rx']);
    const pr = calls.find((args) => args[1] === 'pr' && args[2] === (existing ? 'edit' : 'create'));
    assert.ok(pr.includes('agent-home/rx/catalog-diff.md'));
    assert.ok(pr.includes('FDA catalog refresh 2027-07 (ecfr 2027-06-30)'));
  }
  calls.length = 0;
  await refreshCycleCli(['publish', '--cycle', '2027-07', '--dry-run', 'true'], { cwd: root, git, gh: async (args) => { calls.push(args); } });
  assert.equal(calls.length, 0);
});

test('end-to-end: final failure CLI creates one issue then comments through executable gh', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'refresh-failure-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fake = `#!${process.execPath}\nconst fs = require('node:fs');\nconst args = process.argv.slice(2);\nfs.appendFileSync('calls', JSON.stringify(args) + '\\n');\nif(args[1] === 'list') console.log(fs.existsSync('created') ? '[{"number":42,"title":"FDA catalog refresh 2027-07 failed"}]' : '[]');\nif(args[1] === 'create') fs.writeFileSync('created', 'yes');\n`;
  await writeFile(path.join(root, 'gh'), fake, { mode: 0o755 });
  const args = [path.resolve('scripts/refresh-cycle.js'), 'failure-issue', '--cycle', '2027-07', '--source', 'ecfr', '--error', '503', '--run-url', 'https://example.test/run'];
  for (let i = 0; i < 2; i++) {
    const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: '', PATH: `${root}:${process.env.PATH}` } });
    assert.equal(result.status, 0, result.stderr);
  }
  const calls = (await readFile(path.join(root, 'calls'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(calls.filter((args) => args[1] === 'create').length, 1);
  assert.equal(calls.filter((args) => args[1] === 'comment').length, 1);
  assert.ok(calls.find((args) => args[1] === 'create').includes('P1'));
});

test('end-to-end: fixture dry run builds and diffs without publishing', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'refresh-dry-run-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const from = path.join(root, 'inputs');
  const out = path.join(root, 'agent-home/rx');
  await mkdir(from);
  for (const part of [520, 522, 524, 526, 529]) {
    const sections = Array.from({ length: 21 }, (_, i) => `<DIV8 N="${part}.${i}" TYPE="SECTION"><HEAD>§ ${part}.${i} Example.</HEAD><P>Conditions of use in dogs. Amount. 1 mg daily.</P></DIV8>`).join('');
    await writeFile(path.join(from, `part${part}.xml`), `<DIV5 N="${part}">${sections}</DIV5>`);
  }
  // No write command can succeed even if a regression accidentally tries to invoke gh/git.
  await writeFile(path.join(root, 'gh'), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
  await writeFile(path.join(root, 'git'), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
  const env = { ...process.env, GITHUB_OUTPUT: '', PATH: `${root}:${process.env.PATH}` };
  const build = spawnSync(process.execPath, [path.resolve('scripts/build-catalog.js'), '--from', from, '--as-of', '2027-06-30', '--out', out], { encoding: 'utf8', env });
  assert.equal(build.status, 0, build.stderr);
  for (const command of ['stamp-cycle', 'publish']) {
    const result = spawnSync(process.execPath, [path.resolve('scripts/refresh-cycle.js'), command, '--cycle', '2027-07', '--dry-run', 'true'], { cwd: root, encoding: 'utf8', env });
    assert.equal(result.status, 0, result.stderr);
  }
  const manifest = JSON.parse(await readFile(path.join(out, 'catalog-manifest.json'), 'utf8'));
  assert.equal(manifest.catalogVersion, '2027-07');
  assert.equal(manifest.sources.ecfr.asOf, '2027-06-30');
  assert.equal(JSON.parse(await readFile(path.join(out, 'catalog-diff.json'), 'utf8')).added.length, 105);
  assert.match(await readFile(path.join(out, 'catalog-diff.md'), 'utf8'), /520.0/);
});
