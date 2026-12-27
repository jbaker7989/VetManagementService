// #185 HA-09 browser test (K3): the clinic page shows a non-blocking "assistant unavailable" banner while
// GET /api/agents/status reports available: false, and clears it when the provider is back. The page is the real
// public/ code with fetch stubbed; Chromium's virtual time runs the status poll.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const BANNER = "The assistant is unavailable right now. Automatic drafts will resume by themselves; everything else works as usual.";

async function dumpDom(t, url, budget = 40000) {
  const browser = process.env.QA_CHROME;
  assert.ok(browser, "Set QA_CHROME to the path of a Chromium or Chrome executable");
  const profile = await mkdtemp(path.join(os.tmpdir(), "vet-provider-banner-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const { stdout } = await run(browser, [
    "--headless", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--user-data-dir=${profile}`, `--virtual-time-budget=${budget}`, "--dump-dom", url,
  ], { timeout: 30000 });
  return stdout;
}

const visibleBanner = (dom) => {
  const match = dom.match(/<[^>]*id="providerBanner"[^>]*>([\s\S]*?)<\/div>/);
  if (!match) return null;
  return /\shidden(?:=""|\s|>)/.test(match[0].split(">")[0] + ">") ? null : match[1].trim();
};

// statuses: the available flag returned by each successive status call (the last one repeats).
async function stubbedPage(t, statuses) {
  const names = ["index.html", "app.js", "paging.js", "history.js", "prescriptionHistory.js", "agents.js"];
  const [html, ...scripts] = await Promise.all(names.map((name) => readFile(new URL(`../../public/${name}`, import.meta.url), "utf8")));
  const harness = `<script>
    const statuses = ${JSON.stringify(statuses)};
    let statusCalls = 0;
    window.fetch = async (url) => {
      if (url === "/api/config") return new Response(JSON.stringify({ mode: "production" }));
      if (url === "/api/me") return new Response(JSON.stringify({ role: "staff", capabilities: {} }));
      if (url === "/api/session") return new Response(JSON.stringify({ sessionId: "banner" }));
      if (url === "/api/agents/status") {
        const available = statuses[Math.min(statusCalls++, statuses.length - 1)];
        document.body.dataset.statusCalls = String(statusCalls);
        return new Response(JSON.stringify({ available, providers: [{ provider: "stub-a", state: available ? "closed" : "open", since: null }] }));
      }
      return new Response("[]");
    };
    // Records that the banner was shown at some point, for the "shows, then clears" case.
    document.addEventListener("DOMContentLoaded", () => {
      const banner = document.getElementById("providerBanner");
      if (banner) new MutationObserver(() => { if (!banner.hidden) document.body.dataset.bannerShown = "yes"; }).observe(banner, { attributes: true });
    });
  </script>`;
  const files = Object.fromEntries(names.slice(1).map((name, i) => [`/${name}`, scripts[i]]));
  const server = createServer((req, res) => {
    if (files[req.url] !== undefined) {
      res.setHeader("Content-Type", "text/javascript");
      return res.end(files[req.url]);
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(html.replace('<script type="module" src="/app.js"></script>', harness + '<script type="module" src="/app.js"></script>'));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test("Chromium: the unavailable banner shows while every provider is down", { timeout: 60000 }, async (t) => {
  const dom = await dumpDom(t, await stubbedPage(t, [false]));
  assert.equal(visibleBanner(dom), BANNER);
  assert.match(dom, /id="providerBanner"[^>]*role="status"/, "non-blocking: a status region, not a dialog");
  assert.doesNotMatch(dom, /id="providerBanner"[^>]*role="alertdialog"/);
});

test("Chromium: the banner shows, then clears when the provider comes back", { timeout: 60000 }, async (t) => {
  const dom = await dumpDom(t, await stubbedPage(t, [false, true]));
  assert.match(dom, /data-banner-shown="yes"/, "the banner was shown during the outage");
  assert.ok(Number(dom.match(/data-status-calls="(\d+)"/)?.[1]) >= 2, "the page polled the status again");
  assert.equal(visibleBanner(dom), null, "and is hidden once the status reports available");
  assert.match(dom, /id="providerBanner"/);
});

test("Chromium: no banner while providers serve", { timeout: 60000 }, async (t) => {
  const dom = await dumpDom(t, await stubbedPage(t, [true]), 8000);
  assert.match(dom, /id="providerBanner"/);
  assert.equal(visibleBanner(dom), null);
});
