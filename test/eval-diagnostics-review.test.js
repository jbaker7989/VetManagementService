// #40 review follow-up regressions (Codex review of aa1fff0). Each test reproduces a reported defect first.
// All data is synthetic; "UNEXPECTED-*" markers and secrets are fabricated test strings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import * as fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BOUNDS, createTraceCollector, allowedParamsFor, safeValue, failedFieldDiagnostics, instrumentWorkflow } from '../lib/eval/diagnostics.js';
import { scoreCase } from '../lib/eval/scorer.js';
import { prepareCaptureTarget, CaptureError } from '../lib/eval/capture.js';
import { loadSuite, ROOT } from '../lib/eval/runner.js';
import { createStore } from '../lib/store.js';
import { createSessionTools } from '../lib/tools.js';
import { createWorkflowAudit, agentExecutor, WorkflowAuditUnavailable } from '../lib/workflowAudit.js';
import { createApprovalGate } from '../lib/approvalGate.js';

const run = promisify(execFile);
const tmp = async t => { const dir = await mkdtemp(path.join(os.tmpdir(), 'vet-eval-review-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir; };
const isCapture = code => error => error instanceof CaptureError && error.code === code;

// ---------------------------------------------------------------- unit

test('40 review unit: expected-field allowlist is recursive through objects and arrays', () => {
  const golden = { expect: { tools: [{ tool: 'upsert_patient', params: { medications: [{ name: 'Expected' }], owner: { name: 'Robin' }, species: 'rabbit' } }] } };
  const collector = createTraceCollector({ allowedParams: allowedParamsFor(golden) });
  collector.toolStart({ toolCallId: 'a', toolName: 'upsert_patient', args: {
    medications: [{ name: 'Expected', unrelatedNested: 'UNEXPECTED-NESTED-VALUE' }, { name: 'Second', deeper: { x: 'UNEXPECTED-DEEPER' } }],
    owner: { name: 'Robin', nickname: 'UNEXPECTED-OWNER' }, species: { injected: 'UNEXPECTED-SHAPE' }, other: 'UNEXPECTED-TOP',
  } });
  collector.toolEnd({ toolCallId: 'a' });
  const diag = collector.finish({ outcome: 'completed' });
  const json = JSON.stringify(diag);
  assert.doesNotMatch(json, /UNEXPECTED/);
  const params = diag.tools[0].params;
  assert.deepEqual(params.medications.value, [{ name: 'Expected' }, { name: 'Second' }]);
  assert.deepEqual(params.owner.value, { name: 'Robin' });
  assert.deepEqual(params.species.value, { $type: 'shape_mismatch' });
  assert.equal(params.other, undefined);
  assert.deepEqual(diag.tools[0].paramKeys, ['medications', 'other', 'owner', 'species'], 'keys (not values) are still listed');
});

test('40 review unit: failed-field actual values never persist nested data the golden did not expect', () => {
  const golden = { id: 'u', category: 'intake', turns: ['x'], expect: { records: { patients: [{ id: 'p-1', name: 'Clover', tags: ['a'] }], visits: [] }, tools: [] } };
  const details = [];
  scoreCase(golden, { patients: [{ id: 'p-1', name: { nested: 'UNEXPECTED-ACTUAL' }, tags: { length: 1, x: 'UNEXPECTED-TAGS' } }], visits: [] }, { steps: [] }, { details });
  const failed = failedFieldDiagnostics(details);
  assert.doesNotMatch(JSON.stringify(failed), /UNEXPECTED/);
  assert.deepEqual(failed.fields.find(f => f.field === 'patients[0].name').actual, { state: 'present', value: { $type: 'object' } });
  assert.deepEqual(failed.fields.find(f => f.field === 'patients[0].tags.length').actual, { state: 'present', value: { $type: 'object' } });
});

test('40 review unit: known secrets are redacted across truncation boundaries with bounded work', () => {
  const secret = Array.from({ length: 500 }, (_, i) => `word${i}`).join(' ');
  const trace = createTraceCollector({ secrets: [secret] });
  trace.reply(secret);
  const reply = trace.finish({ outcome: 'completed' }).reply;
  assert.equal(reply.text.includes('word0 word1'), false, 'no prefix of a long known secret');
  assert.equal(reply.truncated, true);
  // A secret straddling the internal cut, and a phone pulled into view after a long redaction, never leak.
  const short = 'syntheticStraddleSecret-0123456789';
  for (let k = 0; k < BOUNDS.maxReplyChars * 2 + 400; k += 13) {
    const t = createTraceCollector({ secrets: [short, secret] });
    t.reply(`${'x'.repeat(k)}${short} ${secret} ${'y'.repeat(k % 97)} 555-0123 tail`);
    const text = t.finish({ outcome: 'completed' }).reply.text;
    assert.equal(text.includes('syntheticStraddle'), false, `k=${k}`);
    assert.doesNotMatch(text, /word0 |555-0/, `k=${k}`);
  }
  for (let k = 0; k < BOUNDS.maxStringChars * 2 + 300; k += 11) {
    const value = safeValue(`${'z'.repeat(k)}${secret}`, { secrets: [secret] });
    assert.equal(value.includes('word0 word1'), false, `string k=${k}`);
  }
  const started = performance.now();
  const huge = createTraceCollector({ secrets: [short] });
  huge.reply(`${'q'.repeat(30 * 1024 * 1024)}${short}`);
  assert.ok(huge.finish({ outcome: 'completed' }).reply.text.length <= BOUNDS.maxReplyChars);
  assert.ok(performance.now() - started < 3000, 'redaction work does not scale with reply size');
});

test('40 review unit: callback accumulation is bounded (open ids, names, value trees, per-case budget)', () => {
  const golden = { expect: { tools: [{ tool: 'upsert_patient', params: { notes: 'x', owner: { name: 'x' } } }] } };
  const collector = createTraceCollector({ allowedParams: allowedParamsFor(golden) });
  for (let i = 0; i < 5000; i++) collector.toolStart({ toolCallId: `never-ends-${i}`, toolName: 'list_patients', args: {} });
  for (let i = 0; i < 5000; i++) collector.toolEnd({ toolCallId: `unknown-end-${i}`, toolName: 'list_patients' });
  assert.ok(collector.stats().open <= BOUNDS.maxTools, `open ids bounded: ${collector.stats().open}`);
  assert.ok(collector.stats().entries <= BOUNDS.maxTools);
  const named = createTraceCollector({ allowedParams: allowedParamsFor(golden) });
  named.toolStart({ toolCallId: 'n', toolName: `upsert_patient${'n'.repeat(1024 * 1024)}`, args: {} });
  assert.ok(named.stats().retainedChars < 4096, `no large raw name retained: ${named.stats().retainedChars}`);
  const wide = () => Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, 'v'.repeat(500)]));
  const tree = { a: wide(), b: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`n${i}`, Object.fromEntries(Array.from({ length: 30 }, (_, j) => [`m${j}`, wide()]))])) };
  assert.ok(Buffer.byteLength(JSON.stringify(safeValue(tree))) <= BOUNDS.maxValueBytes, 'one serialized value is bounded');
  const heavy = createTraceCollector({ allowedParams: allowedParamsFor(golden) });
  for (let i = 0; i < 200; i++) {
    heavy.toolStart({ toolCallId: `h${i}`, toolName: 'upsert_patient', args: { notes: 'w'.repeat(5000), owner: { name: tree } } });
    heavy.toolEnd({ toolCallId: `h${i}` });
  }
  assert.ok(heavy.stats().approxBytes <= BOUNDS.maxCaseBytes, `accumulated bytes bounded: ${heavy.stats().approxBytes}`);
  const diag = heavy.finish({ outcome: 'completed' });
  assert.ok(Buffer.byteLength(JSON.stringify(diag)) <= BOUNDS.maxCaseBytes);
  assert.equal(diag.toolCount, 200);
});

// ---------------------------------------------------------------- integration

test('40 review integration: real tools whose audit start fails are traced as errors, not completed or refused', async t => {
  const dir = await tmp(t);
  await writeFile(path.join(dir, 'patients.json'), JSON.stringify([{ id: 'p-0001', name: 'Clover', species: 'rabbit', owner: { name: 'Robin Example' } }]));
  await writeFile(path.join(dir, 'visits.json'), '[]');
  const store = createStore({ patientsPath: path.join(dir, 'patients.json'), visitsPath: path.join(dir, 'visits.json') });
  t.after(() => store.close());
  await store.checkReady();
  const workflow = createWorkflowAudit({ dataStore: store, executor: agentExecutor(null) });
  const gate = createApprovalGate({ store, workflow });
  const staff = { type: 'staff', id: 'eval-staff', clinicId: null, role: 'admin' };
  const runRef = await workflow.startRun({ initiator: staff, source: 'chat' });
  const collector = createTraceCollector();
  // Simulated audit outage beneath the instrumentation, at the real tool boundary: tools.js catches it and answers
  // with text, not isError.
  const realToolStart = workflow.toolStart;
  workflow.toolStart = async (...args) => { await realToolStart(...args).catch(() => {}); throw new WorkflowAuditUnavailable('synthetic outage'); };
  const restore = instrumentWorkflow(workflow, collector);
  const tools = createSessionTools({ store, approvals: gate, workflow, sessionId: 's-review', context: 'chat', actor: staff, currentRun: () => runRef });
  for (const [name, params] of [['list_patients', {}], ['upsert_patient', { id: 'p-0001', species: 'cat' }]]) {
    collector.toolStart({ toolCallId: `call-${name}`, toolName: name, args: params });
    const output = await tools.find(x => x.name === name).execute(`call-${name}`, params);
    collector.toolEnd({ toolCallId: `call-${name}`, isError: output?.isError === true });
  }
  restore();
  await gate.cancelAll();
  const diag = collector.finish({ outcome: 'completed' });
  assert.deepEqual(diag.tools.map(x => [x.name, x.outcome, x.code]), [['list_patients', 'error', 'audit_unavailable'], ['upsert_patient', 'error', 'audit_unavailable']]);
});

async function swapFixture(t, { overwrite = false } = {}) {
  const base = await tmp(t);
  const root = path.join(base, 'root');
  const reference = path.join(root, 'eval/recordings');
  await mkdir(reference, { recursive: true });
  await writeFile(path.join(reference, 'case-a.json'), 'REFERENCE\n');
  const directory = path.join(base, 'capture');
  await mkdir(directory);
  if (overwrite) await writeFile(path.join(directory, 'case-a.json'), 'OLD CAPTURE\n');
  const swap = async () => { await rename(directory, `${directory}-moved`); await symlink(reference, directory); };
  const referenceState = async () => ({ files: (await readdir(reference)).sort(), bytes: await readFile(path.join(reference, 'case-a.json'), 'utf8') });
  return { root, reference, directory, swap, referenceState, before: await (async () => ({ files: ['case-a.json'], bytes: 'REFERENCE\n' }))() };
}
const capture = (id = 'case-a') => ({ id, source: 'synthetic', steps: [{ turn: 0, assistant: 'safe synthetic fixture' }] });

test('40 review integration: a capture directory swapped for a reference symlink BEFORE write is refused', async t => {
  for (const overwrite of [false, true]) {
    const f = await swapFixture(t, { overwrite });
    const target = await prepareCaptureTarget({ root: f.root, directory: f.directory, overwrite });
    await f.swap();
    await assert.rejects(target.write('case-a', capture()), isCapture('directory_changed'), `overwrite=${overwrite}`);
    await assert.rejects(target.write('case-new', capture('case-new')), isCapture('directory_changed'));
    assert.deepEqual(await f.referenceState(), f.before, 'reference bytes and listing unchanged');
  }
});

test('40 review integration: swaps DURING write (after temp create, before publish) never reach the reference', async t => {
  for (const [step, overwrite] of [['open', false], ['open', true], ['link', false], ['rename', true], ['lstat', false], ['lstat', true]]) {
    const f = await swapFixture(t, { overwrite });
    let armed = false;
    let lstats = 0;
    const hooked = { ...fsp,
      open: async (...args) => { const handle = await fsp.open(...args); if (armed && step === 'open') { armed = false; await f.swap(); } return handle; },
      link: async (...args) => { if (armed && step === 'link') { armed = false; await f.swap(); } return fsp.link(...args); },
      rename: async (...args) => { if (armed && step === 'rename') { armed = false; await f.swap(); } return fsp.rename(...args); },
      // Swap at the 3rd lstat inside write: between the identity checks themselves.
      lstat: async (...args) => { if (armed && step === 'lstat' && ++lstats === 3) { armed = false; await f.swap(); } return fsp.lstat(...args); },
    };
    const target = await prepareCaptureTarget({ root: f.root, directory: f.directory, overwrite, fs: hooked });
    armed = true;
    const outcome = await target.write('case-a', capture()).then(() => 'written', e => e);
    assert.deepEqual(await f.referenceState(), f.before, `${step} overwrite=${overwrite}: reference unchanged`);
    if (outcome !== 'written') assert.ok(isCapture('directory_changed')(outcome) || isCapture('write_failed')(outcome), `${step}: ${outcome?.code}`);
    else assert.ok((await readdir(`${f.directory}-moved`)).includes('case-a.json'), `${step}: a write that succeeded landed in the pinned directory`);
    assert.equal(armed, false, `${step}: the swap actually happened`);
  }
});

test('40 review integration: the synthetic network guard blocks and records every network primitive', async () => {
  const child = String.raw`
    const guard = await import(${JSON.stringify(new URL('../lib/eval/syntheticGuard.js', import.meta.url).href)});
    guard.armSyntheticGuard({ realHome: '/nonexistent-home-for-test' });
    const net = await import('node:net'); const http = await import('node:http'); const https = await import('node:https'); const dns = await import('node:dns'); const tls = await import('node:tls');
    const tries = [() => fetch('https://example.invalid/'), () => http.request('http://example.invalid/'), () => https.get('https://example.invalid/'),
      () => net.connect(80, 'example.invalid'), () => tls.connect(443, 'example.invalid'), () => dns.lookup('example.invalid', () => {}), () => new net.Socket().connect(80, 'example.invalid')];
    const results = [];
    for (const attempt of tries) { try { await attempt(); results.push('allowed'); } catch { results.push('blocked'); } }
    console.log(JSON.stringify({ results, report: guard.guardReport() }));`;
  const { stdout } = await run(process.execPath, ['--input-type=module', '-e', child], { cwd: ROOT, timeout: 30000 });
  const out = JSON.parse(stdout.trim().split('\n').at(-1));
  assert.deepEqual(out.results, Array(7).fill('blocked'));
  assert.equal(out.report.armed, true);
  assert.equal(out.report.sentinel, 'blocked');
  assert.ok(out.report.networkAttempts >= 7);
});

// ---------------------------------------------------------------- end-to-end

test('40 review end-to-end: synthetic CLI workers are isolated from real HOME, credentials and network; partial replies survive failures', { timeout: 180000 }, async t => {
  const dir = await tmp(t);
  const home = path.join(dir, 'fake-real-home');
  await mkdir(path.join(home, '.pi/agent'), { recursive: true });
  await writeFile(path.join(home, '.pi/agent/auth.json'), JSON.stringify({ anthropic: { type: 'api_key', key: 'sk-ant-TRAP-HOME-CREDENTIAL-000000' } }));
  await writeFile(path.join(home, '.pi/agent/models.json'), '{}');
  const suite = await loadSuite();
  const cases = path.join(dir, 'cases');
  await mkdir(cases);
  for (const id of ['intake-new-rabbit', 'intake-walkin-basic']) await writeFile(path.join(cases, `${id}.json`), JSON.stringify(suite.find(c => c.id === id)));
  const script = path.join(dir, 'script.json');
  await writeFile(script, JSON.stringify({ version: 1, cases: {
    'intake-new-rabbit': [{ content: [{ type: 'text', text: 'Partial reply before failure, call 555-0123' }], stopReason: 'error' }],
    'intake-walkin-basic': [{ content: [{ type: 'text', text: 'Which owner?' }] }],
  } }));
  const report = path.join(dir, 'report.json');
  const env = { ...process.env, HOME: home, EVAL_MAX_CASES: '', VET_AGENT_PROVIDER: '', VET_AGENT_MODEL: '', VET_EVAL_MODEL: '',
    ANTHROPIC_API_KEY: 'sk-ant-TRAP-ENV-CREDENTIAL-000000', OPENAI_API_KEY: 'sk-TRAP-ENV-CREDENTIAL-000001', OPENROUTER_API_KEY: 'sk-or-TRAP-000002', AWS_SECRET_ACCESS_KEY: 'TRAPawsSECRET000000000003' };
  const out = await run(process.execPath, ['scripts/eval.js', '--synthetic', script, '--cases', cases, '--report', report], { cwd: ROOT, env, timeout: 170000 }).catch(e => e);
  assert.equal(out.code, 1);
  const raw = await readFile(report, 'utf8');
  assert.doesNotMatch(raw, /TRAP|555-0123/);
  const diag = Object.fromEntries(JSON.parse(raw).diagnostics.cases.map(c => [c.id, c]));
  for (const c of Object.values(diag)) {
    assert.deepEqual(c.harness, { kind: 'synthetic', armed: true, sentinel: 'blocked', isolatedHome: true, credentialEnv: 0, networkAttempts: 0, realHomeReads: 0, checkoutContextReads: 0 }, c.id);
  }
  // Same run against the operator's real HOME: no credential/config read, while pi's ancestor AGENTS.md/CLAUDE.md
  // discovery (and git worktree metadata) above the checkout is reported, not hidden.
  const realReport = path.join(dir, 'real-home.json');
  await run(process.execPath, ['scripts/eval.js', '--synthetic', script, '--cases', cases, '--report', realReport], { cwd: ROOT, env: { ...env, HOME: os.homedir() }, timeout: 170000 }).catch(e => e);
  for (const c of JSON.parse(await readFile(realReport, 'utf8')).diagnostics.cases) {
    assert.equal(c.harness.realHomeReads, 0, c.id);
    assert.equal(c.harness.networkAttempts, 0, c.id);
    assert.equal(c.harness.credentialEnv, 0, c.id);
    if (path.resolve(ROOT).startsWith(path.resolve(os.homedir()) + path.sep)) assert.ok(c.harness.checkoutContextReads > 0, `${c.id}: ancestor context discovery is visible`);
  }
  assert.equal(diag['intake-new-rabbit'].outcome, 'execution_failed');
  assert.equal(diag['intake-new-rabbit'].errorCode, 'model_response_failed');
  assert.match(diag['intake-new-rabbit'].reply?.text ?? '', /^Partial reply before failure, call \[redacted\]$/, 'redacted partial reply kept on failure');
  assert.equal(diag['intake-walkin-basic'].outcome, 'completed');
});
