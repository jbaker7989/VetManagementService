// #263 INTEGRATION: the real app (createApp over HTTP) serves tslog's browser build through its own static boundary,
// so the opt-in diagnostics module can load it under the app's CSP (`script-src 'self'`) with no bundler and no bare
// package specifier reaching the browser.
import test from "node:test";
import assert from "node:assert/strict";
import { startTestApp } from "./helpers/app.js";

const ENTRY = "/vendor/tslog/index.browser.js";
// Module specifiers of real import/export statements and dynamic imports; comments and strings that merely mention
// `from "tslog"` (tslog's own JSDoc and error hints) are not imports.
const importsOf = (source) => {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const statement = /^\s*(?:import|export)\b[^;'"]*?\bfrom\s*["']([^"']+)["']|^\s*import\s*["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/gm;
  return [...code.matchAll(statement)].map((m) => m[1] ?? m[2] ?? m[3]);
};

test("263 integration (AC5): the app serves the tslog browser build and every module it imports, as JavaScript under its CSP", async (t) => {
  const app = await startTestApp();
  t.after(() => app.close());
  const seen = new Set();
  const queue = [ENTRY];
  while (queue.length) {
    const path = queue.shift();
    if (seen.has(path)) continue;
    seen.add(path);
    const res = await fetch(app.url + path);
    assert.equal(res.status, 200, `${path} is served`);
    assert.match(res.headers.get("content-type") ?? "", /javascript/, `${path} is served as JavaScript`);
    assert.match(res.headers.get("content-security-policy") ?? "", /script-src 'self'/, `${path} carries the app's CSP`);
    for (const specifier of importsOf(await res.text())) {
      assert.match(specifier, /^\.\.?\//, `${path} imports ${specifier}, which a browser could not resolve`);
      const resolved = new URL(specifier, app.url + path);
      assert.ok(resolved.pathname.startsWith("/vendor/tslog/"), `${specifier} stays inside /vendor/tslog/`);
      queue.push(resolved.pathname);
    }
  }
  assert.ok(seen.size > 10, `the whole browser graph was crawled (${seen.size} modules)`);
  assert.equal((await fetch(app.url + "/vendor/tslog/")).status, 404, "no directory index");
});

test("263 integration (AC4/AC5): diagnostics.js is served and index.html does not load tslog by default", async (t) => {
  const app = await startTestApp();
  t.after(() => app.close());
  const res = await fetch(app.url + "/diagnostics.js");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /javascript/);
  const source = await res.text();
  assert.match(source, /import\(\s*["']\/vendor\/tslog\/index\.browser\.js["']\s*\)/, "tslog is imported dynamically, from the app's own path");
  assert.doesNotMatch(source, /from\s*["']tslog["']/, "no bare specifier");
  const html = await (await fetch(app.url + "/")).text();
  assert.doesNotMatch(html, /tslog|vendor/, "the default page does not reference tslog");
  const appJs = await (await fetch(app.url + "/app.js")).text();
  assert.match(appJs, /from ["']\.\/diagnostics\.js["']/, "the app wires the diagnostics module");
  assert.doesNotMatch(appJs, /vendor\/tslog/, "only diagnostics.js decides whether tslog loads");
});

test("263 integration (AC8): the served app traces session acquisition from the upload caller, before the upload request and around the shared request", async (t) => {
  const app = await startTestApp();
  t.after(() => app.close());
  const appJs = await (await fetch(app.url + "/app.js")).text();
  const body = /async function readStream\([\s\S]*?\n}\n/.exec(appJs)?.[0] ?? "";
  const order = ["session.acquire.start", "await ensureSession()", "session.acquire.error", "session.acquire.finish", "upload.request.start"].map((marker) => body.indexOf(marker));
  assert.ok(order.every((i) => i >= 0), `readStream traces every session phase (${order})`);
  assert.deepEqual([...order].sort((a, b) => a - b), order, "start, the wait, error/finish, then the upload request");
  assert.match(body, /joined:\s*sessionRequest !== undefined/, "the trace says whether it joined a request already in flight (startup or another caller)");
  const diagnostics = await (await fetch(app.url + "/diagnostics.js")).text();
  assert.match(diagnostics, /"session\.acquire\.start":\s*\["session\.acquire", "start", SOURCE\.ensureSession\]/);
  assert.match(diagnostics, /ensureSession: "public\/app\.js#ensureSession"/);
});
