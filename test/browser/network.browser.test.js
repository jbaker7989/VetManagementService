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

test("Chromium loads same-origin clinic data and protects it from another local origin", { timeout: 45000 }, async (t) => {
  const browser = process.env.QA_CHROME;
  assert.ok(browser, "Set QA_CHROME to the path of a Chromium or Chrome executable");
  const profile = await mkdtemp(path.join(os.tmpdir(), "vet-browser-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const clinic = await startTestApp({ patients: [{ id: "p-qa", name: "Browser QA Cat", species: "cat" }] });
  t.after(() => clinic.close());
  const differentOrigin = createServer((_req, res) => {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(`<!doctype html><p id="result">Pending</p><script>
      fetch(${JSON.stringify(clinic.url + "/api/patients")}, { headers: { "X-Requested-With": "vet-agent" } })
        .then(() => { document.querySelector("#result").textContent = "Unexpected access"; })
        .catch(() => { document.querySelector("#result").textContent = "Blocked"; });
    </script>`);
  }).listen(0, "127.0.0.1");
  await once(differentOrigin, "listening");
  t.after(() => new Promise((resolve) => differentOrigin.close(resolve)));

  async function load(url) {
    const { stdout } = await run(browser, [
      "--headless", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
      `--user-data-dir=${profile}`, "--virtual-time-budget=5000", "--dump-dom", url,
    ], { timeout: 18000 });
    return stdout;
  }
  assert.match(await load(clinic.url), /Browser QA Cat/);
  assert.match(await load(`http://127.0.0.1:${differentOrigin.address().port}`), /<p id="result">Blocked<\/p>/);
});

test("Chromium lets staff manually retry a failed integration approval", { timeout: 30000 }, async (t) => {
  const browser = process.env.QA_CHROME;
  assert.ok(browser, "Set QA_CHROME to the path of a Chromium or Chrome executable");
  const profile = await mkdtemp(path.join(os.tmpdir(), "vet-review-browser-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const [html, script] = await Promise.all([
    readFile(new URL("../../public/index.html", import.meta.url), "utf8"),
    readFile(new URL("../../public/app.js", import.meta.url), "utf8"),
  ]);
  const harness = `<script>
    let attempts = 0;
    let outcome = "waiting";
    window.fetch = async (url) => {
      const json = (value, status = 200) => new Response(JSON.stringify(value), { status });
      if (url === "/api/session") return json({ sessionId: "staff-qa" });
      if (url.startsWith("/api/actions?")) {
        return json(attempts >= 2 ? [] : [{ id: "qa-action", summary: "Review fixture", source: "integration", changes: [] }]);
      }
      if (url === "/api/actions/qa-action/approve") {
        attempts++;
        return attempts === 1 ? json({ error: "Temporary failure" }, 503) : json({ status: "approved" });
      }
      return json([]);
    };
    const timer = setInterval(() => {
      const card = document.getElementById("pending-qa-action");
      const button = card?.querySelector("[data-decision=approve]");
      if (attempts === 0 && button) button.click();
      if (attempts === 1 && button && !button.disabled && card.textContent.includes("Temporary failure")) {
        outcome = "manual-retry";
        button.click();
      }
      if (attempts === 2 && !card && outcome === "manual-retry") {
        document.body.dataset.approvalQa = "passed";
        clearInterval(timer);
      }
    }, 50);
  </script>`;
  const app = createServer((req, res) => {
    if (req.url === "/app.js") {
      res.setHeader("Content-Type", "text/javascript");
      return res.end(script);
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(html.replace('<script type="module" src="/app.js"></script>', harness + '<script type="module" src="/app.js"></script>'));
  }).listen(0, "127.0.0.1");
  await once(app, "listening");
  t.after(() => new Promise((resolve) => app.close(resolve)));
  const { stdout } = await run(browser, [
    "--headless", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--user-data-dir=${profile}`, "--virtual-time-budget=5000", "--dump-dom", `http://127.0.0.1:${app.address().port}`,
  ], { timeout: 18000 });
  assert.match(stdout, /<body[^>]* data-approval-qa="passed"/);
});
