import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { evaluateAudit, runAudit } from '../lib/auditGate.js';

const now = () => new Date('2026-12-22T12:00:00Z');
const entry = { id: 'GHSA-aaaa-bbbb-cccc', package: 'example', reason: 'Pending upgrade', owner: 'repository owner', added: '2026-12-22', expires: '2027-02-20', issue: 'https://github.com/jbaker7989/VetManagementService/issues/67' };
const report = (severity = 'high') => ({ auditReportVersion: 2, vulnerabilities: { example: { name: 'example', severity, via: [{ source: 123, name: 'example', severity, url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc' }] } } });

test('70 unit: new high and critical advisories fail', () => {
  for (const severity of ['high', 'critical']) assert.equal(evaluateAudit(report(severity), [], { now }).ok, false);
});
test('70 unit: allowlisted passes and lists exception details', () => {
  const result = evaluateAudit(report(), [entry], { now });
  assert.equal(result.ok, true);
  for (const value of Object.values(entry)) assert.ok(result.summary.includes(value), value);
});
test('70 unit: moderate ignored', () => assert.equal(evaluateAudit(report('moderate'), [], { now }).ok, true));
test('70 unit: expired, future-added, overlong and malformed exceptions fail even with no advisories', () => {
  for (const change of [{ expires: '2026-12-22' }, { expires: '2027-02-21' }, { added: '2026-12-23' }, { owner: '' }, { added: '2026-02-30' }, { expires: 'invalid' }, { id: 'whatever' }, { issue: '' }]) {
    assert.equal(evaluateAudit({ auditReportVersion: 2, vulnerabilities: {} }, [{ ...entry, ...change }], { now }).ok, false, JSON.stringify(change));
  }
  assert.equal(evaluateAudit(report(), [entry, entry], { now }).ok, false);
});
test('70 unit: malformed npm output fails closed', () => {
  for (const data of [null, {}, { error: {} }, { auditReportVersion: 2, vulnerabilities: [] }, { auditReportVersion: 2, vulnerabilities: { x: {} } }, { auditReportVersion: 2, vulnerabilities: { x: { name: 'x', severity: 'high', via: ['missing'] } } }, report('unknown')]) {
    assert.equal(evaluateAudit(data, [], { now }).ok, false);
  }
});
test('70 unit: inherited advisories deduplicate concrete identity, without trusting package max severity', () => {
  const data = report();
  data.vulnerabilities.parent = { name: 'parent', severity: 'critical', via: ['example'] };
  assert.equal(evaluateAudit(data, [entry], { now }).ok, true);
  data.vulnerabilities.example.via.push({ source: 456, name: 'example', severity: 'high', url: 'https://github.com/advisories/GHSA-dddd-eeee-ffff' });
  assert.equal(evaluateAudit(data, [entry], { now }).ok, false);
});
test('70 integration: npm failures and invalid JSON fail closed without exposing raw output', async () => {
  for (const response of [{ status: 2, stdout: JSON.stringify(report()), stderr: 'private-data' }, { status: 0, stdout: 'private-data' }, { status: null, error: new Error('private-data') }]) {
    const result = await runAudit({ allowlist: [entry], now, execute: () => response });
    assert.equal(result.ok, false);
    assert.ok(!result.summary.includes('private-data'));
  }
});
test('70 end-to-end: CLI invokes production audit and writes summary, fails on new advisory', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'audit-gate-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const npm = path.join(dir, 'npm');
  await writeFile(npm, `#!/bin/sh\nprintf '%s\\n' "$*" > "$AUDIT_ARGS"\ncat "$AUDIT_FIXTURE"\nexit 1\n`, { mode: 0o755 });
  const fixture = path.join(dir, 'audit.json');
  const allowlist = path.join(dir, 'allowlist.json');
  const summary = path.join(dir, 'summary.md');
  await writeFile(fixture, JSON.stringify(report()));
  await writeFile(allowlist, '[]');
  const result = spawnSync(process.execPath, ['scripts/audit-gate.js', '--allowlist', allowlist], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, AUDIT_FIXTURE: fixture, AUDIT_ARGS: path.join(dir, 'args'), GITHUB_STEP_SUMMARY: summary } });
  assert.equal(result.status, 1, result.stderr);
  assert.match(await readFile(summary, 'utf8'), /GHSA-aaaa-bbbb-cccc/);
  assert.equal((await readFile(path.join(dir, 'args'), 'utf8')).trim(), 'audit --omit=dev --json --audit-level=high --registry=https://registry.npmjs.org');
});

test('70 end-to-end: CLI accepts a current exception and fails closed for unreadable allowlist', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'audit-gate-allow-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const npm = path.join(dir, 'npm');
  await writeFile(npm, `#!/bin/sh\ncat "$AUDIT_FIXTURE"\nexit 1\n`, { mode: 0o755 });
  const fixture = path.join(dir, 'audit.json');
  const allowlist = path.join(dir, 'allowlist.json');
  const clock = Date.now();
  await writeFile(fixture, JSON.stringify(report()));
  await writeFile(allowlist, JSON.stringify([{ ...entry, added: new Date(clock - 86400000).toISOString().slice(0, 10), expires: new Date(clock + 86400000).toISOString().slice(0, 10) }]));
  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, AUDIT_FIXTURE: fixture, GITHUB_STEP_SUMMARY: path.join(dir, 'summary') };
  const pass = spawnSync(process.execPath, ['scripts/audit-gate.js', '--allowlist', allowlist], { encoding: 'utf8', env });
  assert.equal(pass.status, 0, pass.stdout + pass.stderr);
  assert.match(await readFile(env.GITHUB_STEP_SUMMARY, 'utf8'), /PASS/);
  const fail = spawnSync(process.execPath, ['scripts/audit-gate.js', '--allowlist', path.join(dir, 'missing')], { encoding: 'utf8', env });
  assert.equal(fail.status, 1);
  assert.match(fail.stdout, /allowlist unreadable/);
});
