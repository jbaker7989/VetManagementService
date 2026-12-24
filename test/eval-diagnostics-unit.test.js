// #40 unit: bounded, versioned, redacted eval diagnostics (collector, safe serializer, scorer details, capture ids).
// Every value here is synthetic. Contact-like strings are fabricated test patterns, not clinic data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOUNDS, DIAGNOSTICS_VERSION, createTraceCollector, safeValue, observed, failedFieldDiagnostics,
  boundCaseDiagnostics, summaryLine, allowedParamsFor, SAFE_CODES,
} from '../lib/eval/diagnostics.js';
import { redactText, isSensitiveKey, envSecrets, REDACTED } from '../lib/eval/redact.js';
import { scoreCase } from '../lib/eval/scorer.js';
import { validateCaptureId, CaptureError } from '../lib/eval/capture.js';

const PHONE = '555-0123';
const EMAIL = 'robin.example@example.test';
const SECRET = 'sk-synthetic-NOT-A-REAL-KEY-1234567890';
const clock = (...ticks) => { let i = 0; return () => ticks[Math.min(i++, ticks.length - 1)]; };
const text = value => JSON.stringify(value);

test('40 unit: collector records versioned trace with actual outcome, safe code and monotonic injected duration', () => {
  const collector = createTraceCollector({ now: clock(10, 15, 20, 21, 30, 34, 40, 47, 50, 52), allowedParams: allowedParamsFor({ expect: { tools: [{ tool: 'upsert_patient', params: { name: 'Clover' } }] } }) });
  collector.toolStart({ toolCallId: 'a', toolName: 'list_patients', args: {} });
  collector.toolEnd({ toolCallId: 'a', toolName: 'list_patients', isError: false });
  collector.toolStart({ toolCallId: 'b', toolName: 'upsert_patient', args: { name: 'Clover', owner: { name: 'Robin', phone: PHONE } } });
  collector.toolDecision('b', { outcome: 'success', terminal: 'approved' });
  collector.toolEnd({ toolCallId: 'b', isError: false });
  collector.toolStart({ toolCallId: 'c', toolName: 'upsert_visit', args: { costs: 'bad' } });
  collector.toolDecision('c', { outcome: 'denied', reason: 'rejected' });
  collector.toolEnd({ toolCallId: 'c', isError: false });
  collector.toolStart({ toolCallId: 'd', toolName: 'find_patient', args: { id: 1 } });
  collector.toolEnd({ toolCallId: 'd', isError: true, result: { content: [{ type: 'text', text: `Error at /secret/path ${EMAIL}` }] } });
  collector.toolStart({ toolCallId: 'e', toolName: 'upsert_visit', args: { patientId: 'p-1' } });
  collector.toolEnd({ toolCallId: 'e', isError: false }); // Write that never reached a proposal: not approved.
  const diag = collector.finish({ outcome: 'completed' });
  assert.equal(diag.version, DIAGNOSTICS_VERSION);
  assert.deepEqual(diag.tools.map(t => [t.name, t.outcome, t.code ?? null]), [
    ['list_patients', 'completed', null], ['upsert_patient', 'approved', null], ['upsert_visit', 'refused', 'denied'],
    ['find_patient', 'error', 'tool_error'], ['upsert_visit', 'refused', 'not_proposed'],
  ]);
  assert.deepEqual(diag.tools.map(t => t.durationMs), [5, 1, 4, 7, 2]);
  assert.deepEqual(diag.tools[1].paramKeys, ['name', 'owner']);
  assert.deepEqual(diag.tools[1].params, { name: { state: 'present', value: 'Clover' } }, 'only expected keys keep values');
  assert.equal(diag.tools[2].params, undefined);
  assert.ok(Object.values(SAFE_CODES).includes('tool_error'));
  assert.doesNotMatch(text(diag), /secret\/path|example\.test|555-0123/);
});

test('40 unit: missing end, missing start, duplicate ids, cancellation and non-finite clocks stay safe', () => {
  const collector = createTraceCollector({ now: clock(NaN, 5, 9, Infinity, 3, 1, 8, 9, 10, 11) });
  collector.toolStart({ toolCallId: 'x', toolName: 'list_visits', args: null }); // NaN start
  collector.toolEnd({ toolCallId: 'x' });
  collector.toolStart({ toolCallId: 'y', toolName: 'list_visits', args: [] }); // 9 -> Infinity
  collector.toolEnd({ toolCallId: 'y' });
  collector.toolStart({ toolCallId: 'z', toolName: 'find_patient', args: {} }); // 3 -> 1 (clock went backwards)
  collector.toolEnd({ toolCallId: 'z' });
  collector.toolEnd({ toolCallId: 'never-started', toolName: 'list_patients', isError: false });
  collector.toolStart({ toolCallId: 'dup', toolName: 'find_patient', args: {} });
  collector.toolStart({ toolCallId: 'dup', toolName: 'find_patient', args: {} });
  collector.toolStart({ toolCallId: undefined, toolName: { evil: true }, args: 'not-an-object' });
  collector.cancel('aborted');
  const diag = collector.finish({ outcome: 'execution_failed', errorCode: 'model_response_failed' });
  assert.deepEqual(diag.tools.map(t => t.durationMs), [null, null, null, null, null, null, null]);
  assert.equal(diag.tools[0].flags.includes('duration_invalid'), true);
  assert.equal(diag.tools[3].flags.includes('start_missing'), true);
  assert.deepEqual(diag.tools.slice(4).map(t => [t.outcome, t.code]), [['incomplete', 'incomplete'], ['incomplete', 'aborted'], ['incomplete', 'aborted']]);
  assert.equal(diag.tools[6].name, '[invalid]');
  assert.deepEqual(diag.tools[6].paramKeys, []);
  assert.ok(diag.tools[6].flags.includes('args_not_object'));
  assert.equal(diag.errorCode, 'model_response_failed');
  assert.throws(() => JSON.stringify(diag) && createTraceCollector().finish({ outcome: 'bogus' }), /outcome/);
  // Unknown error codes are replaced by a fixed generic code, never a message.
  assert.equal(createTraceCollector().finish({ outcome: 'execution_failed', errorCode: `boom ${EMAIL}` }).errorCode, 'execution_failed');
});

test('40 unit: bounds apply while accumulating tools, keys, names and reply', () => {
  const collector = createTraceCollector({ now: clock(0) });
  const wide = Object.fromEntries(Array.from({ length: BOUNDS.maxParamKeys + 10 }, (_, i) => [`k${i}${'x'.repeat(BOUNDS.maxKeyChars)}`, i]));
  for (let i = 0; i < BOUNDS.maxTools * 5; i++) {
    collector.toolStart({ toolCallId: `t${i}`, toolName: 'n'.repeat(BOUNDS.maxNameChars * 3), args: wide });
    collector.toolEnd({ toolCallId: `t${i}` });
  }
  collector.reply('a'.repeat(BOUNDS.maxReplyChars * 4));
  collector.reply(`final ${'b'.repeat(BOUNDS.maxReplyChars * 4)}`);
  const diag = collector.finish({ outcome: 'completed' });
  assert.equal(diag.tools.length, BOUNDS.maxTools);
  assert.equal(diag.toolCount, BOUNDS.maxTools * 5);
  assert.equal(diag.toolsDropped, BOUNDS.maxTools * 4);
  assert.ok(diag.tools.every(t => t.name.length <= BOUNDS.maxNameChars && t.flags.includes('name_truncated')));
  assert.equal(diag.tools[0].paramKeys.length, BOUNDS.maxParamKeys);
  assert.equal(diag.tools[0].keysDropped, 10);
  assert.ok(diag.tools[0].paramKeys.every(k => k.length <= BOUNDS.maxKeyChars));
  assert.ok(diag.reply.text.startsWith('final '), 'the final reply wins');
  assert.ok(diag.reply.text.length <= BOUNDS.maxReplyChars);
  assert.equal(diag.reply.truncated, true);
  assert.equal(diag.reply.length, BOUNDS.maxReplyChars * 4 + 6);
  assert.ok(Buffer.byteLength(JSON.stringify(boundCaseDiagnostics(diag))) <= BOUNDS.maxCaseBytes);
  // Total-size bound: oversize payloads shed detail deterministically and say so.
  const huge = { ...diag, failedFields: Array.from({ length: 500 }, (_, i) => ({ field: `f${i}`, expected: { state: 'present', value: 'v'.repeat(150) }, actual: { state: 'absent' } })) };
  const bounded = boundCaseDiagnostics(huge);
  assert.ok(Buffer.byteLength(JSON.stringify(bounded)) <= BOUNDS.maxCaseBytes);
  assert.equal(bounded.truncated.total, true);
  assert.deepEqual(boundCaseDiagnostics(huge), bounded, 'deterministic');
});

test('40 unit: safe serializer handles cycles, depth, width, non-JSON types and throwing getters', () => {
  const cyclic = { name: 'Clover' }; cyclic.self = cyclic;
  const hostile = { get boom() { throw new Error(`getter ${EMAIL}`); } };
  const value = safeValue({ cyclic, hostile, n: NaN, i: -Infinity, b: 10n, f() {}, s: Symbol('x'), u: undefined, d: new Date(0),
    deep: { a: { b: { c: { d: { e: { f: 1 } } } } } }, wide: Array.from({ length: BOUNDS.maxArray + 5 }, (_, i) => i), long: 'z'.repeat(1000) });
  const json = JSON.stringify(value);
  assert.ok(json, 'serializes');
  assert.deepEqual(value.cyclic.self, { $type: 'cycle' });
  assert.deepEqual(value.hostile.boom, { $type: 'unreadable' });
  assert.deepEqual(value.n, { $type: 'nonfinite', value: 'NaN' });
  assert.deepEqual(value.i, { $type: 'nonfinite', value: '-Infinity' });
  assert.deepEqual(value.u, { $type: 'undefined' });
  assert.deepEqual(value.f, { $type: 'unsupported' });
  assert.match(JSON.stringify(value.deep), /"\$type":"depth"/);
  assert.equal(value.wide.length, BOUNDS.maxArray + 1);
  assert.deepEqual(value.wide.at(-1), { $type: 'more', count: 5 });
  assert.ok(value.long.length <= BOUNDS.maxStringChars + 20);
  assert.doesNotMatch(json, /example\.test/);
  // A Proxy whose traps throw cannot crash report generation.
  const trap = new Proxy({}, { ownKeys() { throw new Error('trap'); } });
  assert.deepEqual(safeValue(trap), { $type: 'unreadable' });
});

test('40 unit: redaction removes contacts, secrets, nested sensitive keys and env secrets before persistence', () => {
  const secrets = envSecrets({ VET_EVAL_API_KEY: 'syntheticEnvSecretValue42', OPENROUTER_API_KEY: '', HOME: '/Users/x', SHORT_TOKEN: 'abc' });
  assert.deepEqual(secrets, ['syntheticEnvSecretValue42']);
  const raw = `Call ${PHONE} or (555) 010-9999 or +1 555 010 9999, mail ${EMAIL}, key ${SECRET}, Bearer abc.def.ghi, token=hunter2hunter2, env syntheticEnvSecretValue42, lives at 12 Example Street. Dose 2.5 mg q12h for 10 days; visit v-0001.`;
  const redacted = redactText(raw, { secrets });
  for (const leaked of [PHONE, '010-9999', '010 9999', EMAIL, SECRET, 'abc.def.ghi', 'hunter2hunter2', 'syntheticEnvSecretValue42', '12 Example Street']) assert.ok(!redacted.includes(leaked), leaked);
  assert.match(redacted, /Dose 2\.5 mg q12h for 10 days; visit v-0001\./, 'clinical non-contact text is kept');
  assert.ok(redacted.includes(REDACTED));
  for (const key of ['phone', 'email', 'Email', 'address', 'apiKey', 'api_key', 'authorization', 'password', 'ownerPhone', 'contact']) assert.equal(isSensitiveKey(key), true, key);
  for (const key of ['name', 'species', 'dosage', 'patientId']) assert.equal(isSensitiveKey(key), false, key);
  const nested = safeValue({ owner: { name: 'Robin', phone: PHONE, email: EMAIL, address: '12 Example Street' }, notes: [{ text: `ring ${PHONE}` }], meta: { apiKey: 'x' } }, { secrets });
  assert.deepEqual(nested.owner, { address: REDACTED, email: REDACTED, name: 'Robin', phone: REDACTED });
  assert.equal(nested.notes[0].text.includes(PHONE), false);
  assert.equal(nested.meta.apiKey, REDACTED);
  assert.equal(redactText(null), null);
});

test('40 unit: scorer details and failed-field diagnostics distinguish absent, null, false, zero and empty', () => {
  const golden = { id: 'unit', category: 'intake', turns: ['x'], expect: { records: { patients: [{ id: 'p-1', name: 'Clover', weightKg: 0, isActive: false, notes: '', deathDate: null, owner: { phone: PHONE } }], visits: [] }, tools: [] } };
  const state = { patients: [{ id: 'p-1', name: 'Clover', weightKg: '', isActive: 0, notes: null, owner: { phone: '555-0199' } }], visits: [] };
  const details = [];
  const score = scoreCase(golden, state, { steps: [] }, { details });
  assert.ok(details.length === score.fields.length && details.every((d, i) => d.field === score.fields[i].field));
  const failed = failedFieldDiagnostics(details);
  const by = Object.fromEntries(failed.fields.map(f => [f.field, f]));
  assert.deepEqual(by['patients[0].weightKg'], { field: 'patients[0].weightKg', expected: { state: 'present', value: 0 }, actual: { state: 'present', value: '' } });
  assert.deepEqual(by['patients[0].isActive'].actual, { state: 'present', value: 0 });
  assert.deepEqual(by['patients[0].isActive'].expected, { state: 'present', value: false });
  assert.deepEqual(by['patients[0].notes'].actual, { state: 'present', value: null });
  assert.deepEqual(by['patients[0].deathDate'].actual, { state: 'absent' });
  assert.deepEqual(by['patients[0].owner.phone'], { field: 'patients[0].owner.phone', expected: { state: 'present', value: REDACTED }, actual: { state: 'present', value: REDACTED } });
  assert.equal(by['patients[0].name'], undefined, 'passing fields are not repeated');
  // Missing record entirely: every leaf is absent, structural length is reported.
  const missing = []; scoreCase(golden, { patients: [], visits: [] }, { steps: [] }, { details: missing });
  const m = failedFieldDiagnostics(missing);
  assert.deepEqual(m.fields.find(f => f.field === 'patients.length'), { field: 'patients.length', expected: { state: 'present', value: 1 }, actual: { state: 'present', value: 0 } });
  assert.deepEqual(m.fields.find(f => f.field === 'patients[0].name').actual, { state: 'absent' });
  assert.deepEqual(observed(false), { state: 'absent' });
  // Field count is bounded and dropped count recorded.
  const many = Array.from({ length: BOUNDS.maxFailedFields + 7 }, (_, i) => ({ field: `f${i}`, passed: false, expected: i, actualPresent: false }));
  const bounded = failedFieldDiagnostics(many);
  assert.equal(bounded.fields.length, BOUNDS.maxFailedFields);
  assert.equal(bounded.dropped, 7);
  // Existing scoring output is unchanged by requesting details.
  assert.deepEqual(scoreCase(golden, state, { steps: [] }), score);
});

test('40 unit: console summary is bounded and redacted', () => {
  const collector = createTraceCollector({ now: clock(0) });
  collector.toolStart({ toolCallId: 'a', toolName: 'find_patient', args: {} }); collector.toolEnd({ toolCallId: 'a' });
  collector.reply(`Please confirm ${PHONE} / ${EMAIL}\n${'long '.repeat(200)}`);
  const line = summaryLine(collector.finish({ outcome: 'completed' }));
  assert.doesNotMatch(line, /555-0123|example\.test|\n/);
  assert.ok(line.length <= 400);
  assert.match(line, /find_patient:completed/);
});

test('40 unit: capture identifiers reject traversal, absolute, separators and oversize values', () => {
  for (const bad of ['../x', '/etc/passwd', 'a/b', 'a\\b', '.hidden', '', 'UPPER', 'a'.repeat(200), 'x\u0000y', null, 7]) {
    assert.throws(() => validateCaptureId(bad), error => error instanceof CaptureError && error.code === 'invalid_id', String(bad));
  }
  assert.equal(validateCaptureId('intake-new-rabbit'), 'intake-new-rabbit');
});
