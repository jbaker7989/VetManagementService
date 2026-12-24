// #40: versioned, bounded, redacted per-case eval diagnostics.
// The collector accepts arbitrary (possibly malformed or hostile) callback data, keeps only bounded, already-redacted
// copies while accumulating, and never retains raw tool arguments or error messages. Diagnostics are additive: they
// live in report.diagnostics (own version) so existing report readers, scoring and baselines are unchanged.
import { performance } from 'node:perf_hooks';
import { REDACTED, redactText, redactWindow, isSensitiveKey, envSecrets, OWNER_VISIBLE } from './redact.js';

export const DIAGNOSTICS_VERSION = 1;
export const BOUNDS = Object.freeze({
  maxTools: 40, // tool entries kept per case; the rest are counted in toolsDropped
  maxReplyChars: 600, // final assistant reply, after redaction
  maxParamKeys: 20, // parameter keys per tool entry (and object keys per serialized value)
  maxKeyChars: 40,
  maxNameChars: 64,
  maxFieldChars: 120,
  maxStringChars: 160, // any string value inside expected/actual/params
  maxDepth: 4,
  maxArray: 12,
  maxFailedFields: 40,
  maxValueBytes: 4096, // serialized size of any one expected/actual/param value
  maxCaseBytes: 32768, // serialized size of one case's diagnostics (also the accumulation budget)
  maxSummaryChars: 400,
  maxTurnTextChars: 262144, // assistant text the live worker accumulates per turn for scoring
});

export const SAFE_CODES = Object.freeze({
  toolError: 'tool_error', exception: 'exception', notProposed: 'not_proposed', denied: 'denied', proposalCap: 'proposal_cap',
  recordWithheld: 'record_withheld', decisionFailed: 'decision_failed', readFailed: 'read_failed', unknownTool: 'unknown_tool',
  incomplete: 'incomplete', aborted: 'aborted', timeout: 'timeout', toolBudget: 'tool_budget',
  executionFailed: 'execution_failed', workerFailed: 'worker_failed', unknownRecordingTool: 'unknown_recording_tool',
  invalidRecordingParams: 'invalid_recording_params', modelResponseFailed: 'model_response_failed',
  pinnedModelChanged: 'pinned_model_changed', unknownModel: 'unknown_model', syntheticScriptInvalid: 'synthetic_script_invalid',
  auditUnavailable: 'audit_unavailable', syntheticIsolation: 'synthetic_isolation',
});
const CODES = new Set(Object.values(SAFE_CODES));
const safeCode = (code, fallback) => (CODES.has(code) ? code : fallback);
const OUTCOMES = new Set(['completed', 'execution_failed']);
const CANCEL_CODES = new Set([SAFE_CODES.aborted, SAFE_CODES.timeout, SAFE_CODES.toolBudget]);

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const truncate = (text, max) => {
  if (text.length <= max) return { text, truncated: false };
  let end = max;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--; // never split a surrogate pair
  return { text: text.slice(0, end), truncated: true };
};
const limits = bounds => ({ ...BOUNDS, ...(bounds ?? {}) });
// Bounded redact-then-truncate (see redactWindow): known secrets and patterns are matched on the original text, so
// nothing that starts inside the kept window leaks even when it extends past the cut.
const cleanText = (text, max, secrets) => {
  const window = redactWindow(text, max, { secrets });
  const cut = truncate(window.text, max);
  return { text: cut.text, truncated: window.truncated || cut.truncated };
};

// JSON-safe, bounded, redacted copy of any value. Markers ({ $type }) replace data that JSON cannot carry faithfully.
// The output is also bounded in total: a running byte estimate stops descent early, and the final result is
// measured exactly against maxValueBytes (replaced by a { $type: "budget" } marker when it does not fit).
export function safeValue(value, options = {}) {
  const ctx = { secrets: options.secrets ?? envSecrets(), b: limits(options.bounds), bytes: 0 };
  const out = walk(value, 0, new WeakSet(), ctx, options.parentKey);
  try { return Buffer.byteLength(JSON.stringify(out)) <= ctx.b.maxValueBytes ? out : { $type: 'budget' }; }
  catch { return { $type: 'unreadable' }; }
}
function walk(value, depth, seen, ctx, parentKey) {
  if (ctx.bytes > ctx.b.maxValueBytes) return { $type: 'budget' };
  ctx.bytes += 8;
  try {
    switch (typeof value) {
      case 'string': { const { text, truncated } = cleanText(value, ctx.b.maxStringChars, ctx.secrets); ctx.bytes += text.length * 3; return truncated ? `${text}…` : text; }
      case 'number': return Number.isFinite(value) ? value : { $type: 'nonfinite', value: String(value) };
      case 'boolean': return value;
      case 'undefined': return { $type: 'undefined' };
      case 'bigint': return { $type: 'bigint' };
      case 'function': case 'symbol': return { $type: 'unsupported' };
      default: break;
    }
    if (value === null) return null;
    if (seen.has(value)) return { $type: 'cycle' };
    if (depth >= ctx.b.maxDepth) return { $type: 'depth' };
    if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : { $type: 'nonfinite', value: 'Invalid Date' };
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        const length = value.length;
        const out = [];
        for (let i = 0; i < Math.min(length, ctx.b.maxArray); i++) out.push(read(value, i, depth, seen, ctx, parentKey));
        if (length > ctx.b.maxArray) out.push({ $type: 'more', count: length - ctx.b.maxArray });
        return out;
      }
      const keys = Object.keys(value).sort();
      const out = {};
      for (const key of keys.slice(0, ctx.b.maxParamKeys)) {
        const name = cleanText(key, ctx.b.maxKeyChars, ctx.secrets).text;
        ctx.bytes += name.length * 3;
        // Owner fields outside the SEC-002 redactPatient view (OWNER_VISIBLE) and sensitive keys are masked, keys kept.
        const hidden = isSensitiveKey(key) || (parentKey === 'owner' && !OWNER_VISIBLE.includes(key));
        out[name] = hidden ? REDACTED : read(value, key, depth, seen, ctx, key);
      }
      if (keys.length > ctx.b.maxParamKeys) out.$moreKeys = keys.length - ctx.b.maxParamKeys;
      return out;
    } finally { seen.delete(value); }
  } catch { return { $type: 'unreadable' }; }
}
function read(container, key, depth, seen, ctx, parentKey) {
  try { return walk(container[key], depth + 1, seen, ctx, parentKey); }
  catch { return { $type: 'unreadable' }; }
}

// Distinguishes a missing value from null, false, 0 and ''.
export const observed = (present, value, options) => (present ? { state: 'present', value: safeValue(value, options) } : { state: 'absent' });

// A failed-field path is masked when any segment is a contact/credential key, or an owner field SEC-002 hides.
function sensitivePath(field) {
  const parts = String(field).replace(/\[\d*\]/g, '').split('.');
  return parts.some((part, i) => isSensitiveKey(part) || (parts[i - 1] === 'owner' && !OWNER_VISIBLE.includes(part)));
}
export function failedFieldDiagnostics(details = [], options = {}) {
  const b = limits(options.bounds);
  const secrets = options.secrets ?? envSecrets();
  const failed = (Array.isArray(details) ? details : []).filter(d => d && d.passed === false);
  const fields = failed.slice(0, b.maxFailedFields).map(d => {
    const masked = sensitivePath(d.field);
    // Scored fields are leaves of the golden: an object/array where a scalar was expected is reported by shape
    // only, so unexpected nested data never reaches the report.
    const actual = d.actual !== null && typeof d.actual === 'object' && (d.expected === null || typeof d.expected !== 'object')
      ? { $type: Array.isArray(d.actual) ? 'array' : 'object' } : d.actual;
    const value = (present, v, shape) => (present ? { state: 'present', value: masked ? REDACTED : shape ?? safeValue(v, { secrets, bounds: b }) } : { state: 'absent' });
    return { field: cleanText(String(d.field), b.maxFieldChars, secrets).text, expected: value(true, d.expected), actual: value(Boolean(d.actualPresent), d.actual, actual !== d.actual ? actual : undefined) };
  });
  return { fields, dropped: failed.length - fields.length };
}

// Recursive expected-field allowlist. For each tool, the union of the shapes of its expected params becomes a mask:
// { leaf, keys: Map<key, mask> | null, item: mask | null }. Only values on mask paths are kept: object keys the golden
// lists, array items projected through the merged item mask, scalars where the golden has a scalar. Anything else is
// dropped (unlisted keys) or replaced by { $type: "shape_mismatch" } before safe serialization ever sees it.
const MASK_DEPTH = 8;
function addMask(mask, expected, depth) {
  const out = mask ?? { leaf: false, keys: null, item: null };
  if (depth > MASK_DEPTH) return out;
  if (Array.isArray(expected)) {
    out.item ??= { leaf: false, keys: null, item: null };
    for (const element of expected) addMask(out.item, element, depth + 1);
  } else if (plain(expected)) {
    out.keys ??= new Map();
    for (const [key, value] of Object.entries(expected)) out.keys.set(key, addMask(out.keys.get(key), value, depth + 1));
  } else out.leaf = true;
  return out;
}
export function allowedParamsFor(golden) {
  const allowed = new Map();
  for (const expected of golden?.expect?.tools ?? []) {
    if (typeof expected?.tool !== 'string' || !plain(expected.params)) continue;
    allowed.set(expected.tool, addMask(allowed.get(expected.tool), expected.params, 0));
  }
  return allowed;
}
const MISMATCH = Object.freeze({ $type: 'shape_mismatch' });
function project(value, mask, b, depth = 0) {
  if (!mask || depth > MASK_DEPTH) return MISMATCH;
  if (value === null || typeof value !== 'object') return mask.leaf ? value : MISMATCH;
  if (Array.isArray(value)) {
    if (!mask.item) return MISMATCH;
    const length = value.length;
    const out = [];
    for (let i = 0; i < Math.min(length, b.maxArray); i++) { let v; try { v = value[i]; } catch { v = undefined; } out.push(project(v, mask.item, b, depth + 1)); }
    if (length > b.maxArray) out.push({ $type: 'more', count: length - b.maxArray });
    return out;
  }
  if (!mask.keys) return MISMATCH;
  const out = {};
  for (const [key, sub] of mask.keys) {
    let present = false;
    let v;
    try { present = Object.hasOwn(value, key); v = present ? value[key] : undefined; } catch { present = false; }
    if (present) out[key] = project(v, sub, b, depth + 1);
  }
  return out;
}

const isWrite = name => typeof name === 'string' && name.startsWith('upsert_');
const entrySize = entry => Buffer.byteLength(JSON.stringify(publicEntry(entry)));
const publicEntry = ({ index, name, paramKeys, keysDropped, params, outcome, code, durationMs, flags }) => ({
  index, name, paramKeys, ...(keysDropped ? { keysDropped } : {}), ...(params ? { params } : {}), outcome, ...(code ? { code } : {}), durationMs, flags,
});

// Accumulation is bounded independently of serialization: at most maxTools open/kept entries (dropped calls keep no
// id or data), no raw tool name or argument is retained, every kept value is already projected, redacted and
// size-bounded, and the kept entries + reply + failed fields stay within maxCaseBytes minus an envelope reserve.
export function createTraceCollector({ id, now = () => performance.now(), bounds, allowedParams = new Map(), secrets = envSecrets() } = {}) {
  const b = limits(bounds);
  const budget = Math.max(0, b.maxCaseBytes - 1024);
  const entries = [];
  const open = new Map(); // toolCallId -> kept entry still awaiting its end (never more than maxTools)
  let toolCount = 0;
  let dropped = 0;
  let droppedAny = false; // once anything was dropped, an unmatched end cannot be attributed and is only counted
  let used = 0;
  let reply = null;
  let replyBytes = 0;
  let cancelled = null;
  let failed = { fields: [], dropped: 0 };
  let failedBytes = 0;
  let finished = null;
  const tick = () => { try { const t = now(); return typeof t === 'number' ? t : NaN; } catch { return NaN; } };
  const callId = value => (typeof value === 'string' && value && value.length <= 256 ? value : null);
  const total = () => used + replyBytes + failedBytes;

  function makeEntry(toolName, args, start, flags = []) {
    const entry = { index: toolCount - 1, name: '[invalid]', paramKeys: [], outcome: null, durationMs: null, flags, start, write: false };
    let mask = null;
    if (typeof toolName === 'string' && toolName) {
      const name = cleanText(toolName, b.maxNameChars, secrets);
      entry.name = name.text;
      entry.write = isWrite(toolName);
      mask = toolName.length <= 128 ? allowedParams.get(toolName) ?? null : null;
      if (name.truncated) flags.push('name_truncated');
    } else flags.push('name_invalid');
    let keys = [];
    if (plain(args)) { try { keys = Object.keys(args); } catch { flags.push('args_unreadable'); } }
    else if (args !== undefined) flags.push('args_not_object');
    const listed = keys.slice(0, b.maxParamKeys * 4).map(k => cleanText(k, b.maxKeyChars, secrets).text).sort();
    entry.paramKeys = listed.slice(0, b.maxParamKeys);
    if (keys.length > b.maxParamKeys) entry.keysDropped = keys.length - b.maxParamKeys;
    const kept = mask?.keys ? [...mask.keys.keys()].filter(k => { try { return Object.hasOwn(args, k); } catch { return false; } }).sort().slice(0, b.maxParamKeys) : [];
    if (kept.length) {
      entry.params = {};
      for (const key of kept) {
        let value;
        try { value = args[key]; } catch { value = undefined; }
        entry.params[cleanText(key, b.maxKeyChars, secrets).text] = isSensitiveKey(key) ? { state: 'present', value: REDACTED }
          : { state: 'present', value: safeValue(project(value, mask.keys.get(key), b), { secrets, bounds: b, parentKey: key }) };
      }
    }
    return entry;
  }
  // Admit an entry within the per-case budget: drop its params first, then the entry itself.
  function admit(entry) {
    let size = entrySize(entry);
    if (used + size > budget && entry.params) { delete entry.params; entry.flags.push('params_dropped'); size = entrySize(entry); }
    if (used + size + 64 > budget) { dropped++; droppedAny = true; return false; } // 64: room for outcome/code/duration
    used += size + 64;
    entries.push(entry);
    return true;
  }
  function settle(entry, { isError, error } = {}) {
    if (error) { entry.outcome = 'error'; entry.code = SAFE_CODES.exception; }
    else if (isError === true) { entry.outcome = 'error'; entry.code = SAFE_CODES.toolError; }
    else if (entry.failure) { entry.outcome = 'error'; entry.code = entry.failure; }
    else if (entry.decision) {
      const d = entry.decision;
      if (d.terminal === 'approved') entry.outcome = 'approved';
      else if (d.outcome === 'denied') { entry.outcome = 'refused'; entry.code = d.reason === SAFE_CODES.proposalCap ? SAFE_CODES.proposalCap : SAFE_CODES.denied; }
      else if (d.outcome === 'success') { entry.outcome = 'approved'; if (entry.write) entry.code = SAFE_CODES.recordWithheld; }
      else { entry.outcome = 'error'; entry.code = SAFE_CODES.decisionFailed; }
    } else if (entry.read === false) { entry.outcome = 'error'; entry.code = SAFE_CODES.readFailed; }
    else if (entry.write) { entry.outcome = 'refused'; entry.code = SAFE_CODES.notProposed; }
    else entry.outcome = 'completed';
  }
  const guard = fn => (...args) => { if (finished) return; try { fn(...args); } catch { /* diagnostics never break a run */ } };

  return {
    toolStart: guard(({ toolCallId, toolName, args } = {}) => {
      toolCount++;
      const start = tick();
      if (entries.length >= b.maxTools) { dropped++; droppedAny = true; return; }
      const key = callId(toolCallId) ?? `#${toolCount}`;
      const entry = makeEntry(toolName, args, start);
      if (!admit(entry)) return;
      const superseded = open.get(key);
      // A reused call id can never receive its own end event: close the earlier entry as incomplete now.
      if (superseded) { superseded.flags.push('duplicate_id'); superseded.outcome = 'incomplete'; superseded.code = SAFE_CODES.incomplete; }
      open.set(key, entry);
    }),
    toolDecision: guard((toolCallId, { outcome, reason, terminal } = {}) => {
      const entry = open.get(callId(toolCallId));
      if (entry) entry.decision = { outcome: String(outcome).slice(0, 16), reason: String(reason).slice(0, 32), terminal: String(terminal).slice(0, 16) };
    }),
    toolRead: guard((toolCallId, ok) => {
      const entry = open.get(callId(toolCallId));
      if (entry) entry.read = Boolean(ok);
    }),
    toolFailure: guard((toolCallId, code) => {
      const entry = open.get(callId(toolCallId));
      if (entry) entry.failure = CODES.has(code) ? code : SAFE_CODES.toolError;
    }),
    toolEnd: guard(({ toolCallId, toolName, isError, error, code } = {}) => {
      const end = tick();
      const key = callId(toolCallId);
      let entry = key ? open.get(key) : undefined;
      if (!entry) {
        // Unmatched end: attributable only while nothing has been dropped (a dropped start keeps no id).
        if (droppedAny || entries.length >= b.maxTools) { droppedAny = true; return; }
        toolCount++;
        entry = makeEntry(toolName, undefined, NaN, ['start_missing']);
        if (!admit(entry)) return;
      } else {
        open.delete(key);
        const duration = end - entry.start;
        if (Number.isFinite(duration) && duration >= 0) entry.durationMs = Math.round(duration * 1000) / 1000;
        else entry.flags.push('duration_invalid');
      }
      settle(entry, { isError, error });
      if (entry.outcome === 'error' && CODES.has(code)) entry.code = code;
    }),
    reply: guard(text => {
      if (typeof text !== 'string') return;
      const clean = cleanText(text, b.maxReplyChars, secrets);
      reply = { text: clean.text, length: text.length, truncated: clean.truncated };
      replyBytes = Buffer.byteLength(JSON.stringify(reply));
    }),
    failedFields: guard(details => {
      const all = failedFieldDiagnostics(details, { secrets, bounds: b });
      const fields = [];
      let bytes = 0;
      for (const field of all.fields) {
        const size = Buffer.byteLength(JSON.stringify(field)) + 1;
        if (used + replyBytes + bytes + size > budget) break;
        fields.push(field); bytes += size;
      }
      failed = { fields, dropped: all.dropped + all.fields.length - fields.length };
      failedBytes = bytes;
    }),
    cancel: guard(code => { cancelled = CANCEL_CODES.has(code) ? code : SAFE_CODES.aborted; }),
    stats: () => ({ open: open.size, entries: entries.length, approxBytes: total(), retainedChars: total() }),
    finish({ outcome, errorCode, harness } = {}) {
      if (finished) return finished;
      if (!OUTCOMES.has(outcome)) throw new Error('Invalid diagnostics outcome');
      for (const entry of entries) if (!entry.outcome) { entry.outcome = 'incomplete'; entry.code = cancelled ?? SAFE_CODES.incomplete; }
      finished = boundCaseDiagnostics({
        version: DIAGNOSTICS_VERSION, ...(typeof id === 'string' ? { id: cleanText(id, b.maxNameChars, secrets).text } : {}), outcome,
        ...(outcome === 'execution_failed' ? { errorCode: safeCode(errorCode, SAFE_CODES.executionFailed) } : {}),
        reply, toolCount, toolsDropped: dropped, tools: entries.map(publicEntry), failedFields: failed.fields, failedFieldsDropped: failed.dropped,
        truncated: { total: false }, ...(harness ? { harness: safeHarness(harness) } : {}),
      }, b.maxCaseBytes);
      return finished;
    },
  };
}

// Synthetic-run isolation evidence: fixed keys, booleans, counts and fixed strings only.
function safeHarness(h) {
  const count = v => (Number.isSafeInteger(v) && v >= 0 ? v : -1);
  return { kind: 'synthetic', armed: h.armed === true, sentinel: h.sentinel === 'blocked' ? 'blocked' : 'not_blocked', isolatedHome: h.isolatedHome === true,
    credentialEnv: count(h.credentialEnv), networkAttempts: count(h.networkAttempts), realHomeReads: count(h.realHomeReads),
    checkoutContextReads: count(h.checkoutContextReads) };
}

// Defense in depth for diagnostics that crossed a process boundary (IPC JSON: acyclic, already bounded): the parent
// re-applies text redaction with its own environment secrets before anything is persisted or printed.
export function redactDiagnostics(diag, { secrets = envSecrets() } = {}) {
  const visit = value => (typeof value === 'string' ? redactText(value, { secrets })
    : Array.isArray(value) ? value.map(visit)
      : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [redactText(k, { secrets }), visit(v)])) : value);
  return boundCaseDiagnostics(visit(diag));
}

// Total-size bound at serialization: shed failed fields, then tools (from the end), then the reply text.
export function boundCaseDiagnostics(diag, maxBytes = BOUNDS.maxCaseBytes) {
  const out = structuredClone(diag);
  out.tools ??= []; out.failedFields ??= []; out.truncated = { ...(out.truncated ?? {}), total: Boolean(out.truncated?.total) };
  out.toolsDropped ??= 0; out.failedFieldsDropped ??= 0;
  const size = () => Buffer.byteLength(JSON.stringify(out));
  let current = size();
  if (current <= maxBytes) return out;
  out.truncated.total = true;
  current = size();
  while (current > maxBytes) {
    if (out.failedFields.length) { current -= Buffer.byteLength(JSON.stringify(out.failedFields.pop())) + 1; out.failedFieldsDropped++; }
    else if (out.tools.length) { current -= Buffer.byteLength(JSON.stringify(out.tools.pop())) + 1; out.toolsDropped++; }
    else if (out.reply?.text) { out.reply = { ...out.reply, text: '', truncated: true }; current = size(); }
    else break;
    if (current <= maxBytes) current = size(); // re-measure exactly before stopping
  }
  return out;
}

// One console line for a case: built only from already-redacted diagnostics, redacted again, single line, bounded.
export function summaryLine(diag, { secrets = envSecrets() } = {}) {
  const tools = (diag?.tools ?? []).slice(0, 8).map(t => `${t.name}:${t.outcome}${t.code ? `:${t.code}` : ''}`);
  const more = (diag?.tools?.length ?? 0) - tools.length + (diag?.toolsDropped ?? 0);
  const reply = diag?.reply?.text ? cleanText(diag.reply.text.replace(/\s+/g, ' '), 120, secrets).text : '';
  const line = `trace: ${diag?.outcome ?? 'unknown'}${diag?.errorCode ? `:${diag.errorCode}` : ''} tools=${tools.join(',') || '-'}${more > 0 ? ` (+${more})` : ''} reply="${reply}"`;
  return truncate(redactText(line, { secrets }).replace(/[\r\n]+/g, ' '), BOUNDS.maxSummaryChars).text;
}

// Wraps the workflow audit methods the typed tools call, so the trace records the ACTUAL approval-gate decision
// and read result per tool call (not merely that a tool was invoked). Returns a restore function.
export function instrumentWorkflow(workflow, collector) {
  const original = { toolStart: workflow.toolStart, toolOutcome: workflow.toolOutcome, disclose: workflow.disclose };
  const calls = new Map(); // operationId -> toolCallId
  workflow.toolStart = async (run, input = {}) => {
    let operation;
    // The real tools swallow an audit-start failure and answer with text (no isError): record it as the outcome.
    try { operation = await original.toolStart.call(workflow, run, input); }
    catch (error) { if (typeof input?.toolCallId === 'string') collector.toolFailure(input.toolCallId, SAFE_CODES.auditUnavailable); throw error; }
    if (operation?.operationId && typeof input?.toolCallId === 'string' && calls.size < BOUNDS.maxTools * 4) calls.set(operation.operationId, input.toolCallId);
    return operation;
  };
  workflow.toolOutcome = (run, operation, details = {}) => {
    const id = calls.get(operation?.operationId);
    if (id) collector.toolDecision(id, { outcome: details?.outcome ?? 'success', reason: details?.reason, terminal: details?.metadata?.terminal });
    return original.toolOutcome.call(workflow, run, operation, details);
  };
  workflow.disclose = async (run, operation, options) => {
    const id = calls.get(operation?.operationId);
    try { const value = await original.disclose.call(workflow, run, operation, options); if (id) collector.toolRead(id, true); return value; }
    catch (error) { if (id) collector.toolRead(id, false); throw error; }
  };
  return () => Object.assign(workflow, original);
}
