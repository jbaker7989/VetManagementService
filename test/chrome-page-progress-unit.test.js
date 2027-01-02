// #262 unit: the browser page runner (test/helpers/chromePage.js pageDump) over a fake DevTools protocol, so the
// idle virtual-time stall can be forced: virtual time "runs", nothing is in flight, and Chrome never reports the
// budget spent. Synthetic pages only; no Chrome.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pageDump } from './helpers/chromePage.js';

const URL_ = 'http://127.0.0.1:9/page';
const DOM = '<!DOCTYPE html>\n<html><body data-qa="passed"></body></html>';

// A Chrome whose virtual time never spends its budget unless the scenario says so. scenario(chrome) runs once virtual
// time starts; chrome.signalDone() is what the page does when it reaches the test's done state.
function fakeChrome(scenario = () => {}) {
  const listeners = new Set();
  const calls = [];
  let dead = null;
  const emit = (message) => { for (const listener of [...listeners]) listener(message); };
  let crashed;
  const closed = new Promise((resolve) => { crashed = resolve; });
  const chrome = {
    calls,
    // Chrome exits: its pipe closes and every later command fails.
    crash() { dead = new Error('Chrome closed the DevTools pipe'); crashed(dead); },
    emit,
    count: (method) => calls.filter((c) => c.method === method).length,
    // The page calls the binding the runner installed (none installed: nothing the runner listens for).
    signalDone() {
      const binding = calls.find((c) => c.method === 'Runtime.addBinding')?.params?.name;
      emit({ sessionId: 'S1', method: 'Runtime.bindingCalled', params: { name: binding, payload: 'done', executionContextId: 1 } });
    },
    spendBudget() { emit({ sessionId: 'S1', method: 'Emulation.virtualTimeBudgetExpired', params: {} }); },
    cdp: {
      closed,
      onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      async send(method, params = {}, sessionId) {
        calls.push({ method, params, sessionId });
        if (dead) throw dead;
        if (method === 'Target.createTarget') return { targetId: 'T1' };
        if (method === 'Target.attachToTarget') return { sessionId: 'S1' };
        if (method === 'Page.navigate') { setImmediate(() => emit({ sessionId: 'S1', method: 'Page.frameStartedLoading', params: { frameId: 'T1' } })); return { frameId: 'T1' }; }
        if (method === 'Emulation.setVirtualTimePolicy') { setImmediate(() => scenario(chrome)); return {}; }
        if (method === 'Runtime.evaluate') {
          if (params.expression === 'Math.round(performance.now())') return { result: { type: 'number', value: 900 } };
          return { result: { type: 'string', value: params.expression.includes('readyState') ? JSON.stringify({ readyState: 'complete', virtualNowMs: 900, body: '<body>' }) : DOM } };
        }
        return {};
      },
    },
  };
  return chrome;
}

test('262 unit (AC1/AC2): a page that reaches its done state is read at once even though idle virtual time never spends its budget', async () => {
  const chrome = fakeChrome((c) => setTimeout(() => c.signalDone(), 20));
  const started = Date.now();
  const page = await pageDump(chrome.cdp, URL_, { budget: 15000, timeout: 1500, done: '[data-qa]' });
  assert.equal(page.finishedBy, 'done');
  assert.equal(page.dom, DOM);
  assert.ok(Date.now() - started < 1000, `read ${Date.now() - started} ms after start, not at the limit`);
  assert.equal(chrome.count('Page.navigate'), 1, 'one navigation, no retry');
  const addBinding = chrome.calls.findIndex((c) => c.method === 'Runtime.addBinding');
  const watcher = chrome.calls.findIndex((c) => c.method === 'Page.addScriptToEvaluateOnNewDocument');
  const navigate = chrome.calls.findIndex((c) => c.method === 'Page.navigate');
  assert.ok(addBinding >= 0 && watcher >= 0 && addBinding < navigate && watcher < navigate, 'done watcher installed before the page loads');
  assert.match(chrome.calls[watcher].params.source, /\[data-qa\]/);
});

test('262 unit (AC3): a stalled page with no done state fails once at its limit with an actionable report and no retry', async () => {
  const chrome = fakeChrome(); // virtual time runs, nothing in flight, budget never spent
  const started = Date.now();
  await assert.rejects(pageDump(chrome.cdp, URL_, { budget: 15000, timeout: 300, done: '[data-qa]' }), (error) => {
    assert.match(error.message, /did not finish http:\/\/127\.0\.0\.1:9\/page \(15000 ms virtual-time budget\) within 300 ms/);
    assert.match(error.message, /stopped while running virtual time; idle: no request in flight/);
    assert.match(error.message, /"virtualNowMs":900/);
    return true;
  });
  assert.ok(Date.now() - started >= 300, 'the limit is not shortened');
  assert.equal(chrome.count('Page.navigate'), 1, 'no retry');
});

test('262 unit (AC2): a genuinely pending request still holds the page until the page is done, then it is read', async () => {
  const chrome = fakeChrome((c) => {
    c.emit({ sessionId: 'S1', method: 'Network.requestWillBeSent', params: { requestId: 'r1', request: { method: 'GET', url: 'http://127.0.0.1:9/slow?s=secret' } } });
    setTimeout(() => {
      c.emit({ sessionId: 'S1', method: 'Network.loadingFinished', params: { requestId: 'r1' } });
      c.signalDone();
    }, 200);
  });
  const started = Date.now();
  const page = await pageDump(chrome.cdp, URL_, { budget: 15000, timeout: 1500, done: '[data-qa]' });
  assert.equal(page.finishedBy, 'done');
  assert.ok(Date.now() - started >= 200, 'not read before the pending request finished and the page was done');
});

test('262 unit (AC3): without a done state the page is still read when its budget is spent', async () => {
  const chrome = fakeChrome((c) => c.spendBudget());
  const page = await pageDump(chrome.cdp, URL_, { budget: 15000, timeout: 1500 });
  assert.equal(page.finishedBy, 'budget');
  assert.equal(page.dom, DOM);
  assert.equal(chrome.count('Runtime.addBinding'), 0, 'no watcher without a done state');
});

test('262 unit (AC3): a page spends its budget before it is done: it is read then, not held to the limit', async () => {
  const chrome = fakeChrome((c) => c.spendBudget());
  const page = await pageDump(chrome.cdp, URL_, { budget: 15000, timeout: 1500, done: '[data-qa]' });
  assert.equal(page.finishedBy, 'budget');
});

test('262 unit (AC3): the limit report says whether the page was idle or waiting on requests', async () => {
  const waiting = fakeChrome((c) => c.emit({ sessionId: 'S1', method: 'Network.requestWillBeSent', params: { requestId: 'r1', request: { method: 'POST', url: 'http://127.0.0.1:9/api/x?sessionId=secret' } } }));
  await assert.rejects(pageDump(waiting.cdp, URL_, { budget: 15000, timeout: 200, done: '[data-qa]' }), (error) => {
    assert.match(error.message, /waiting on requests still in flight: POST \/api\/x;/);
    assert.doesNotMatch(error.message, /secret/, 'query strings are not reported');
    return true;
  });
  const idle = fakeChrome();
  await assert.rejects(pageDump(idle.cdp, URL_, { budget: 15000, timeout: 200, done: '[data-qa]' }), /idle: no request in flight and the done state \[data-qa\] not reached/);
});

test('262 unit (AC3): Chrome exiting during the page is a prompt, bounded failure, not a wait for the limit', async () => {
  const chrome = fakeChrome((c) => setTimeout(() => c.crash(), 30));
  const started = Date.now();
  await assert.rejects(pageDump(chrome.cdp, URL_, { budget: 15000, timeout: 5000, done: '[data-qa]' }), /Chrome closed the DevTools pipe while running virtual time/);
  assert.ok(Date.now() - started < 1000, `failed after ${Date.now() - started} ms`);
  assert.equal(chrome.count('Page.navigate'), 1, 'no retry');
});

test('262 unit (AC3): a caller abort stops the page at once with its reason and the step', async () => {
  const chrome = fakeChrome();
  const controller = new AbortController();
  setTimeout(() => controller.abort(new Error('phase deadline')), 30);
  const started = Date.now();
  await assert.rejects(pageDump(chrome.cdp, URL_, { budget: 15000, timeout: 5000, done: '[data-qa]', signal: controller.signal }), /aborted while running virtual time: phase deadline/);
  assert.ok(Date.now() - started < 1000);
  await assert.rejects(pageDump(fakeChrome().cdp, URL_, { budget: 15000, timeout: 5000, signal: AbortSignal.abort(new Error('already')) }), /aborted while opening the page: already/);
});

test('262 unit (AC3): the failure is reported within the limit plus one bounded probe, even if the page never answers', async () => {
  const chrome = fakeChrome();
  const send = chrome.cdp.send;
  chrome.cdp.send = (method, params, sessionId) => (method === 'Runtime.evaluate' ? new Promise(() => {}) : send(method, params, sessionId));
  const started = Date.now();
  await assert.rejects(pageDump(chrome.cdp, URL_, { budget: 15000, timeout: 200, done: '[data-qa]' }), /no answer within 1000 ms \(renderer busy\)/);
  const spent = Date.now() - started;
  assert.ok(spent >= 200 && spent < 200 + 1000 + 300, `reported after ${spent} ms`);
});

test('262 unit (AC3): a DOM read that completes after the limit, while the page is probed, is still the limit failure', async () => {
  const chrome = fakeChrome((c) => setTimeout(() => c.signalDone(), 20));
  const send = chrome.cdp.send;
  chrome.cdp.send = (method, params, sessionId) => {
    if (method !== 'Runtime.evaluate') return send(method, params, sessionId);
    // The DOM read starts at about 20 ms and answers about 300 ms later, past the 200 ms limit; the probe started at the
    // limit answers at about 400 ms, inside its grace, so the late DOM read finishes first.
    const answerIn = params.expression.includes('readyState') ? 200 : params.expression.includes('outerHTML') ? 300 : 0;
    return new Promise((resolve) => setTimeout(resolve, answerIn)).then(() => send(method, params, sessionId));
  };
  await assert.rejects(pageDump(chrome.cdp, URL_, { budget: 15000, timeout: 200, done: '[data-qa]' }), /within 200 ms; stopped while reading the DOM/);
});
