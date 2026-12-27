// #190 SEC-03a browser tests (AC6): the clinic page shows a persistent development-mode banner when the server says
// development, and none in production or when the mode cannot be read.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { startTestApp } from "../helpers/app.js";

const run = promisify(execFile);
const BANNER = "Development mode: not for real clinic data";

async function dumpDom(t, url, budget = 5000) {
  const browser = process.env.QA_CHROME;
  assert.ok(browser, "Set QA_CHROME to the path of a Chromium or Chrome executable");
  const profile = await mkdtemp(path.join(os.tmpdir(), "vet-dev-banner-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const { stdout } = await run(browser, [
    "--headless", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--user-data-dir=${profile}`, `--virtual-time-budget=${budget}`, "--dump-dom", url,
  ], { timeout: 18000 });
  return stdout;
}

// The visible banner element, or null when it is absent or hidden.
const visibleBanner = (dom) => {
  const match = dom.match(/<[^>]*id="devModeBanner"[^>]*>([\s\S]*?)<\/div>/);
  if (!match) return null;
  return /\shidden(?:=""|\s|>)/.test(match[0].split(">")[0] + ">") ? null : match[1].trim();
};

test("Chromium: the real development app shows the persistent development-mode banner", { timeout: 45000 }, async (t) => {
  const clinic = await startTestApp({ env: { VET_MODE: "development" }, patients: [{ id: "p-dev", name: "Banner Cat", species: "cat" }] });
  t.after(() => clinic.close());
  const dom = await dumpDom(t, clinic.url);
  assert.match(dom, /Banner Cat/, "the page finished loading clinic data");
  assert.equal(visibleBanner(dom), BANNER);
  assert.match(dom, /id="devModeBanner"[^>]*role="status"/);
});

async function stubbedPage(t, config) {
  const [html, script, paging, history, agents, prescriptionHistory] = await Promise.all(["index.html", "app.js", "paging.js", "history.js", "agents.js", "prescriptionHistory.js"]
    .map((name) => readFile(new URL(`../../public/${name}`, import.meta.url), "utf8")));
  const harness = `<script>
    window.fetch = async (url) => {
      if (url === "/api/config") return ${config === null ? 'new Response("{}", { status: 503 })' : `new Response(${JSON.stringify(JSON.stringify(config))})`};
      if (url === "/api/session") return new Response(JSON.stringify({ sessionId: "banner" }));
      return new Response("[]");
    };
  </script>`;
  const scripts = { "/app.js": script, "/paging.js": paging, "/history.js": history, "/agents.js": agents, "/prescriptionHistory.js": prescriptionHistory };
  const server = createServer((req, res) => {
    if (scripts[req.url] !== undefined) {
      res.setHeader("Content-Type", "text/javascript");
      return res.end(scripts[req.url]);
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(html.replace('<script type="module" src="/app.js"></script>', harness + '<script type="module" src="/app.js"></script>'));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

for (const [label, config] of [["production", { mode: "production" }], ["an unreadable mode", null]]) {
  test(`Chromium: no development banner for ${label}`, { timeout: 45000 }, async (t) => {
    const dom = await dumpDom(t, await stubbedPage(t, config));
    assert.match(dom, /id="devModeBanner"/, "the banner element exists but stays hidden");
    assert.equal(visibleBanner(dom), null);
  });
}

test("Chromium: the stubbed development mode banner stays visible after the page has settled", { timeout: 45000 }, async (t) => {
  const dom = await dumpDom(t, await stubbedPage(t, { mode: "development" }), 8000);
  assert.equal(visibleBanner(dom), BANNER);
});
