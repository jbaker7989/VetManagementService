// #243 UNIT: the browser suite's runner and Chrome launcher configuration, and the page-dump protocol against a scripted
// DevTools peer. No Chrome is started here; the real launcher is covered by test/browser/chrome-launcher.browser.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { chromeLaunchArgs, createFrameDecoder, encodeClientFrame, pageDump } from './browser/chrome.js';

const root = new URL('../', import.meta.url);

// A scripted DevTools peer: answers each command and, after navigation, plays the events Chrome sends.
function scriptedChrome({ afterNavigate = ['frameStartedLoading', 'budgetExpired'], navigateError, evaluate } = {}) {
  const calls = [];
  const listeners = new Set();
  const emit = (method, params, sessionId = 'S1') => queueMicrotask(() => { for (const l of [...listeners]) l({ method, params, sessionId }); });
  const answers = {
    'Target.createBrowserContext': () => ({ browserContextId: 'C1' }),
    'Target.createTarget': () => ({ targetId: 'T1' }),
    'Target.attachToTarget': () => ({ sessionId: 'S1' }),
    'Page.navigate': () => {
      for (const step of afterNavigate) {
        if (step === 'frameStartedLoading') emit('Page.frameStartedLoading', { frameId: 'T1' });
        if (step === 'childFrame') emit('Page.frameStartedLoading', { frameId: 'F2' });
        if (step === 'budgetExpired') emit('Emulation.virtualTimeBudgetExpired', {});
        if (step === 'otherPageExpired') emit('Emulation.virtualTimeBudgetExpired', {}, 'S9');
        if (step === 'pendingFetch') { emit('Network.requestWillBeSent', { requestId: 'R1', request: { method: 'GET', url: 'http://127.0.0.1:1/api/slow' } }); emit('Network.requestWillBeSent', { requestId: 'R2', request: { method: 'GET', url: 'http://127.0.0.1:1/app.js' } }); emit('Network.loadingFinished', { requestId: 'R2' }); }
      }
      return navigateError ? { frameId: 'T1', errorText: navigateError } : { frameId: 'T1' };
    },
    'Runtime.evaluate': () => evaluate ?? { result: { type: 'string', value: '<!DOCTYPE html>\n<html><body data-ok="yes"></body></html>' } },
  };
  return {
    calls,
    onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async send(method, params = {}, sessionId) {
      calls.push({ method, params, sessionId });
      const answer = answers[method];
      if (typeof answer === 'function') { const value = answer(params); if (value instanceof Error) throw value; return value; }
      return {};
    },
  };
}

test('243 unit (AC2): test:browser runs the shared-Chrome global setup at default runner concurrency', async () => {
  const pkg = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
  const script = pkg.scripts['test:browser'];
  assert.match(script, /^node --test /);
  assert.match(script, /(^|\s)--test-global-setup=test\/browser\/global-setup\.js(\s|$)/, 'one Chrome per run is started by the global setup');
  assert.match(script, /\stest\/browser\/\*\.browser\.test\.js$/, 'still every browser file');
  assert.doesNotMatch(script, /--test-concurrency|--test-timeout|--test-retries|--retry/, 'no serialisation, raised runner timeout or retry stands in for the fix');
  const setup = await import('./browser/global-setup.js');
  assert.equal(typeof setup.globalSetup, 'function');
  assert.equal(typeof setup.globalTeardown, 'function');
});

test('243 unit (AC2): no browser test file starts Chrome itself; every page goes through dumpDom', async () => {
  const dir = new URL('test/browser/', root);
  const files = (await readdir(dir)).filter((name) => name.endsWith('.browser.test.js'));
  assert.ok(files.length >= 20, `expected the browser suite, found ${files.length} files`);
  const offenders = [];
  for (const name of files) {
    const source = await readFile(new URL(name, dir), 'utf8');
    if (/--dump-dom|--user-data-dir|execFile\(\s*process\.env\.QA_CHROME|\brun\(\s*(process\.env\.QA_CHROME|browser)\b/.test(source)) offenders.push(name);
  }
  assert.deepEqual(offenders, [], 'these files still start their own Chrome');
  const chromeUsers = [];
  for (const name of files) if (/QA_CHROME|dumpDom/.test(await readFile(new URL(name, dir), 'utf8'))) chromeUsers.push(name);
  for (const name of chromeUsers) {
    if (['chrome-launcher.browser.test.js', 'runner-e2e.browser.test.js'].includes(name)) continue;
    assert.match(await readFile(new URL(name, dir), 'utf8'), /from ["']\.\/chrome\.js["']/, `${name} uses the shared launcher`);
  }
});

test('243 unit (AC2/AC3): launch flags are headless, use an ephemeral DevTools port and the given profile, and never dump-dom', () => {
  const args = chromeLaunchArgs('/tmp/vet-chrome-profile-x');
  assert.ok(args.includes('--headless'));
  assert.ok(args.includes('--remote-debugging-port=0'), 'the OS picks the port, so parallel runs cannot collide');
  assert.ok(args.includes('--remote-debugging-pipe'), 'Chrome quits when its owner dies however it dies (the kernel closes the pipe), so an interrupted run leaves no Chrome');
  assert.ok(args.includes('--user-data-dir=/tmp/vet-chrome-profile-x'));
  assert.ok(args.includes('--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'), 'hermetic: only loopback resolves, so an internet fetch (index.html\'s Google Fonts) fails at once instead of holding virtual time');
  for (const flag of ['--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--disable-sync']) assert.ok(args.includes(flag), flag);
  for (const flag of ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows']) assert.ok(args.includes(flag), `${flag}: parallel pages are not deprioritised`);
  assert.equal(args.filter((a) => a.startsWith('--user-data-dir=')).length, 1);
  assert.ok(!args.some((a) => /dump-dom|virtual-time-budget/.test(a)), 'pages are driven over DevTools, not per launch');
  assert.equal(args.at(-1), 'about:blank');
});

test('243 unit (AC2): a page follows Chrome\'s dump sequence and its context is disposed', async () => {
  const chrome = scriptedChrome({ afterNavigate: ['childFrame', 'otherPageExpired', 'frameStartedLoading', 'budgetExpired'] });
  const dom = await pageDump(chrome, 'http://127.0.0.1:1/page', { budget: 8000, timeout: 22000 });
  assert.equal(dom, '<!DOCTYPE html>\n<html><body data-ok="yes"></body></html>');
  const methods = chrome.calls.map((c) => c.method);
  assert.deepEqual(methods, ['Target.createBrowserContext', 'Target.createTarget', 'Target.attachToTarget', 'Page.enable', 'Network.enable', 'Page.navigate', 'Emulation.setVirtualTimePolicy', 'Runtime.evaluate', 'Target.disposeBrowserContext']);
  const find = (m) => chrome.calls.find((c) => c.method === m);
  assert.deepEqual(find('Target.createTarget').params, { url: 'about:blank', browserContextId: 'C1' }, 'every page gets its own context');
  assert.deepEqual(find('Page.navigate').params, { url: 'http://127.0.0.1:1/page' });
  assert.equal(find('Page.navigate').sessionId, 'S1');
  assert.deepEqual(find('Emulation.setVirtualTimePolicy').params, { policy: 'pauseIfNetworkFetchesPending', budget: 8000 }, 'the budget starts when the main frame (not a child frame) starts loading');
  assert.equal(find('Runtime.evaluate').params.returnByValue, true);
  assert.match(find('Runtime.evaluate').params.expression, /XMLSerializer\(\)\.serializeToString\(document\.doctype\)/);
  assert.match(find('Runtime.evaluate').params.expression, /document\.documentElement\.outerHTML/);
  assert.deepEqual(find('Target.disposeBrowserContext').params, { browserContextId: 'C1' });
});

test('243 unit (AC3): a page that never spends its budget fails once at its limit with URL, budget and limit, without a retry', async () => {
  const chrome = scriptedChrome({ afterNavigate: ['frameStartedLoading', 'pendingFetch'] });
  const started = Date.now();
  await assert.rejects(pageDump(chrome, 'http://127.0.0.1:1/hung', { budget: 8000, timeout: 60 }), (error) => {
    assert.match(error.message, /http:\/\/127\.0\.0\.1:1\/hung/);
    assert.match(error.message, /8000 ms virtual-time budget/);
    assert.match(error.message, /60 ms/);
    assert.match(error.message, /stopped while running virtual time/, 'says which step the page was stuck at');
    assert.match(error.message, /requests still in flight: GET http:\/\/127\.0\.0\.1:1\/api\/slow;/, 'names the fetch that holds virtual time (finished ones are not listed)');
    assert.match(error.message, /page state: .*data-ok/s, 'says whether the stuck page still answers, and what it reports');
    return true;
  });
  assert.ok(Date.now() - started < 2000, 'fails at its own limit');
  const methods = chrome.calls.map((c) => c.method);
  assert.equal(methods.filter((m) => m === 'Page.navigate').length, 1, 'no retry');
  assert.equal(methods.filter((m) => m === 'Target.createBrowserContext').length, 1, 'no retry');
  assert.equal(methods.at(-1), 'Target.disposeBrowserContext', 'the hung page is closed');
});

test('243 unit (AC3): a Chrome error during a page is reported once and the context is still disposed', async () => {
  const navFail = scriptedChrome({ navigateError: 'net::ERR_CONNECTION_REFUSED', afterNavigate: [] });
  await assert.rejects(pageDump(navFail, 'http://127.0.0.1:1/', { budget: 5000, timeout: 5000 }), /ERR_CONNECTION_REFUSED.*http:\/\/127\.0\.0\.1:1\//);
  const neverStarts = scriptedChrome({ afterNavigate: [] });
  await assert.rejects(pageDump(neverStarts, 'http://127.0.0.1:1/z', { budget: 5000, timeout: 50 }), /stopped while loading the page/);
  assert.equal(navFail.calls.at(-1).method, 'Target.disposeBrowserContext');
  assert.equal(navFail.calls.filter((c) => c.method === 'Page.navigate').length, 1);

  const throws = scriptedChrome({ evaluate: { result: { type: 'object', subtype: 'error' }, exceptionDetails: { text: 'Uncaught', exception: { description: 'TypeError: boom' } } } });
  await assert.rejects(pageDump(throws, 'http://127.0.0.1:1/x', { budget: 5000, timeout: 5000 }), /could not be read.*TypeError: boom/);
  assert.equal(throws.calls.at(-1).method, 'Target.disposeBrowserContext');

  const gone = scriptedChrome();
  gone.send = async (method, params, sessionId) => { gone.calls.push({ method, params, sessionId }); if (method === 'Target.attachToTarget') throw new Error('Chrome closed the DevTools connection'); return method === 'Target.createBrowserContext' ? { browserContextId: 'C1' } : { targetId: 'T1' }; };
  await assert.rejects(pageDump(gone, 'http://127.0.0.1:1/y', { budget: 5000, timeout: 5000 }), /Chrome closed the DevTools connection/);
  assert.equal(gone.calls.at(-1).method, 'Target.disposeBrowserContext');
});

test('243 unit (AC3): a Chrome that never answers the page close cannot hold the test past its limit', async () => {
  const stuck = scriptedChrome();
  const send = stuck.send.bind(stuck);
  stuck.send = (method, params, sessionId) => (method === 'Target.disposeBrowserContext' ? (stuck.calls.push({ method, params, sessionId }), new Promise(() => {})) : send(method, params, sessionId));
  const started = Date.now();
  const dom = await pageDump(stuck, 'http://127.0.0.1:1/', { budget: 5000, timeout: 300 });
  assert.match(dom, /data-ok="yes"/);
  assert.ok(Date.now() - started < 2000, `closing waited ${Date.now() - started} ms`);
  assert.equal(stuck.calls.at(-1).method, 'Target.disposeBrowserContext');
});

// Server-to-client frames are unmasked; build them the way Chrome does.
function serverFrame(opcode, payload, fin = true) {
  const body = Buffer.from(payload);
  const head = body.length < 126 ? Buffer.from([(fin ? 0x80 : 0) | opcode, body.length])
    : body.length < 65536 ? Buffer.from([(fin ? 0x80 : 0) | opcode, 126, body.length >> 8, body.length & 255])
      : Buffer.concat([Buffer.from([(fin ? 0x80 : 0) | opcode, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(body.length)); return b; })()]);
  return Buffer.concat([head, body]);
}

test('243 unit (AC2): the DevTools WebSocket codec masks client frames and reassembles split, long and fragmented server frames', () => {
  for (const size of [0, 5, 125, 126, 65535, 65536, 200000]) {
    const text = 'x'.repeat(size);
    const frame = encodeClientFrame(text);
    assert.equal(frame[0], 0x81, 'final text frame');
    assert.equal(frame[1] & 0x80, 0x80, 'client frames are masked');
    const lengthBytes = size < 126 ? 0 : size < 65536 ? 2 : 8;
    const declared = size < 126 ? frame[1] & 0x7f : size < 65536 ? frame.readUInt16BE(2) : Number(frame.readBigUInt64BE(2));
    assert.equal(declared, size);
    const mask = frame.subarray(2 + lengthBytes, 6 + lengthBytes);
    const unmasked = Buffer.from(frame.subarray(6 + lengthBytes)).map((b, i) => b ^ mask[i % 4]);
    assert.equal(Buffer.from(unmasked).toString(), text);
  }
  const messages = []; const controls = [];
  const decode = createFrameDecoder({ message: (text) => messages.push(text), control: (opcode, payload) => controls.push([opcode, payload.toString()]) });
  const long = JSON.stringify({ id: 1, result: { value: 'y'.repeat(70000) } });
  const stream = Buffer.concat([serverFrame(1, '{"id":7}'), serverFrame(1, long), serverFrame(1, '{"a":', false), serverFrame(9, 'ping'), serverFrame(0, '1}', true), serverFrame(8, '')]);
  for (let i = 0; i < stream.length; i += 997) decode(stream.subarray(i, i + 997)); // arbitrary TCP chunking
  assert.deepEqual(messages, ['{"id":7}', long, '{"a":1}']);
  assert.deepEqual(controls, [[9, 'ping'], [8, '']]);
});
