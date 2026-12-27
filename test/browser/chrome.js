// #243 the browser suite's one way to Chrome. A `test:browser` run starts ONE headless Chrome (global-setup.js) and every
// test loads its page in a fresh browser context of that Chrome over the DevTools protocol, instead of starting and
// stopping a Chrome per page. Cold starts and Chrome's own shutdown watchdog under host load were the cause of the
// flake (specs/243-browser-launch-contention/spec.md). Each page keeps its own virtual-time budget and real-time limit;
// nothing is retried.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { safeCallsite, safeStack } from '../../public/diagnostics.js';

const START_LIMIT_MS = 30000;
const CLOSE_GRACE_MS = 5000;

// Same headless flags the files used, plus no background throttling (pages run side by side in one Chrome, and none
// may be deprioritised as a background tab) and no internet.
export function chromeLaunchArgs(profileDir) {
  return [
    '--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking', '--disable-sync',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    // Hermetic: only the tests' loopback servers resolve. public/index.html loads Google Fonts, and virtual time does not
    // advance while a fetch is pending, so a slow internet request used to hold a page past its limit (#243).
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    // The port serves every test process; the pipe (fds 3 and 4, never written) ties Chrome's lifetime to its owner:
    // when the owner exits, even by SIGKILL, the kernel closes the pipe and Chrome quits.
    `--user-data-dir=${profileDir}`, '--remote-debugging-port=0', '--remote-debugging-pipe', 'about:blank',
  ];
}

// Waits for promise, but never longer than ms: Chrome may stop answering, and cleanup must not hang a run.
const atMost = (promise, ms) => Promise.race([promise, new Promise((resolve) => setTimeout(resolve, ms).unref())]);

const alive = (child) => child.exitCode === null && child.signalCode === null;

// Starts one Chrome in its own process group with a temporary profile. close() kills the group and removes the
// profile. If this process exits first, the group is killed then; if it dies, the lifetime pipe makes Chrome quit.
export async function launchChrome({ executable = process.env.QA_CHROME } = {}) {
  assert.ok(executable, 'Set QA_CHROME to the path of a Chromium or Chrome executable');
  const profile = mkdtempSync(path.join(os.tmpdir(), 'vet-chrome-'));
  // No pipe on Chrome's stdin/stdout/stderr: Chrome starts helpers outside its process group (chrome_crashpad_handler,
  // GoogleUpdater) that inherit them and outlive Chrome, and a pipe they hold keeps this process from exiting. The
  // endpoint is read from the DevToolsActivePort file instead. Fds 3 and 4 are the lifetime pipe (see chromeLaunchArgs).
  const child = spawn(executable, chromeLaunchArgs(profile), { detached: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  if (process.env.VET_CHROME_LAUNCH_LOG && child.pid) appendFileSync(process.env.VET_CHROME_LAUNCH_LOG, `${JSON.stringify({ pid: child.pid, profile })}\n`);
  const exited = new Promise((resolve) => child.once('exit', resolve));
  let exitedEarly = null;
  child.once('error', (error) => { exitedEarly = error; });
  child.once('exit', (code, signal) => { exitedEarly ??= new Error(`Chrome exited (${code ?? signal}) before opening DevTools`); });
  const releasePipes = () => { for (const stream of [child.stdio[3], child.stdio[4]]) stream?.destroy(); };
  const killNow = () => {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* the group is already gone */ }
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  };
  process.once('exit', killNow);
  let wsEndpoint;
  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    const deadline = Date.now() + START_LIMIT_MS;
    for (;;) {
      if (exitedEarly) throw exitedEarly;
      const lines = existsSync(portFile) ? readFileSync(portFile, 'utf8').split('\n') : [];
      if (/^\d+$/.test(lines[0] ?? '') && lines[1]?.startsWith('/devtools/browser/')) { wsEndpoint = `ws://127.0.0.1:${lines[0]}${lines[1].trim()}`; break; }
      if (Date.now() > deadline) throw new Error(`Chrome did not open DevTools within ${START_LIMIT_MS} ms`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  } catch (error) {
    killNow();
    releasePipes();
    process.removeListener('exit', killNow);
    throw error;
  }
  child.stdio[4].resume();
  return {
    wsEndpoint,
    pid: child.pid,
    profile,
    // Lets a process that started its own Chrome (no global setup) exit normally; the exit hook still kills it.
    unref() { child.unref(); for (const stream of [child.stdio[3], child.stdio[4]]) stream.unref?.(); },
    // The profile is temporary, so there is nothing to shut down gracefully: kill the whole group at once.
    async close() {
      killNow();
      if (alive(child)) await atMost(exited, CLOSE_GRACE_MS);
      releasePipes();
      process.removeListener('exit', killNow);
    },
  };
}

// The DevTools WebSocket, written out rather than using Node's built-in WebSocket: under load undici occasionally
// failed a handshake ("network error or non-101") with no cause it would report. This opens one fresh TCP connection
// per client (no pooling, no compression) and reports the real error code.
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

// One masked, final client frame (RFC 6455 section 5.2); opcode 1 is text, 8 is close, 10 is pong.
export function encodeClientFrame(payload, opcode = 1) {
  const body = Buffer.from(payload);
  const length = body.length;
  const head = length < 126 ? Buffer.from([0x80 | opcode, 0x80 | length])
    : length < 65536 ? Buffer.from([0x80 | opcode, 0x80 | 126, length >> 8, length & 255])
      : Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(length)); return b; })()]);
  const mask = randomBytes(4);
  const masked = Buffer.alloc(length);
  for (let i = 0; i < length; i++) masked[i] = body[i] ^ mask[i % 4];
  return Buffer.concat([head, mask, masked]);
}

// Feeds raw bytes in, calls message(text) per complete (possibly fragmented) data message and control(opcode, payload)
// per control frame. Server frames are never masked.
export function createFrameDecoder({ message, control }) {
  let buffered = Buffer.alloc(0);
  let fragments = [];
  return (chunk) => {
    buffered = buffered.length ? Buffer.concat([buffered, chunk]) : chunk;
    for (;;) {
      if (buffered.length < 2) return;
      const fin = (buffered[0] & 0x80) !== 0;
      const opcode = buffered[0] & 0x0f;
      let length = buffered[1] & 0x7f;
      let offset = 2;
      if (length === 126) { if (buffered.length < 4) return; length = buffered.readUInt16BE(2); offset = 4; }
      else if (length === 127) { if (buffered.length < 10) return; length = Number(buffered.readBigUInt64BE(2)); offset = 10; }
      if (buffered.length < offset + length) return;
      const payload = buffered.subarray(offset, offset + length);
      buffered = buffered.subarray(offset + length);
      if (opcode >= 8) { control(opcode, payload); continue; }
      fragments.push(Buffer.from(payload));
      if (fin) { const text = Buffer.concat(fragments).toString('utf8'); fragments = []; message(text); }
    }
  };
}

function openWebSocket(wsEndpoint, { timeout }) {
  return new Promise((resolve, reject) => {
    const where = `Chrome DevTools at ${wsEndpoint}`;
    const url = new URL(wsEndpoint);
    const key = randomBytes(16).toString('base64');
    const request = http.request({
      host: url.hostname, port: url.port, path: url.pathname, agent: false,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': key },
    });
    const timer = setTimeout(() => { request.destroy(); reject(new Error(`could not connect to ${where} within ${timeout} ms`)); }, timeout);
    request.on('error', (error) => { clearTimeout(timer); reject(new Error(`could not connect to ${where} (${error.code ?? error.message})`)); });
    request.on('response', (response) => { clearTimeout(timer); response.resume(); reject(new Error(`${where} answered HTTP ${response.statusCode} instead of a WebSocket upgrade`)); });
    request.on('upgrade', (response, socket, head) => {
      clearTimeout(timer);
      const accept = createHash('sha1').update(key + WS_GUID).digest('base64');
      if (response.headers['sec-websocket-accept'] !== accept) { socket.destroy(); reject(new Error(`${where} sent a wrong Sec-WebSocket-Accept`)); return; }
      socket.setNoDelay(true);
      resolve({ socket, head });
    });
    request.end();
  });
}

// A minimal DevTools client: send(method, params, sessionId) and onEvent(listener) -> unsubscribe.
export async function connectCdp(wsEndpoint, { timeout }) {
  const { socket, head } = await openWebSocket(wsEndpoint, { timeout });
  const pending = new Map();
  const listeners = new Set();
  let nextId = 0;
  let closed = null;
  const shutDown = (why) => {
    closed ??= new Error(why);
    for (const request of pending.values()) request.fail(closed);
    pending.clear();
  };
  const decode = createFrameDecoder({
    message(text) {
      const message = JSON.parse(text);
      if (message.id === undefined) { for (const listener of [...listeners]) listener(message); return; }
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      if (message.error) request.fail(new Error(`${request.method}: ${message.error.message}`));
      else request.ok(message.result);
    },
    control(opcode, payload) {
      if (opcode === 9 && !closed) socket.write(encodeClientFrame(payload, 10)); // ping -> pong
      if (opcode === 8) { shutDown('Chrome closed the DevTools connection'); socket.end(); }
    },
  });
  socket.on('data', decode);
  socket.on('error', (error) => shutDown(`Chrome closed the DevTools connection (${error.code ?? error.message})`));
  socket.on('close', () => shutDown('Chrome closed the DevTools connection'));
  if (head?.length) decode(head);
  return {
    send(method, params = {}, sessionId) {
      if (closed) return Promise.reject(closed);
      const id = ++nextId;
      socket.write(encodeClientFrame(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params })));
      return new Promise((ok, fail) => pending.set(id, { ok, fail, method }));
    },
    onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    close() {
      if (closed) { socket.destroy(); return; }
      shutDown('DevTools connection closed');
      socket.end(encodeClientFrame(Buffer.alloc(0), 8));
      setTimeout(() => socket.destroy(), CLOSE_GRACE_MS).unref(); // never let a slow close keep the process alive
    },
  };
}

// What a page that missed its limit reports about itself: load state, its (virtual) clock, and the start of its body.
const PAGE_STATE = "JSON.stringify({ readyState: document.readyState, virtualNowMs: Math.round(performance.now()), body: (document.body?.outerHTML ?? '').slice(0, 400) })";
const PROBE_MS = 1000;

// #263 what an opted-in page recorded about its upload-preview phases (public/diagnostics.js), with its own clock.
const PAGE_DIAGNOSTICS = "JSON.stringify({ virtualNowMs: Math.round(performance.now() * 10) / 10, ...(window.__vetDiagnostics?.snapshot() ?? { tslog: null, events: null }) })";
// Method and path only: request URLs carry session IDs in their queries.
const requestLabel = (method, url) => { try { return `${method} ${new URL(url).pathname}`; } catch { return `${method} (unparsed URL)`; } };

// What Chrome's own --dump-dom prints.
const SERIALIZE_DOM = "(document.doctype ? new XMLSerializer().serializeToString(document.doctype) + '\\n' : '') + document.documentElement.outerHTML";

// Loads url in a fresh browser context the way `chrome --virtual-time-budget=<budget> --dump-dom <url>` does: the
// budget starts when the main frame starts loading, virtual time pauses while fetches are pending, and the DOM is
// read when the budget is spent. Fails once, with url, budget and limit, if that takes more than `timeout` real ms.
// onDiagnostics (#263, optional) gets one report when the budget is spent or the limit is hit: the budget, the real ms
// spent while virtual time ran, the page's virtual clock, the requests still in flight (method and path) and the
// page's own phase events, plus pending markers for its unfinished spans, and this harness's own phases (page.open,
// page.load, virtual-time.run, dom.read) with status, start, duration and source: success, pending when the limit
// stopped it, or fail with a sanitized error. When the budget is spent the page is probed at once and the report is
// made after the DOM read. It is diagnosis only and never changes the outcome.
const HARNESS_SOURCE = 'test/browser/chrome.js#pageDump';
export async function pageDump(session, url, { budget, timeout, onDiagnostics }) {
  assert.ok(Number.isInteger(budget) && budget > 0, 'budget is the page\'s virtual-time budget in ms');
  assert.ok(Number.isInteger(timeout) && timeout > 0, 'timeout is the page\'s real-time limit in ms');
  const unsubscribe = [];
  const nextEvent = (matches) => new Promise((resolve) => {
    const off = session.onEvent((message) => { if (matches(message)) { off(); resolve(message); } });
    unsubscribe.push(off);
  });
  let browserContextId;
  let timer;
  let step = 'opening the page';
  let pageSession;
  const inFlight = new Map(); // requestId -> "METHOD url": what virtual time waits for while fetches are pending
  const paths = new Map(); // requestId -> "METHOD /path", for the diagnostics report
  let virtualStartedAt;
  let reported = false;
  const startedAt = Date.now();
  const harnessPhases = [];
  let current = null;
  const begin = (phase) => {
    end('success');
    current = { phase, source: HARNESS_SOURCE, status: 'start', startedAtMs: Date.now() - startedAt, began: Date.now() };
    harnessPhases.push(current);
  };
  const end = (status, error, callsite) => {
    if (!current) return;
    current.status = status;
    current.durationMs = Date.now() - current.began;
    if (error) Object.assign(current, { errorName: typeof error.name === 'string' && /^\w{1,40}$/.test(error.name) ? error.name : 'other', errorStack: safeStack(error.stack), callsite });
    current = null;
  };
  const phasesNow = () => harnessPhases.map(({ began, ...phase }) => (phase.status === 'start'
    ? { ...phase, status: 'pending', elapsedMs: Date.now() - began } : phase));
  let page = null; // the page's own diagnostics, probed when the budget is spent or the limit is hit
  const probePage = async () => {
    const inFlightNow = [...paths.values()];
    let found = { virtualNowMs: null, events: null };
    if (pageSession) {
      const probe = session.send('Runtime.evaluate', { expression: PAGE_DIAGNOSTICS, returnByValue: true }, pageSession)
        .then((r) => JSON.parse(String(r?.result?.value)), () => found);
      found = (await atMost(probe, PROBE_MS)) ?? found;
    }
    page = { ...found, inFlight: inFlightNow, realElapsedMs: virtualStartedAt === undefined ? null : Date.now() - virtualStartedAt };
  };
  const report = async (outcome) => {
    if (!onDiagnostics || reported) return;
    reported = true;
    if (!page) await probePage();
    onDiagnostics({ outcome, budgetMs: budget, realElapsedMs: page.realElapsedMs, virtualNowMs: page.virtualNowMs, inFlight: page.inFlight,
      pageTslog: page.tslog ?? null, pageEvents: page.events, pagePending: page.pending ?? [], harnessPhases: phasesNow() });
  };
  const limit = new Promise((_, reject) => {
    timer = setTimeout(async () => {
      await report('limit').catch(() => {});
      const waiting = inFlight.size ? `; requests still in flight: ${[...inFlight.values()].join(', ')}` : '';
      // Diagnosis only, never a second attempt: does the stuck page still answer, and what does it say about itself?
      let state = 'no page yet';
      if (pageSession) {
        const probe = session.send('Runtime.evaluate', { expression: PAGE_STATE, returnByValue: true }, pageSession).then((r) => String(r?.result?.value), (e) => `probe failed: ${e.message}`);
        state = (await atMost(probe, PROBE_MS)) ?? `no answer within ${PROBE_MS} ms (renderer busy)`;
      }
      reject(new Error(`Chrome did not finish ${url} (${budget} ms virtual-time budget) within ${timeout} ms; stopped while ${step}${waiting}; page state: ${state}`));
    }, timeout);
  });
  const work = (async () => {
    begin('page.open');
    ({ browserContextId } = await session.send('Target.createBrowserContext', { disposeOnDetach: true }));
    const { targetId } = await session.send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await session.send('Target.attachToTarget', { targetId, flatten: true });
    pageSession = sessionId;
    await session.send('Page.enable', {}, sessionId);
    unsubscribe.push(session.onEvent((m) => {
      if (m.sessionId !== sessionId) return;
      if (m.method === 'Network.requestWillBeSent') {
        inFlight.set(m.params.requestId, `${m.params.request.method} ${m.params.request.url}`);
        paths.set(m.params.requestId, requestLabel(m.params.request.method, m.params.request.url));
      } else if (m.method === 'Network.loadingFinished' || m.method === 'Network.loadingFailed') {
        inFlight.delete(m.params.requestId);
        paths.delete(m.params.requestId);
      }
    }));
    await session.send('Network.enable', {}, sessionId);
    const mainFrameStarted = nextEvent((m) => m.sessionId === sessionId && m.method === 'Page.frameStartedLoading' && m.params?.frameId === targetId);
    const budgetSpent = nextEvent((m) => m.sessionId === sessionId && m.method === 'Emulation.virtualTimeBudgetExpired');
    step = 'loading the page';
    begin('page.load');
    const navigation = await session.send('Page.navigate', { url }, sessionId);
    if (navigation?.errorText) throw new Error(`Chrome could not load the page: ${navigation.errorText} (${url})`);
    await mainFrameStarted;
    step = 'running virtual time';
    begin('virtual-time.run');
    virtualStartedAt = Date.now();
    await session.send('Emulation.setVirtualTimePolicy', { policy: 'pauseIfNetworkFetchesPending', budget }, sessionId);
    await budgetSpent;
    if (onDiagnostics) await probePage();
    step = 'reading the DOM';
    begin('dom.read');
    const { result, exceptionDetails } = await session.send('Runtime.evaluate', { expression: SERIALIZE_DOM, returnByValue: true }, sessionId);
    if (exceptionDetails || typeof result?.value !== 'string') {
      throw new Error(`the DOM of ${url} could not be read: ${exceptionDetails?.exception?.description ?? exceptionDetails?.text ?? result?.type}`);
    }
    end('success');
    await report('budget-expired');
    return result.value;
  })();
  work.catch(() => {}); // the limit may win; the page's own error is then not the one reported
  try {
    return await Promise.race([work, limit]);
  } catch (error) {
    if (!reported && current) end('fail', error, safeCallsite(new Error().stack)); // this line names pageDump
    await report('error').catch(() => {});
    throw error;
  } finally {
    clearTimeout(timer);
    for (const off of unsubscribe) off();
    if (browserContextId) await atMost(session.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {}), Math.min(timeout, CLOSE_GRACE_MS));
  }
}

// Without the global setup (a single file run directly), this process starts its own Chrome once and kills it on exit.
let processChrome;
async function sharedEndpoint() {
  if (process.env.VET_CHROME_WS) return process.env.VET_CHROME_WS;
  processChrome ??= launchChrome().then((chrome) => { chrome.unref(); return chrome; });
  return (await processChrome).wsEndpoint;
}

export async function dumpDom(url, { budget, timeout, onDiagnostics }) {
  assert.ok(process.env.QA_CHROME, 'Set QA_CHROME to the path of a Chromium or Chrome executable');
  const session = await connectCdp(await sharedEndpoint(), { timeout });
  try {
    return await pageDump(session, url, { budget, timeout, onDiagnostics });
  } finally {
    session.close();
  }
}
