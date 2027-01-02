// #262 one browser page the way `chrome --headless --virtual-time-budget=<budget> --dump-dom <url>` loads it, driven
// over the DevTools protocol on Chrome's --remote-debugging-pipe instead of Chrome's own dump. The budget starts when the
// main frame starts loading, virtual time pauses while fetches are pending, and the DOM is read when the budget is
// spent. The real-time limit covers the launch, the page and the DOM read; a page that misses it fails once, naming
// the step it stopped at, the requests still in flight and the page's own state. Nothing is retried.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const CLOSE_GRACE_MS = 5000;
const PROBE_MS = 1000;

// The flags the browser files passed to Chrome, minus --dump-dom and --virtual-time-budget (this module does both),
// plus the pipe. No internet: public/index.html loads Google Fonts, and virtual time does not advance while a fetch is
// pending, so an internet request must not decide how long a page takes (found in #243).
export function chromeArgs(profile) {
  return [
    '--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`,
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--remote-debugging-pipe', 'about:blank',
  ];
}

// A DevTools client over Chrome's pipe: NUL-terminated JSON, Chrome reads fd 3 and writes fd 4.
export function createPipeCdp(toChrome, fromChrome) {
  const pending = new Map();
  const listeners = new Set();
  let nextId = 0;
  let closed = null;
  let buffered = '';
  const shutDown = (why) => {
    closed ??= new Error(why);
    for (const request of pending.values()) request.fail(closed);
    pending.clear();
  };
  fromChrome.setEncoding('utf8');
  fromChrome.on('data', (chunk) => {
    buffered += chunk;
    let end;
    while ((end = buffered.indexOf('\0')) >= 0) {
      const message = JSON.parse(buffered.slice(0, end));
      buffered = buffered.slice(end + 1);
      if (message.id === undefined) { for (const listener of [...listeners]) listener(message); continue; }
      const request = pending.get(message.id);
      if (!request) continue;
      pending.delete(message.id);
      if (message.error) request.fail(new Error(`${request.method}: ${message.error.message}`));
      else request.ok(message.result);
    }
  });
  fromChrome.on('close', () => shutDown('Chrome closed the DevTools pipe'));
  fromChrome.on('error', (error) => shutDown(`Chrome closed the DevTools pipe (${error.code ?? error.message})`));
  toChrome.on('error', (error) => shutDown(`Chrome closed the DevTools pipe (${error.code ?? error.message})`));
  return {
    send(method, params = {}, sessionId) {
      if (closed) return Promise.reject(closed);
      const id = ++nextId;
      toChrome.write(`${JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params })}\0`);
      return new Promise((ok, fail) => pending.set(id, { ok, fail, method }));
    },
    onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    close() { shutDown('DevTools pipe closed'); toChrome.destroy(); fromChrome.destroy(); },
  };
}

// Resolves to the promise's value, or undefined after ms; never rejects.
export const atMost = (promise, ms) => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms);
  timer.unref?.();
  Promise.resolve(promise).then((value) => { clearTimeout(timer); resolve(value); }, () => { clearTimeout(timer); resolve(undefined); });
});

// What Chrome's own --dump-dom prints.
const SERIALIZE_DOM = "(document.doctype ? new XMLSerializer().serializeToString(document.doctype) + '\\n' : '') + document.documentElement.outerHTML";
// What a page that missed its limit says about itself: load state, its virtual clock and the start of its body.
const PAGE_STATE = "JSON.stringify({ readyState: document.readyState, virtualNowMs: Math.round(performance.now()), body: (document.body?.outerHTML ?? '').slice(0, 300) })";
// Method and path only: request URLs may carry session IDs in their queries.
const requestLabel = (method, url) => { try { return `${method} ${new URL(url).pathname}`; } catch { return `${method} (unparsed URL)`; } };

// Loads url in one page target of the Chrome behind cdp. Resolves { dom, finishedBy, virtualMs, realMs }.
export async function pageDump(cdp, url, { budget, timeout }) {
  assert.ok(Number.isInteger(budget) && budget > 0, "budget is the page's virtual-time budget in ms");
  assert.ok(Number.isInteger(timeout) && timeout > 0, "timeout is the page's real-time limit in ms");
  const startedAt = Date.now();
  const unsubscribe = [];
  const nextEvent = (matches) => new Promise((resolve) => {
    const off = cdp.onEvent((message) => { if (matches(message)) { off(); resolve(message); } });
    unsubscribe.push(off);
  });
  const inFlight = new Map();
  let step = 'opening the page';
  let sessionId;
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(async () => {
      const waiting = inFlight.size ? `; requests still in flight: ${[...inFlight.values()].join(', ')}` : '; no request in flight';
      let state = 'no page yet';
      if (sessionId) {
        const probe = cdp.send('Runtime.evaluate', { expression: PAGE_STATE, returnByValue: true }, sessionId).then((r) => String(r?.result?.value), (e) => `probe failed: ${e.message}`);
        state = (await atMost(probe, PROBE_MS)) ?? `no answer within ${PROBE_MS} ms (renderer busy)`;
      }
      reject(new Error(`Chrome did not finish ${url} (${budget} ms virtual-time budget) within ${timeout} ms; stopped while ${step}${waiting}; page state: ${state}`));
    }, timeout);
  });
  const work = (async () => {
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    ({ sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }));
    unsubscribe.push(cdp.onEvent((m) => {
      if (m.sessionId !== sessionId) return;
      if (m.method === 'Network.requestWillBeSent') inFlight.set(m.params.requestId, requestLabel(m.params.request.method, m.params.request.url));
      else if (m.method === 'Network.loadingFinished' || m.method === 'Network.loadingFailed') inFlight.delete(m.params.requestId);
    }));
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Network.enable', {}, sessionId);
    const mainFrameStarted = nextEvent((m) => m.sessionId === sessionId && m.method === 'Page.frameStartedLoading' && m.params?.frameId === targetId);
    const budgetSpent = nextEvent((m) => m.sessionId === sessionId && m.method === 'Emulation.virtualTimeBudgetExpired');
    step = 'loading the page';
    const navigation = await cdp.send('Page.navigate', { url }, sessionId);
    if (navigation?.errorText) throw new Error(`Chrome could not load ${url}: ${navigation.errorText}`);
    await mainFrameStarted;
    step = 'running virtual time';
    await cdp.send('Emulation.setVirtualTimePolicy', { policy: 'pauseIfNetworkFetchesPending', budget }, sessionId);
    await budgetSpent;
    const finishedBy = 'budget';
    step = 'reading the DOM';
    const { result, exceptionDetails } = await cdp.send('Runtime.evaluate', { expression: SERIALIZE_DOM, returnByValue: true }, sessionId);
    if (exceptionDetails || typeof result?.value !== 'string') {
      throw new Error(`the DOM of ${url} could not be read: ${exceptionDetails?.exception?.description ?? exceptionDetails?.text ?? result?.type}`);
    }
    // Diagnosis only: the page's own (virtual) clock when its DOM was read.
    const clock = await cdp.send('Runtime.evaluate', { expression: 'Math.round(performance.now())', returnByValue: true }, sessionId).catch(() => null);
    const virtualMs = Number.isFinite(clock?.result?.value) ? clock.result.value : null;
    return { dom: result.value, finishedBy, virtualMs, realMs: Date.now() - startedAt };
  })();
  work.catch(() => {}); // the limit may win; the page's own error is then not the one reported
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
    for (const off of unsubscribe) off();
  }
}

// Starts a temporary headless Chrome for one page. No pipe on stdin/stdout/stderr: helpers Chrome starts outside its
// process group can inherit them and hold this process open (#243). Fds 3 and 4 are the DevTools pipe.
export async function launchChrome({ executable = process.env.QA_CHROME } = {}) {
  assert.ok(executable, 'Set QA_CHROME to the path of a Chromium or Chrome executable');
  const profile = await mkdtemp(path.join(os.tmpdir(), 'vet-chrome-page-'));
  const child = spawn(executable, chromeArgs(profile), { detached: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const exited = new Promise((resolve) => { child.once('exit', resolve); child.once('error', resolve); });
  const killGroup = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ } };
  process.once('exit', killGroup);
  const cdp = createPipeCdp(child.stdio[3], child.stdio[4]);
  return {
    cdp,
    pid: child.pid,
    profile,
    // Awaited and bounded: ask Chrome to close, then kill its group, then remove the profile.
    async close() {
      if (child.exitCode === null && child.signalCode === null) {
        await atMost(cdp.send('Browser.close'), Math.min(1000, CLOSE_GRACE_MS));
        killGroup();
        await atMost(exited, CLOSE_GRACE_MS);
      }
      cdp.close();
      process.removeListener('exit', killGroup);
      await rm(profile, { recursive: true, force: true, maxRetries: 3 });
    },
  };
}

// One page in its own Chrome, within one real-time limit for the launch and the page together.
export async function loadPage(url, { budget, timeout, executable }) {
  const startedAt = Date.now();
  const chrome = await launchChrome({ executable });
  try {
    const page = await pageDump(chrome.cdp, url, { budget, timeout: Math.max(1, timeout - (Date.now() - startedAt)) });
    return { ...page, realMs: Date.now() - startedAt };
  } finally {
    await chrome.close();
  }
}

export async function dumpDom(url, options) {
  return (await loadPage(url, options)).dom;
}
