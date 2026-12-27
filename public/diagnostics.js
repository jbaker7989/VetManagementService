// #263 opt-in diagnostics for the browser upload-preview path. Off unless localStorage.vetDiagnostics is "upload";
// when off, tslog is never loaded and every trace call is a no-op. When on, each phase is logged through tslog and
// kept in page memory at window.__vetDiagnostics.events (nothing is sent anywhere), so a test harness can read where
// the page was when its virtual-time budget ran out. Only allow-listed numbers, booleans and fixed names are kept:
// never file contents, file names, patient or owner values, session IDs or request payloads.
// No DOM access at import time, so Node tests can import this module.

export const DIAGNOSTICS_KEY = "vetDiagnostics";
const TSLOG_BROWSER = "/vendor/tslog/index.browser.js"; // served by server.js from the installed tslog package

// Every phase belongs to a span with a stable source (the function that logs it), and has a fixed status: a span
// starts, then ends in success or fail; stream events are point events. A span that never ends is reported pending.
const SOURCE = { ensureSession: "public/app.js#ensureSession", handleFile: "public/app.js#handleFile", readStream: "public/app.js#readStream", showPreview: "public/app.js#showPreview" };
const PHASES = {
  "file.read.start": ["file.read", "start", SOURCE.handleFile],
  "file.read.finish": ["file.read", "success", SOURCE.handleFile],
  "file.read.error": ["file.read", "fail", SOURCE.handleFile],
  // Logged by readStream around its wait on ensureSession(), which may join a request already in flight (start-up).
  "session.acquire.start": ["session.acquire", "start", SOURCE.ensureSession],
  "session.acquire.finish": ["session.acquire", "success", SOURCE.ensureSession],
  "session.acquire.error": ["session.acquire", "fail", SOURCE.ensureSession],
  "upload.request.start": ["upload.request", "start", SOURCE.readStream],
  "upload.response": ["upload.request", "success", SOURCE.readStream], // fail when the response is not OK
  "upload.request.error": ["upload.request", "fail", SOURCE.readStream],
  "upload.stream.start": ["upload.stream", "start", SOURCE.readStream],
  "upload.stream.event": ["upload.stream", "event", SOURCE.readStream],
  "upload.stream.finish": ["upload.stream", "success", SOURCE.readStream],
  "upload.stream.error": ["upload.stream", "fail", SOURCE.readStream],
  "preview.render.start": ["preview.render", "start", SOURCE.showPreview],
  "preview.render.finish": ["preview.render", "success", SOURCE.showPreview],
  "preview.render.error": ["preview.render", "fail", SOURCE.showPreview],
};
const BOOLEANS = ["ok", "joined", "changed"]; // joined: waited on a session request already in flight; changed: got a new session
const COUNTS = ["bytes", "httpStatus", "events", "chunks", "rows", "rejected"];
const EVENT_TYPES = new Set(["session", "text", "tool_start", "tool_end", "error", "done", "preview", "summary"]);
const ERROR_NAMES = new Set(["AbortError", "DOMException", "EncodingError", "Error", "InvalidStateError", "NetworkError",
  "NotFoundError", "NotReadableError", "SecurityError", "SyntaxError", "TimeoutError", "TypeError"]);
// Defence in depth: tslog masks these keys even though sanitizeFields never passes them on.
const MASKED_KEYS = ["content", "filename", "fileName", "name", "owner", "sessionId", "body", "payload", "url", "message"];

const round = (ms) => Math.round(ms * 10) / 10;

export function diagnosticsEnabled(storage) {
  try {
    return storage?.getItem(DIAGNOSTICS_KEY) === "upload";
  } catch {
    return false;
  }
}

// A code location with nothing but a function name, the last two path segments of an http(s) or file URL, and
// line:column. Origins, hosts, queries, fragments, home directories and data/blob URLs never survive.
const FN = /^[\w$.<>]{1,80}$/;
const SEGMENT = /^[\w.-]{1,80}$/;
function safeFile(location) {
  let url;
  try { url = new URL(location); } catch { return "(other)"; }
  if (!["http:", "https:", "file:"].includes(url.protocol)) return "(other)";
  const segments = url.pathname.split("/").filter(Boolean);
  if (!segments.length) return "(page)";
  if (!segments.every((part) => SEGMENT.test(part))) return "(other)";
  return segments.slice(-2).join("/");
}
function safeFrame(line) {
  const v8 = /^\s*at (?:async )?(?:(.+?) \()?(.+?):(\d+):(\d+)\)?\s*$/.exec(line);
  const gecko = v8 ? null : /^([^@\s]*)@(.+?):(\d+):(\d+)\s*$/.exec(line);
  const m = v8 ?? gecko;
  if (!m) return null;
  const fn = m[1] && FN.test(m[1]) ? m[1] : "(anonymous)";
  return `${fn}@${safeFile(m[2])}:${m[3]}:${m[4]}`;
}
export function safeStack(stack, limit = 6) {
  if (typeof stack !== "string") return [];
  return stack.split("\n").map(safeFrame).filter(Boolean).slice(0, limit);
}
// The first frame outside this module: the code that logged (or caught) the error.
export function safeCallsite(stack) {
  return safeStack(stack, 20).find((frame) => !/@(?:public\/)?diagnostics\.js:/.test(frame)) ?? "(unknown)";
}
const safeCode = (code) => (Number.isSafeInteger(code) || (typeof code === "string" && /^[A-Z][A-Z0-9_]{0,39}$/.test(code)) ? code : undefined);

// Keeps only allow-listed keys with safe values; free text never reaches an enumerated field. An `error` gives its
// name (from a fixed set), a code (integer or CONSTANT_CASE) and its sanitized stack, never its message.
export function sanitizeFields(fields) {
  const safe = {};
  if (!fields || typeof fields !== "object") return safe;
  for (const key of COUNTS) {
    const value = fields[key];
    if (Number.isSafeInteger(value) && value >= 0) safe[key] = value;
  }
  for (const key of BOOLEANS) if (typeof fields[key] === "boolean") safe[key] = fields[key];
  if ("eventType" in fields) safe.eventType = EVENT_TYPES.has(fields.eventType) ? fields.eventType : "other";
  const error = fields.error && typeof fields.error === "object" ? fields.error : null;
  const errorName = error ? error.name : fields.errorName;
  if (error || "errorName" in fields) safe.errorName = ERROR_NAMES.has(errorName) ? errorName : "other";
  if (error) {
    const code = safeCode(error.code);
    if (code !== undefined) safe.errorCode = code;
    safe.errorStack = safeStack(error.stack);
  }
  return safe;
}

const NOOP = Object.freeze({ enabled: false, ready: Promise.resolve(), flow: () => () => {} });

// Synchronous, so the app's start-up never waits for tslog: a page that waited for its module fetches let a test
// harness's timers run first (found while writing the #263 e2e). Phases marked before tslog has loaded are kept in
// order in `pending` and logged through tslog as soon as it loads; `ready` settles then.
export function createUploadDiagnostics({
  storage = globalThis.localStorage,
  now = () => globalThis.performance.now(),
  loadTslog = () => import("/vendor/tslog/index.browser.js"),
  target = globalThis,
  onRecord,
} = {}) {
  if (!diagnosticsEnabled(storage)) return NOOP;
  const events = [];
  const pending = [];
  const open = new Map(); // "flow#run#span" -> its start event, until the span succeeds or fails
  const store = {
    source: TSLOG_BROWSER, events, pending, tslog: "loading",
    snapshot: () => {
      const at = open.size ? now() : 0;
      const unfinished = [...open.values()].map((s) => ({ flow: s.flow, run: s.run, span: s.span, phase: `${s.span}.pending`, status: "pending",
        source: s.source, startedAtMs: s.atMs, elapsedMs: round(at - s.at) }));
      return { tslog: store.tslog, events: [...events, ...pending], pending: unfinished };
    },
  };
  target.__vetDiagnostics = store;
  let logger = null;
  const emit = (event) => logger[event.status === "fail" ? "warn" : "debug"](event, "phase");
  const ready = Promise.resolve().then(loadTslog).then(({ Logger }) => {
    logger = new Logger({ name: "vet-diagnostics", type: "hidden", minLevel: "DEBUG", stack: { capture: "off" }, mask: { keys: MASKED_KEYS } });
    // Keep the event object only: tslog's _logMeta carries host and code-path details that do not belong in a report.
    logger.attachTransport((record) => {
      onRecord?.(record);
      if (record?.[0] && typeof record[0] === "object") events.push({ ...record[0] });
    });
    store.tslog = "ready";
    for (const event of pending.splice(0)) emit(event);
  }).catch(() => { store.tslog = "failed"; logger = null; });
  let seq = 0;
  const runs = new Map();
  return {
    enabled: true,
    ready,
    flow(name) {
      const run = (runs.get(name) ?? 0) + 1;
      runs.set(name, run);
      let start;
      let prev;
      return (phase, fields) => {
        if (!Object.hasOwn(PHASES, phase)) throw new Error("unknown diagnostics phase");
        const [span, fixedStatus, source] = PHASES[phase];
        const at = now();
        start ??= at;
        const safe = sanitizeFields(fields);
        const status = fixedStatus === "success" && safe.ok === false ? "fail" : fixedStatus;
        const event = { seq: ++seq, flow: name, run, phase, span, status, source, atMs: round(at), sinceStartMs: round(at - start), sincePrevMs: round(at - (prev ?? at)) };
        const key = `${name}#${run}#${span}`;
        if (status === "start") open.set(key, { flow: name, run, span, source, at, atMs: event.atMs });
        else if (status === "success" || status === "fail") {
          const began = open.get(key);
          if (began) event.durationMs = round(at - began.at);
          open.delete(key);
        }
        Object.assign(event, safe);
        if (status === "fail") event.callsite = safeCallsite(new Error().stack);
        prev = at;
        if (logger) emit(event);
        else pending.push(event);
      };
    },
  };
}
