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
  let pipeClosed;
  const closedPromise = new Promise((resolve) => { pipeClosed = resolve; });
  const shutDown = (why) => {
    closed ??= new Error(why);
    for (const request of pending.values()) request.fail(closed);
    pending.clear();
    pipeClosed(closed);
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
    // Resolves (never rejects) with the reason once the pipe is closed, by Chrome exiting or by close().
    closed: closedPromise,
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

// The page's done state (#262): a watcher injected before any page script calls this binding once `done` (a CSS
// selector) matches. Tests' harnesses mark their result on the page (for example data-conversation-qa), so a page that
// has finished is read then instead of running virtual time to the end of its budget.
export const DONE_BINDING = '__vetPageDone';
export const doneWatcher = (done) => `(() => {
  const selector = ${JSON.stringify(done)};
  let sent = false;
  const check = () => {
    if (sent || !document.querySelector(selector) || typeof globalThis.${DONE_BINDING} !== 'function') return;
    sent = true;
    observer.disconnect();
    globalThis.${DONE_BINDING}('done');
  };
  const observer = new MutationObserver(check);
  observer.observe(document, { subtree: true, childList: true, attributes: true });
  document.addEventListener('DOMContentLoaded', check);
})();`;

// Loads url in one page target of the Chrome behind cdp and resolves { dom, finishedBy, virtualMs, realMs }.
//  - budget: the virtual-time budget (ms). Virtual time pauses while fetches are pending, as with --virtual-time-budget.
//  - timeout: the real-time limit (ms). Missing it fails once, no retry; the report follows within PROBE_MS, because
//    the page is asked (at most PROBE_MS) what state it is in.
//  - done (optional): a CSS selector. The DOM is read as soon as it matches (finishedBy 'done'), or when the budget is
//    spent, whichever is first (finishedBy 'budget'). Without it only the budget ends the page, as with --dump-dom.
//  - signal (optional): a caller abort (for example a fixture phase deadline) fails the page at once with its reason.
// The pipe closing (Chrome exited) fails the page at once too. The caller owns Chrome and its cleanup (launchChrome).
export async function pageDump(cdp, url, { budget, timeout, done, signal }) {
  assert.ok(Number.isInteger(budget) && budget > 0, "budget is the page's virtual-time budget in ms");
  assert.ok(Number.isInteger(timeout) && timeout > 0, "timeout is the page's real-time limit in ms");
  assert.ok(done === undefined || (typeof done === 'string' && done.length > 0), 'done is a CSS selector');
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
  // Exactly one outcome: the first of the page's result, the limit, Chrome exiting and a caller abort claims it
  // synchronously. The limit is claimed the moment it passes; its diagnostics are gathered afterwards, so nothing that
  // finishes during the probe can turn it into a success.
  let claimed = false;
  let settle;
  const outcome = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  const claim = () => (claimed ? false : (claimed = true));
  const fail = (error) => { if (claim()) settle.reject(error); };
  timer = setTimeout(async () => {
    if (!claim()) return;
    const stoppedWhile = step;
    // Idle: virtual time has nothing to wait for, so the page is stuck or was never going to reach its done state.
    // Waiting: virtual time is paused on these requests.
    const waiting = inFlight.size ? `waiting on requests still in flight: ${[...inFlight.values()].join(', ')}`
      : `idle: no request in flight${done ? ` and the done state ${done} not reached` : ''}`;
    let state = 'no page yet';
    if (sessionId) {
      const probe = cdp.send('Runtime.evaluate', { expression: PAGE_STATE, returnByValue: true }, sessionId).then((r) => String(r?.result?.value), (e) => `probe failed: ${e.message}`);
      state = (await atMost(probe, PROBE_MS)) ?? `no answer within ${PROBE_MS} ms (renderer busy)`;
    }
    settle.reject(new Error(`Chrome did not finish ${url} (${budget} ms virtual-time budget) within ${timeout} ms; stopped while ${stoppedWhile}; ${waiting}; page state: ${state}`));
  }, timeout);
  (cdp.closed ?? new Promise(() => {})).then((reason) => fail(new Error(`${reason?.message ?? 'Chrome closed the DevTools pipe'} while ${step} (${url})`)));
  const onAbort = () => fail(new Error(`Chrome page ${url} aborted while ${step}: ${signal.reason?.message ?? signal.reason ?? 'aborted'}`));
  if (signal?.aborted) onAbort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  const work = (async () => {
    if (signal?.aborted) return new Promise(() => {}); // the abort wins; nothing is sent
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    ({ sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }));
    unsubscribe.push(cdp.onEvent((m) => {
      if (m.sessionId !== sessionId) return;
      if (m.method === 'Network.requestWillBeSent') inFlight.set(m.params.requestId, requestLabel(m.params.request.method, m.params.request.url));
      else if (m.method === 'Network.loadingFinished' || m.method === 'Network.loadingFailed') inFlight.delete(m.params.requestId);
    }));
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Network.enable', {}, sessionId);
    let reachedDone = new Promise(() => {});
    if (done) {
      reachedDone = nextEvent((m) => m.sessionId === sessionId && m.method === 'Runtime.bindingCalled' && m.params?.name === DONE_BINDING);
      await cdp.send('Runtime.enable', {}, sessionId);
      await cdp.send('Runtime.addBinding', { name: DONE_BINDING }, sessionId);
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: doneWatcher(done) }, sessionId);
    }
    const mainFrameStarted = nextEvent((m) => m.sessionId === sessionId && m.method === 'Page.frameStartedLoading' && m.params?.frameId === targetId);
    const budgetSpent = nextEvent((m) => m.sessionId === sessionId && m.method === 'Emulation.virtualTimeBudgetExpired');
    step = 'loading the page';
    const navigation = await cdp.send('Page.navigate', { url }, sessionId);
    if (navigation?.errorText) throw new Error(`Chrome could not load ${url}: ${navigation.errorText}`);
    await mainFrameStarted;
    step = 'running virtual time';
    await cdp.send('Emulation.setVirtualTimePolicy', { policy: 'pauseIfNetworkFetchesPending', budget }, sessionId);
    const finishedBy = await Promise.race([budgetSpent.then(() => 'budget'), reachedDone.then(() => 'done')]);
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
  work.then((page) => { if (claim()) settle.resolve(page); }, fail);
  try {
    return await outcome;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    for (const off of unsubscribe) off();
  }
}

// Starts a temporary headless Chrome for one page. No pipe on stdin/stdout/stderr: helpers Chrome starts outside its
// process group can inherit them and hold this process open (#243). Fds 3 and 4 are the DevTools pipe.
// close() is awaited and bounded separately from the page's limit: at most CLOSE_ASK_MS asking Chrome to close, then
// the whole process group is killed (even when Chrome itself already exited or crashed, so no helper it started in the
// group survives) and its exit awaited at most CLOSE_GRACE_MS, then the pipes are destroyed and the profile removed.
export const CLOSE_ASK_MS = 1000;
export { CLOSE_GRACE_MS, PROBE_MS };
export async function launchChrome({ executable = process.env.QA_CHROME } = {}) {
  assert.ok(executable, 'Set QA_CHROME to the path of a Chromium or Chrome executable');
  const profile = await mkdtemp(path.join(os.tmpdir(), 'vet-chrome-page-'));
  const child = spawn(executable, chromeArgs(profile), { detached: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const exited = new Promise((resolve) => { child.once('exit', resolve); child.once('error', resolve); });
  const killGroup = () => {
    if (!child.pid) return;
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* the group is already gone */ }
  };
  process.once('exit', killGroup);
  const cdp = createPipeCdp(child.stdio[3], child.stdio[4]);
  child.once('error', () => cdp.close()); // a missing executable fails the page at once, like an exit
  let closing;
  return {
    cdp,
    pid: child.pid,
    profile,
    close() {
      closing ??= (async () => {
        if (child.exitCode === null && child.signalCode === null) await atMost(cdp.send('Browser.close'), CLOSE_ASK_MS);
        killGroup();
        if (child.exitCode === null && child.signalCode === null) await atMost(exited, CLOSE_GRACE_MS);
        cdp.close();
        process.removeListener('exit', killGroup);
        await rm(profile, { recursive: true, force: true, maxRetries: 3 });
      })();
      return closing;
    },
  };
}

// One page in its own Chrome. The real-time limit covers the launch and the page together; cleanup is bounded on its
// own (launchChrome close). onLaunch (optional) sees { pid, profile } once Chrome is started.
export async function loadPage(url, { budget, timeout, done, signal, executable, onLaunch }) {
  const startedAt = Date.now();
  if (signal?.aborted) throw new Error(`Chrome page ${url} aborted while opening the page: ${signal.reason?.message ?? signal.reason}`);
  const chrome = await launchChrome({ executable });
  try {
    onLaunch?.({ pid: chrome.pid, profile: chrome.profile });
    const page = await pageDump(chrome.cdp, url, { budget, done, signal, timeout: Math.max(1, timeout - (Date.now() - startedAt)) });
    return { ...page, realMs: Date.now() - startedAt };
  } finally {
    await chrome.close();
  }
}

export async function dumpDom(url, options) {
  return (await loadPage(url, options)).dom;
}
