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

async function runReviewFixture(t, harness, budget = 5000) {
  const browser = process.env.QA_CHROME;
  assert.ok(browser, "Set QA_CHROME to the path of a Chromium or Chrome executable");
  const profile = await mkdtemp(path.join(os.tmpdir(), "vet-review-browser-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const [html, script, paging, history] = await Promise.all([
    readFile(new URL("../../public/index.html", import.meta.url), "utf8"),
    readFile(new URL("../../public/app.js", import.meta.url), "utf8"),
    readFile(new URL("../../public/paging.js", import.meta.url), "utf8").catch(() => ""),
    readFile(new URL("../../public/history.js", import.meta.url), "utf8"),
  ]);
  const app = createServer((req, res) => {
    if (req.url === "/app.js") {
      res.setHeader("Content-Type", "text/javascript");
      return res.end(script);
    }
    if (req.url === "/history.js") {
      res.setHeader("Content-Type", "text/javascript");
      return res.end(history);
    }
    if (req.url === "/paging.js") {
      res.setHeader("Content-Type", "text/javascript");
      return res.end(paging);
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(html.replace('<script type="module" src="/app.js"></script>', harness + '<script type="module" src="/app.js"></script>'));
  }).listen(0, "127.0.0.1");
  await once(app, "listening");
  t.after(() => new Promise((resolve) => app.close(resolve)));
  const { stdout } = await run(browser, [
    "--headless", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--user-data-dir=${profile}`, `--virtual-time-budget=${budget}`, "--dump-dom", `http://127.0.0.1:${app.address().port}`,
  ], { timeout: 18000 });
  return stdout;
}

test("Chromium lets staff manually retry a failed integration approval", { timeout: 30000 }, async (t) => {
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
      if (attempts === 1 && button && !button.disabled && document.getElementById("reviewStatus").textContent.includes("could not be confirmed")) {
        outcome = "manual-retry";
        button.click();
      }
      if (attempts === 2 && !card && outcome === "manual-retry") {
        document.body.dataset.approvalQa = "passed";
        clearInterval(timer);
      }
    }, 50);
  </script>`;
  assert.match(await runReviewFixture(t, harness), /<body[^>]* data-approval-qa="passed"/);
});

for (const trigger of ["poll", "decision"]) {
  test(`Chromium recovers an expired review session discovered by ${trigger}`, { timeout: 30000 }, async (t) => {
    const harness = `<script>
      const trigger = ${JSON.stringify(trigger)};
      let expired = false;
      let renewals = 0;
      let freshReads = 0;
      let decided = false;
      let reviewedAgain = false;
      const posts = [];
      const integration = { id: "integration", summary: "Integration fixture", source: "integration", changes: [] };
      const old = { id: "old", summary: "Old browser fixture", changes: [] };
      const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
      const unavailable = () => reply({ error: "Session unavailable", code: "SESSION_UNAVAILABLE" }, 403);
      localStorage.setItem("vetAgentSessionId", "staff-old");
      window.fetch = async (url, options) => {
        if (url === "/api/session") {
          if (!expired) return reply({ sessionId: "staff-old" });
          renewals++;
          // Simulate a separate tab replacing the shared ID during renewal.
          localStorage.setItem("vetAgentSessionId", "other-tab-session");
          return reply({ sessionId: "staff-new" });
        }
        if (url === "/api/actions?sessionId=staff-old") return expired ? unavailable() : reply([old, integration]);
        if (url === "/api/actions?sessionId=staff-new") {
          freshReads++;
          return reply(decided ? [] : [integration]);
        }
        if (url === "/api/actions/integration/approve") {
          const {sessionId} = JSON.parse(options.body);
          posts.push(sessionId);
          if (sessionId === "staff-old") return unavailable();
          decided = true;
          return reply({ status: "approved" });
        }
        return reply([]);
      };
      const timer = setInterval(() => {
        const card = document.getElementById("pending-integration");
        if (!expired && card && document.getElementById("pending-old")) {
          expired = true;
          if (trigger === "decision") card.querySelector("[data-decision=approve]").click();
          return;
        }
        if (renewals === 1 && freshReads === 1 && card && !document.getElementById("pending-old")) {
          const count = trigger === "decision" ? 1 : 0;
          if (posts.length !== count || (count && posts[0] !== "staff-old")) return;
          if (localStorage.getItem("vetAgentSessionId") !== "other-tab-session") return;
          if (trigger === "poll") {
            document.body.dataset.approvalQa = "passed";
            clearInterval(timer);
          } else if (!reviewedAgain) {
            reviewedAgain = true;
            card.querySelector("[data-decision=approve]").click();
          }
        }
        if (trigger === "decision" && decided && !card && posts.join(",") === "staff-old,staff-new") {
          document.body.dataset.approvalQa = "passed";
          clearInterval(timer);
        }
      }, 40);
    </script>`;
    assert.match(await runReviewFixture(t, harness), /<body[^>]* data-approval-qa="passed"/);
  });
}

test("Chromium leaves generic denials alone and recovers after a failed renewal", { timeout: 30000 }, async (t) => {
  const harness = `<script>
    let sessions = 0;
    let reads = 0;
    let posts = 0;
    const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
    window.fetch = async (url) => {
      if (url === "/api/session") {
        sessions++;
        if (sessions === 1) return reply({ sessionId: "staff-old" });
        if (sessions === 2) return reply({ error: "Temporarily unavailable" }, 503);
        return reply({ sessionId: "staff-new" });
      }
      if (url.startsWith("/api/actions?")) {
        reads++;
        if (reads === 1) return reply({ error: "Request not allowed" }, 403);
        if (reads === 2) return reply({ code: "SESSION_UNAVAILABLE" }, 403);
        return reply([{ id: "live", summary: "Integration fixture", source: "integration", changes: [] }]);
      }
      if (url.startsWith("/api/actions/")) posts++;
      return reply([]);
    };
    let sawGeneric = false;
    let recoveredManually = false;
    const timer = setInterval(() => {
      const status = document.getElementById("reviewStatus").textContent;
      const retry = document.getElementById("retryReview");
      if (sessions === 1 && reads === 1 && !retry.hidden && status.includes("denied")) {
        sawGeneric = true;
        retry.click();
      }
      if (sawGeneric && sessions === 2 && !retry.hidden && !recoveredManually) {
        recoveredManually = true;
        retry.click();
      }
      if (recoveredManually && sessions === 3 && posts === 0 && document.getElementById("pending-live")) {
        document.body.dataset.approvalQa = "passed";
        clearInterval(timer);
      }
    }, 40);
  </script>`;
  assert.match(await runReviewFixture(t, harness), /<body[^>]* data-approval-qa="passed"/);
});

test("a completed decision invalidates an older pending-list response", { timeout: 30000 }, async (t) => {
  const harness = `<script>
    let reads = 0;
    let decisions = 0;
    let releaseOldList;
    let released = false;
    const action = { id: "race", summary: "Race fixture", source: "integration", changes: [] };
    const reply = (body) => new Response(JSON.stringify(body));
    window.fetch = async (url) => {
      if (url === "/api/session") return reply({ sessionId: "staff-race" });
      if (url.startsWith("/api/actions?")) {
        reads++;
        if (reads === 1) return reply([action]);
        if (reads === 2) return await new Promise((resolve) => { releaseOldList = resolve; });
        return reply([]);
      }
      if (url === "/api/actions/race/approve") {
        decisions++;
        return reply({ status: "approved" });
      }
      return reply([]);
    };
    let reappeared = false;
    const observer = new MutationObserver(() => {
      if (released && document.getElementById("pending-race")) reappeared = true;
    });
    observer.observe(document.getElementById("pendingActions"), { childList: true });
    const timer = setInterval(() => {
      const button = document.querySelector("#pending-race [data-decision=approve]");
      if (releaseOldList && button && decisions === 0) button.click();
      if (decisions === 1 && !button && !released) {
        released = true;
        releaseOldList(reply([action]));
      }
      if (released && reads >= 3 && !reappeared && !button && decisions === 1) {
        document.body.dataset.approvalQa = "passed";
        clearInterval(timer);
      }
    }, 40);
  </script>`;
  assert.match(await runReviewFixture(t, harness), /<body[^>]* data-approval-qa="passed"/);
});

test("a late upload preview cannot restore an expired session or expose confirmation", { timeout: 30000 }, async (t) => {
  const harness = `<script>
    let started = false;
    let expired = false;
    let releaseUpload;
    let confirmations = 0;
    const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
    window.fetch = async (url) => {
      if (url === "/api/session") return reply({ sessionId: expired ? "staff-new" : "staff-old" });
      if (url === "/api/actions?sessionId=staff-old") {
        return expired ? reply({ code: "SESSION_UNAVAILABLE" }, 403) : reply([]);
      }
      if (url === "/api/upload") return await new Promise((resolve) => { releaseUpload = resolve; });
      if (url === "/api/upload/confirm") confirmations++;
      return reply([]);
    };
    let released = false;
    const timer = setInterval(() => {
      if (!started) {
        started = true;
        const input = document.getElementById("fileInput");
        const files = new DataTransfer();
        files.items.add(new File(["name,species\\nQA Cat,cat"], "qa.csv"));
        input.files = files.files;
        input.dispatchEvent(new Event("change"));
      }
      if (releaseUpload) expired = true;
      if (expired && !released && localStorage.getItem("vetAgentSessionId") === "staff-new") {
        released = true;
        releaseUpload(new Response([
          JSON.stringify({ type: "session", sessionId: "staff-old" }),
          JSON.stringify({ type: "preview", pendingId: "old-preview", patients: [], created: 0, updated: 0, rejected: [] }),
          JSON.stringify({ type: "done" }),
        ].join("\\n") + "\\n"));
      }
      const uploadStatus = document.getElementById("uploadStatus").textContent;
      if (released && uploadStatus.includes("new preview") && document.getElementById("uploadActions").hidden &&
          localStorage.getItem("vetAgentSessionId") === "staff-new" && confirmations === 0) {
        document.body.dataset.approvalQa = "passed";
        clearInterval(timer);
      }
    }, 40);
  </script>`;
  assert.match(await runReviewFixture(t, harness), /<body[^>]* data-approval-qa="passed"/);
});

test("a rejected replacement session backs off without an immediate renewal loop", { timeout: 30000 }, async (t) => {
  const harness = `<script>
    let sessions = 0;
    let reads = 0;
    let decisions = 0;
    let unavailableAt;
    const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
    window.fetch = async (url) => {
      if (url === "/api/session") return reply({ sessionId: "staff-" + ++sessions });
      if (url.startsWith("/api/actions?")) {
        reads++;
        return reply({ code: "SESSION_UNAVAILABLE" }, 403);
      }
      if (url.startsWith("/api/actions/")) decisions++;
      return reply([]);
    };
    const timer = setInterval(() => {
      if (!document.getElementById("retryReview").hidden) unavailableAt ??= Date.now();
      if (unavailableAt && Date.now() - unavailableAt >= 2500 && sessions === 2 && reads === 2 && decisions === 0) {
        document.body.dataset.approvalQa = "passed";
        clearInterval(timer);
      }
    }, 50);
  </script>`;
  assert.match(await runReviewFixture(t, harness), /<body[^>]* data-approval-qa="passed"/);
});

// #16 follow-up: the API pages protected lists at 100 rows; the UI must show every existing record.
test("Chromium shows every patient across advertised API pages instead of the first 100", { timeout: 30000 }, async (t) => {
  const harness = `<script>
    const patients = Array.from({ length: 105 }, (_, i) => ({ id: "p-" + (i + 1), name: "Paged Pet " + (i + 1), species: "cat" }));
    const reply = (body, headers = {}) => new Response(JSON.stringify(body), { status: 200, headers });
    const pageOf = (url, rows) => {
      const offset = Number(new URL(url, location.href).searchParams.get("offset") ?? 0);
      const next = offset + 100 < rows.length ? { "X-Next-Offset": String(offset + 100) } : {};
      return reply(rows.slice(offset, offset + 100), { "X-Total-Count": String(rows.length), ...next });
    };
    window.fetch = async (url) => {
      if (url === "/api/session") return reply({ sessionId: "staff-qa" });
      if (url.startsWith("/api/patients")) return pageOf(url, patients);
      if (url.startsWith("/api/visits") || url.startsWith("/api/veterinarians") || url.startsWith("/api/actions")) return pageOf(url, []);
      return reply([]);
    };
    const timer = setInterval(() => {
      const rendered = document.querySelectorAll(".patient-row").length;
      if (rendered) {
        document.body.dataset.patientRows = String(rendered);
        document.body.dataset.lastPatient = document.querySelector('[data-patient-id="p-105"]') ? "present" : "missing";
        if (rendered === 105) clearInterval(timer);
      }
    }, 40);
  </script>`;
  const dom = await runReviewFixture(t, harness);
  assert.match(dom, /<body[^>]* data-patient-rows="105"/);
  assert.match(dom, /data-last-patient="present"/);
});

test("Chromium loads more than 100 real clinic patients through the paged API", { timeout: 45000 }, async (t) => {
  const browser = process.env.QA_CHROME;
  assert.ok(browser, "Set QA_CHROME to the path of a Chromium or Chrome executable");
  const profile = await mkdtemp(path.join(os.tmpdir(), "vet-paging-browser-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const clinic = await startTestApp({
    patients: Array.from({ length: 105 }, (_, i) => ({ id: `p-${String(i + 1).padStart(4, "0")}`, name: `Real Paged Pet ${i + 1}`, species: "cat" })),
  });
  t.after(() => clinic.close());
  const { stdout } = await run(browser, [
    "--headless", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--user-data-dir=${profile}`, "--virtual-time-budget=5000", "--dump-dom", clinic.url,
  ], { timeout: 18000 });
  assert.match(stdout, /Real Paged Pet 105</);
  assert.match(stdout, /Real Paged Pet 1</);
  assert.equal(stdout.match(/class="patient-row"/g)?.length, 105);
});
