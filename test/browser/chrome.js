// #243 the browser suite's one way to Chrome. A `test:browser` run starts ONE headless Chrome (global-setup.js) and every
// test loads its page in a fresh browser context of that Chrome over the DevTools protocol, instead of starting and
// stopping a Chrome per page. Cold starts and Chrome's own shutdown watchdog under host load were the cause of the
// flake (specs/243-browser-launch-contention/spec.md). Each page keeps its own virtual-time budget and real-time limit;
// nothing is retried.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const START_LIMIT_MS = 30000;
const CLOSE_GRACE_MS = 5000;

// Same headless flags the files used, plus no background throttling: pages run side by side in one Chrome, and none
// of them may be deprioritised as a background tab.
export function chromeLaunchArgs(profileDir) {
  return [
    '--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking', '--disable-sync',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    // The port serves every test process; the pipe (fds 3 and 4, never written) ties Chrome's lifetime to its owner:
    // when the owner exits, even by SIGKILL, the kernel closes the pipe and Chrome quits.
    `--user-data-dir=${profileDir}`, '--remote-debugging-port=0', '--remote-debugging-pipe', 'about:blank',
  ];
}

const alive = (child) => child.exitCode === null && child.signalCode === null;

// Starts one Chrome in its own process group with a temporary profile. close() asks it to quit, kills the whole group
// if it has not after CLOSE_GRACE_MS, and removes the profile. If this process exits first, the group is killed then.
export async function launchChrome({ executable = process.env.QA_CHROME } = {}) {
  assert.ok(executable, 'Set QA_CHROME to the path of a Chromium or Chrome executable');
  const profile = mkdtempSync(path.join(os.tmpdir(), 'vet-chrome-'));
  const child = spawn(executable, chromeLaunchArgs(profile), { detached: true, stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  if (process.env.VET_CHROME_LAUNCH_LOG && child.pid) appendFileSync(process.env.VET_CHROME_LAUNCH_LOG, `${JSON.stringify({ pid: child.pid, profile })}\n`);
  const exited = new Promise((resolve) => child.once('exit', resolve));
  const killNow = () => {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* the group is already gone */ }
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  };
  process.once('exit', killNow);
  let wsEndpoint;
  try {
    wsEndpoint = await new Promise((resolve, reject) => {
      let text = '';
      const timer = setTimeout(() => reject(new Error(`Chrome did not open DevTools within ${START_LIMIT_MS} ms: ${text.slice(-2000)}`)), START_LIMIT_MS);
      child.once('error', (error) => { clearTimeout(timer); reject(error); });
      child.once('exit', (code, signal) => { clearTimeout(timer); reject(new Error(`Chrome exited (${code ?? signal}) before opening DevTools: ${text.slice(-2000)}`)); });
      child.stderr.on('data', (chunk) => {
        text += chunk;
        const match = /DevTools listening on (ws:\/\/\S+)/.exec(text);
        if (match) { clearTimeout(timer); resolve(match[1]); }
      });
    });
  } catch (error) {
    killNow();
    process.removeListener('exit', killNow);
    throw error;
  }
  child.stderr.removeAllListeners('data');
  child.stderr.resume(); // keep draining Chrome's log so it never blocks on a full pipe
  child.stdio[4].resume();
  return {
    wsEndpoint,
    pid: child.pid,
    profile,
    // Lets a process that started its own Chrome (no global setup) exit normally; the exit hook still kills it.
    unref() { child.unref(); for (const stream of [child.stderr, child.stdio[3], child.stdio[4]]) stream.unref?.(); },
    async close() {
      if (alive(child)) {
        try {
          const session = await connectCdp(wsEndpoint, { timeout: CLOSE_GRACE_MS });
          await session.send('Browser.close').catch(() => {});
          session.close();
        } catch { /* fall through to the kill */ }
        await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, CLOSE_GRACE_MS).unref())]);
      }
      killNow(); // also ends any helper process Chrome left in its group
      if (alive(child)) await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, CLOSE_GRACE_MS).unref())]);
      process.removeListener('exit', killNow);
    },
  };
}

// A minimal DevTools client: send(method, params, sessionId) and onEvent(listener) -> unsubscribe.
export function connectCdp(wsEndpoint, { timeout }) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(wsEndpoint);
    const pending = new Map();
    const listeners = new Set();
    let nextId = 0;
    let closed = null;
    const timer = setTimeout(() => { reject(new Error(`could not connect to Chrome DevTools within ${timeout} ms`)); socket.close(); }, timeout);
    const session = {
      send(method, params = {}, sessionId) {
        if (closed) return Promise.reject(closed);
        const id = ++nextId;
        socket.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
        return new Promise((ok, fail) => pending.set(id, { ok, fail, method }));
      },
      onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      close() { closed ??= new Error('DevTools connection closed'); socket.close(); },
    };
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(session); });
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id === undefined) { for (const listener of [...listeners]) listener(message); return; }
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      if (message.error) request.fail(new Error(`${request.method}: ${message.error.message}`));
      else request.ok(message.result);
    });
    const fail = () => {
      clearTimeout(timer);
      closed ??= new Error('Chrome closed the DevTools connection');
      for (const request of pending.values()) request.fail(closed);
      pending.clear();
      reject(new Error(`could not connect to Chrome DevTools at ${wsEndpoint}`));
    };
    socket.addEventListener('close', fail);
    socket.addEventListener('error', fail);
  });
}

// What Chrome's own --dump-dom prints.
const SERIALIZE_DOM = "(document.doctype ? new XMLSerializer().serializeToString(document.doctype) + '\\n' : '') + document.documentElement.outerHTML";

// Loads url in a fresh browser context the way `chrome --virtual-time-budget=<budget> --dump-dom <url>` does: the
// budget starts when the main frame starts loading, virtual time pauses while fetches are pending, and the DOM is
// read when the budget is spent. Fails once, with url, budget and limit, if that takes more than `timeout` real ms.
export async function pageDump(session, url, { budget, timeout }) {
  assert.ok(Number.isInteger(budget) && budget > 0, 'budget is the page\'s virtual-time budget in ms');
  assert.ok(Number.isInteger(timeout) && timeout > 0, 'timeout is the page\'s real-time limit in ms');
  const unsubscribe = [];
  const nextEvent = (matches) => new Promise((resolve) => {
    const off = session.onEvent((message) => { if (matches(message)) { off(); resolve(message); } });
    unsubscribe.push(off);
  });
  let browserContextId;
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Chrome did not finish ${url} (${budget} ms virtual-time budget) within ${timeout} ms`)), timeout);
  });
  const work = (async () => {
    ({ browserContextId } = await session.send('Target.createBrowserContext', { disposeOnDetach: true }));
    const { targetId } = await session.send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await session.send('Target.attachToTarget', { targetId, flatten: true });
    await session.send('Page.enable', {}, sessionId);
    const mainFrameStarted = nextEvent((m) => m.sessionId === sessionId && m.method === 'Page.frameStartedLoading' && m.params?.frameId === targetId);
    const budgetSpent = nextEvent((m) => m.sessionId === sessionId && m.method === 'Emulation.virtualTimeBudgetExpired');
    const navigation = await session.send('Page.navigate', { url }, sessionId);
    if (navigation?.errorText) throw new Error(`Chrome could not load the page: ${navigation.errorText} (${url})`);
    await mainFrameStarted;
    await session.send('Emulation.setVirtualTimePolicy', { policy: 'pauseIfNetworkFetchesPending', budget }, sessionId);
    await budgetSpent;
    const { result, exceptionDetails } = await session.send('Runtime.evaluate', { expression: SERIALIZE_DOM, returnByValue: true }, sessionId);
    if (exceptionDetails || typeof result?.value !== 'string') {
      throw new Error(`the DOM of ${url} could not be read: ${exceptionDetails?.exception?.description ?? exceptionDetails?.text ?? result?.type}`);
    }
    return result.value;
  })();
  work.catch(() => {}); // the limit may win; the page's own error is then not the one reported
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
    for (const off of unsubscribe) off();
    if (browserContextId) await session.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
  }
}

// Without the global setup (a single file run directly), this process starts its own Chrome once and kills it on exit.
let processChrome;
async function sharedEndpoint() {
  if (process.env.VET_CHROME_WS) return process.env.VET_CHROME_WS;
  processChrome ??= launchChrome().then((chrome) => { chrome.unref(); return chrome; });
  return (await processChrome).wsEndpoint;
}

export async function dumpDom(url, { budget, timeout }) {
  assert.ok(process.env.QA_CHROME, 'Set QA_CHROME to the path of a Chromium or Chrome executable');
  const session = await connectCdp(await sharedEndpoint(), { timeout });
  try {
    return await pageDump(session, url, { budget, timeout });
  } finally {
    session.close();
  }
}
