import test from "node:test";
import assert from "node:assert/strict";
import { dumpDom } from "./chrome.js";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { startTestApp } from "../helpers/app.js";
import { buildDiff } from "../../lib/approvalGate.js";


test("Chromium approval card shows escaped bill line items, office charge and calculated total", { timeout: 30000 }, async (t) => {
  const existing = { costs: [{ item: "Old exam", type: "vet-fee", amount: 200 }], totalCost: 200 };
  const diff = buildDiff("upsert_visit", { costs: [
    { item: '<img src=x onerror="window.billXss=true">', type: "vet-fee", amount: 400 },
    { item: "Medication", type: "medication", amount: 150 },
    { item: "Untrusted office", type: "office-charge", amount: 999 },
  ] }, existing);
  // Keep clinical HTML in a JSON string, outside the HTML parser's script boundary.
  const action = JSON.stringify({ id: "bill-preview", ...diff }).replaceAll("<", "\\u003c");
  const harness = `<script>
    const action = ${action};
    window.fetch = async (url) => {
      const reply = (value) => new Response(JSON.stringify(value));
      if (url === "/api/session") return reply({ sessionId: "staff-bill" });
      if (url.startsWith("/api/actions?")) return reply([action]);
      return reply([]);
    };
    const timer = setInterval(() => {
      const card = document.getElementById("pending-bill-preview");
      if (!card) return;
      const before = card.querySelector(".before .cost-lines");
      const after = card.querySelector(".after .cost-lines");
      const total = [...card.querySelectorAll(".diff > tbody > tr")].find(row => row.querySelector("th")?.textContent.includes("totalCost"));
      if (before?.textContent.includes("Old exam") && before.textContent.includes("200.00") &&
          after?.textContent.includes('img src=x') && after.textContent.includes("vet-fee") &&
          after.textContent.includes("400.00") && after.textContent.includes("Medication") &&
          after.textContent.includes("150.00") && after.textContent.includes("Office charge") &&
          after.textContent.includes("40.00") && !after.textContent.includes("999.00") &&
          total?.querySelector(".calculated-badge")?.textContent.includes("calculated") &&
          total.querySelector(".before").textContent.includes("200.00") &&
          total.querySelector(".after").textContent.includes("590.00") &&
          card.textContent.includes("agent-supplied office charge replaced") &&
          !card.querySelector("img") && !window.billXss) {
        document.body.dataset.billPreview = "passed";
        clearInterval(timer);
      }
    }, 40);
  </script>`;
  const dom = await runReviewFixture(t, harness);
  assert.match(dom, /data-bill-preview="passed"/);
  assert.match(dom, /&lt;img src=x/);
});

test("Chromium highlights discounts with escaped reasons and gross bill summary", { timeout: 30000 }, async (t) => {
  const diff = buildDiff("upsert_visit", { costs: [
    { item: "Exam", type: "vet-fee", amount: 100 },
    { item: "Courtesy", type: "discount", amount: -20, reason: '<img src=x onerror="window.discountXss=true">' },
  ] });
  const action = JSON.stringify({ id: "discount-preview", ...diff }).replaceAll("<", "\\u003c");
  const dom = await runReviewFixture(t, `<script>
    const action = ${action};
    window.fetch = async (url) => new Response(JSON.stringify(url === "/api/session" ? { sessionId: "discount-staff" } : url.startsWith("/api/actions?") ? [action] : []));
    const timer = setInterval(() => {
      const after = document.querySelector("#pending-discount-preview .after");
      if (after?.querySelector(".discount-line")?.textContent.includes("img src=x") &&
          after.textContent.includes("Gross subtotal") && after.textContent.includes("110.00") &&
          after.textContent.includes("Discounts") && after.textContent.includes("-20.00") &&
          after.textContent.includes("Total") && after.textContent.includes("90.00") &&
          !after.querySelector("img") && !window.discountXss) {
        document.body.dataset.discountPreview = "passed";
        clearInterval(timer);
      }
    }, 40);
  </script>`);
  assert.match(dom, /data-discount-preview="passed"/);
  assert.match(dom, /&lt;img src=x/);
});

test("Chromium loads same-origin clinic data and protects it from another local origin", { timeout: 45000 }, async (t) => {
  const browser = process.env.QA_CHROME;
  assert.ok(browser, "Set QA_CHROME to the path of a Chromium or Chrome executable");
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
    const stdout = await dumpDom(url, { budget: 5000, timeout: 18000 });
    return stdout;
  }
  assert.match(await load(clinic.url), /Browser QA Cat/);
  assert.match(await load(`http://127.0.0.1:${differentOrigin.address().port}`), /<p id="result">Blocked<\/p>/);
});

// options: a budget (ms), or { budget, onDiagnostics, requests }. onDiagnostics gets the page's #263 budget-expiry
// report (test/browser/chrome.js); requests collects the paths the page fetched from this server.
async function runReviewFixture(t, harness, options = 5000) {
  const { budget = 5000, onDiagnostics, requests } = typeof options === "number" ? { budget: options } : options;
  const browser = process.env.QA_CHROME;
  assert.ok(browser, "Set QA_CHROME to the path of a Chromium or Chrome executable");
  const [html, script, paging, history, agents, diagnostics] = await Promise.all([
    readFile(new URL("../../public/index.html", import.meta.url), "utf8"),
    readFile(new URL("../../public/app.js", import.meta.url), "utf8"),
    readFile(new URL("../../public/paging.js", import.meta.url), "utf8").catch(() => ""),
    readFile(new URL("../../public/history.js", import.meta.url), "utf8"),
    readFile(new URL("../../public/agents.js", import.meta.url), "utf8"),
    readFile(new URL("../../public/diagnostics.js", import.meta.url), "utf8").catch(() => ""),
  ]);
  const app = createServer(async (req, res) => {
    requests?.push(req.url);
    if (req.url === "/diagnostics.js") {
      res.setHeader("Content-Type", "text/javascript");
      return res.end(diagnostics);
    }
    // #263: the app serves tslog's browser ESM build at /vendor/tslog/ (server.js); so does this fixture.
    if (req.url.startsWith("/vendor/tslog/") && /^[\w./-]+\.js$/.test(req.url) && !req.url.includes("..")) {
      try {
        const source = await readFile(new URL("../../node_modules/tslog/esm/" + req.url.slice("/vendor/tslog/".length), import.meta.url), "utf8");
        res.setHeader("Content-Type", "text/javascript");
        return res.end(source);
      } catch {
        res.statusCode = 404;
        return res.end();
      }
    }
    if (req.url === "/app.js") {
      res.setHeader("Content-Type", "text/javascript");
      return res.end(script);
    }
    if (req.url === "/history.js") {
      res.setHeader("Content-Type", "text/javascript");
      return res.end(history);
    }
    if (req.url === "/agents.js") {
      res.setHeader("Content-Type", "text/javascript");
      return res.end(agents);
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
  const stdout = await dumpDom(`http://127.0.0.1:${app.address().port}`, { budget, timeout: 18000, onDiagnostics });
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
  // #263: this fixture once spent its budget early (243 converge F2). It opts in to the upload diagnostics and records
  // what the page was doing when the budget ran out, so a failing suite run says which phase virtual time ran in.
  const harness = `<script>
    localStorage.setItem("vetDiagnostics", "upload");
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
  let report;
  const dom = await runReviewFixture(t, harness, { onDiagnostics: (r) => { report = r; t.diagnostic(`263 upload diagnostics ${JSON.stringify(r)}`); } });
  assert.match(dom, /<body[^>]* data-approval-qa="passed"/, `263 upload diagnostics: ${JSON.stringify(report)}`);
});

// #263 e2e: the opt-in upload-preview diagnostics in real Chrome under virtual time, read back through the harness's
// budget-expiry report. Synthetic values stand in for what must never be logged.
const DIAG_SECRETS = ["Rowan-Example-owner", "Rowan Example", "555-0167", "Secret Pip", "staff-diag-77", "name,species", "Checking"];
const UPLOAD_PHASES = ["file.read.start", "file.read.finish", "session.acquire.start", "session.acquire.finish", "upload.request.start", "upload.response", "upload.stream.start",
  "upload.stream.event", "upload.stream.event", "upload.stream.event", "upload.stream.event", "upload.stream.finish",
  "preview.render.start", "preview.render.finish"];

// sessionReply (#263 AC8): a function of the 1-based /api/session call count; call 1 is the page's own start-up request.
function uploadHarness({ optIn = true, beforeUpload = "", uploadReply, sessionReply = '() => reply({ sessionId: "staff-diag-77" })' }) {
  return `<script>
    ${optIn ? 'localStorage.setItem("vetDiagnostics", "upload");' : ""}
    ${beforeUpload}
    const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
    let sessionCalls = 0;
    window.fetch = async (url) => {
      if (url === "/api/session") return (${sessionReply})(++sessionCalls);
      if (url === "/api/upload") return (${uploadReply})();
      return reply([]);
    };
    let started = false;
    const timer = setInterval(() => {
      if (started) return;
      started = true;
      const files = new DataTransfer();
      files.items.add(new File(["name,species,owner\\nSecret Pip,cat,Rowan Example 555-0167"], "Rowan-Example-owner.csv"));
      const input = document.getElementById("fileInput");
      input.files = files.files;
      input.dispatchEvent(new Event("change"));
      clearInterval(timer);
    }, 40);
  </script>`;
}

const PREVIEW_STREAM = `() => new Response([
  JSON.stringify({ type: "session", sessionId: "staff-diag-77" }),
  JSON.stringify({ type: "text", delta: "Checking Secret Pip" }),
  JSON.stringify({ type: "preview", pendingId: "diag-preview", created: 1, updated: 0, rejected: [],
    patients: [{ row: 1, action: "created", name: "Secret Pip", changes: [{ field: "owner", before: null, after: "Rowan Example 555-0167" }] }] }),
  JSON.stringify({ type: "done" }),
].join("\\n") + "\\n")`;

async function uploadDiagnostics(t, harness, requests) {
  let report;
  const dom = await runReviewFixture(t, harness, { onDiagnostics: (r) => { report = r; t.diagnostic(`263 report ${JSON.stringify(r)}`); }, requests });
  assert.ok(report, "the harness reported the page's diagnostics when its budget ran out");
  return { dom, report };
}

test("263 e2e (AC1/AC3/AC4): an opted-in upload logs every phase in order with timing and no sensitive values", { timeout: 30000 }, async (t) => {
  const { dom, report } = await uploadDiagnostics(t, uploadHarness({ uploadReply: PREVIEW_STREAM }));
  assert.match(dom, /Preview: 1 created, 0 updated, 0 rejected/, "the upload itself still works");
  assert.equal(report.outcome, "budget-expired");
  assert.equal(report.budgetMs, 5000);
  const events = report.pageEvents;
  assert.deepEqual(events.map((e) => e.phase), UPLOAD_PHASES, JSON.stringify(events));
  assert.deepEqual(events.map((e) => e.seq), events.map((_, i) => i + 1));
  assert.ok(events.every((e) => e.flow === "upload" && e.run === 1));
  for (let i = 1; i < events.length; i++) {
    assert.ok(events[i].atMs >= events[i - 1].atMs, `page clock never goes back (${events[i].phase})`);
    assert.ok(Math.abs(events[i].sinceStartMs - (events[i].atMs - events[0].atMs)) < 0.2, "sinceStartMs is measured from file.read.start");
    assert.ok(Math.abs(events[i].sincePrevMs - (events[i].atMs - events[i - 1].atMs)) < 0.2, "sincePrevMs is measured from the previous phase");
  }
  const byteCount = new TextEncoder().encode("name,species,owner\nSecret Pip,cat,Rowan Example 555-0167").length;
  assert.equal(events[0].bytes, byteCount, "file read start carries the byte count only");
  assert.equal(events[1].bytes, byteCount);
  assert.deepEqual([events[5].httpStatus, events[5].ok], [200, true]);
  assert.deepEqual([events[2].joined, events[3].status, events[3].changed], [false, "success", false], "AC8: the upload's own session request finished before the upload request");
  assert.deepEqual(events.filter((e) => e.phase === "upload.stream.event").map((e) => e.eventType), ["session", "text", "preview", "done"]);
  assert.deepEqual([events[11].events, events[12].rows, events[12].rejected, events[13].rows], [4, 1, 0, 1]);
  assert.ok(report.virtualNowMs >= events.at(-1).atMs, "the budget ran out after the last phase");
  // AC7: status, location and duration for every phase, and nothing left pending.
  const source = { "session.acquire": "public/app.js#ensureSession", "file.read": "public/app.js#handleFile", "upload.request": "public/app.js#readStream", "upload.stream": "public/app.js#readStream", "preview.render": "public/app.js#showPreview" };
  assert.deepEqual(events.map((e) => [e.span, e.status]), [["file.read", "start"], ["file.read", "success"], ["session.acquire", "start"], ["session.acquire", "success"], ["upload.request", "start"], ["upload.request", "success"],
    ["upload.stream", "start"], ["upload.stream", "event"], ["upload.stream", "event"], ["upload.stream", "event"], ["upload.stream", "event"], ["upload.stream", "success"],
    ["preview.render", "start"], ["preview.render", "success"]]);
  assert.ok(events.every((e) => e.source === source[e.span]), "each phase names the app function that logged it");
  for (const end of events.filter((e) => e.status === "success")) {
    const start = events.find((e) => e.span === end.span && e.status === "start");
    assert.ok(Math.abs(end.durationMs - (end.atMs - start.atMs)) < 0.2, `${end.phase} durationMs is measured from its own start`);
  }
  assert.deepEqual(report.pagePending, [], "every span finished");
  assert.deepEqual(report.harnessPhases.map((p) => [p.phase, p.status, p.source]), ["page.open", "page.load", "virtual-time.run", "dom.read"].map((phase) => [phase, "success", "test/browser/chrome.js#pageDump"]));
  const logged = JSON.stringify(report);
  for (const secret of DIAG_SECRETS) assert.ok(!logged.includes(secret), `${secret} is not in the diagnostics`);
});

test("263 e2e (AC6): a failed file read logs file.read.error with its name only, and a broken or refused response logs its error", { timeout: 45000 }, async (t) => {
  const failedRead = await uploadDiagnostics(t, uploadHarness({
    beforeUpload: 'File.prototype.text = function () { return Promise.reject(new DOMException("Secret Pip could not be read", "NotReadableError")); };',
    uploadReply: PREVIEW_STREAM,
  }));
  assert.deepEqual(failedRead.report.pageEvents.map((e) => [e.phase, e.errorName]), [["file.read.start", undefined], ["file.read.error", "NotReadableError"]],
    "nothing is uploaded after a failed read");
  const readError = failedRead.report.pageEvents.at(-1);
  assert.deepEqual([readError.span, readError.status, readError.source], ["file.read", "fail", "public/app.js#handleFile"]);
  assert.ok(Number.isFinite(readError.durationMs));
  assert.match(readError.callsite, /^handleFile@app\.js:\d+:\d+$/, "AC7: the error names the app function and line that logged it");
  assert.ok(Array.isArray(readError.errorStack), "a sanitized stack (code locations only)");
  assert.deepEqual(failedRead.report.pagePending, []);

  const brokenStream = await uploadDiagnostics(t, uploadHarness({ uploadReply: `() => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(JSON.stringify({ type: "session", sessionId: "staff-diag-77" }) + "\\n"));
      setTimeout(() => controller.error(new TypeError("Secret Pip stream broke")), 50);
    },
  }))` }));
  assert.deepEqual(brokenStream.report.pageEvents.map((e) => e.phase).slice(-3), ["upload.stream.start", "upload.stream.event", "upload.stream.error"]);
  assert.equal(brokenStream.report.pageEvents.at(-1).errorName, "TypeError");
  assert.deepEqual([brokenStream.report.pageEvents.at(-1).status, brokenStream.report.pageEvents.at(-1).source], ["fail", "public/app.js#readStream"]);
  assert.match(brokenStream.report.pageEvents.at(-1).callsite, /^readStream@app\.js:\d+:\d+$/);
  assert.match(brokenStream.dom, /Upload failed/, "the upload still fails as before");

  const refused = await uploadDiagnostics(t, uploadHarness({ uploadReply: `() => reply({ error: "Secret Pip refused" }, 500)` }));
  assert.deepEqual(refused.report.pageEvents.map((e) => e.phase), ["file.read.start", "file.read.finish", "session.acquire.start", "session.acquire.finish", "upload.request.start", "upload.response"]);
  assert.deepEqual([refused.report.pageEvents.at(-1).status, refused.report.pageEvents.at(-1).ok], ["fail", false]);
  assert.equal(refused.report.pageEvents.at(-1).httpStatus, 500);
  for (const run of [failedRead, brokenStream, refused]) {
    const logged = JSON.stringify(run.report);
    for (const secret of [...DIAG_SECRETS, "could not be read", "stream broke", "refused"]) assert.ok(!logged.includes(secret), `${secret} is not in the diagnostics`);
  }
});

test("263 e2e (AC7): an upload response that never arrives is reported pending at readStream when the budget runs out", { timeout: 30000 }, async (t) => {
  // A mocked fetch is a JS promise, not a network fetch, so virtual time keeps running while it is outstanding.
  const { report } = await uploadDiagnostics(t, uploadHarness({ uploadReply: "() => new Promise(() => {})" }));
  assert.equal(report.outcome, "budget-expired");
  assert.deepEqual(report.pageEvents.map((e) => [e.phase, e.status]), [["file.read.start", "start"], ["file.read.finish", "success"], ["session.acquire.start", "start"], ["session.acquire.finish", "success"], ["upload.request.start", "start"]]);
  assert.equal(report.pagePending.length, 1);
  const [pending] = report.pagePending;
  assert.deepEqual([pending.phase, pending.span, pending.status, pending.source], ["upload.request.pending", "upload.request", "pending", "public/app.js#readStream"]);
  assert.ok(pending.elapsedMs > 4000, `virtual time ran ${pending.elapsedMs} ms inside the pending request`);
  assert.deepEqual(report.inFlight, [], "nothing was on the network, so nothing paused virtual time");
  for (const secret of DIAG_SECRETS) assert.ok(!JSON.stringify(report).includes(secret), `${secret} is not in the diagnostics`);
});

test("263 e2e (AC8): a session renewal that started at page start-up and never answers is reported pending before the upload request", { timeout: 30000 }, async (t) => {
  // Every /api/session call hangs, so the page's start-up request is still in flight when the upload joins it.
  const { dom, report } = await uploadDiagnostics(t, uploadHarness({ uploadReply: PREVIEW_STREAM, sessionReply: "() => new Promise(() => {})" }));
  assert.deepEqual(report.pageEvents.map((e) => [e.phase, e.status]), [["file.read.start", "start"], ["file.read.finish", "success"], ["session.acquire.start", "start"]],
    "the upload request never started");
  assert.equal(report.pageEvents.at(-1).joined, true, "the upload waited on the shared start-up request");
  assert.equal(report.pagePending.length, 1);
  const [pending] = report.pagePending;
  assert.deepEqual([pending.phase, pending.status, pending.source], ["session.acquire.pending", "pending", "public/app.js#ensureSession"]);
  assert.ok(pending.elapsedMs > 4000, `virtual time ran ${pending.elapsedMs} ms while the upload waited for its session`);
  assert.deepEqual(report.inFlight, [], "a mocked session request is not a network fetch, so nothing paused virtual time");
  assert.doesNotMatch(dom, /Preview:/);
  const logged = JSON.stringify(report);
  for (const secret of [...DIAG_SECRETS, "/api/session", "Rowan-Example-owner.csv"]) assert.ok(!logged.includes(secret), `${secret} is not in the diagnostics`);
});

test("263 e2e (AC8): a session renewal started by the upload that fails or hangs is reported fail or pending before the upload request", { timeout: 45000 }, async (t) => {
  // Call 1 (start-up) succeeds; the upload's own renewal is then refused, or never answers.
  const refused = await uploadDiagnostics(t, uploadHarness({ uploadReply: PREVIEW_STREAM,
    sessionReply: '(n) => n === 1 ? reply({ sessionId: "staff-diag-77" }) : reply({ error: "staff-diag-77 Rowan Example refused" }, 503)' }));
  const events = refused.report.pageEvents;
  assert.deepEqual(events.map((e) => [e.phase, e.status]), [["file.read.start", "start"], ["file.read.finish", "success"], ["session.acquire.start", "start"], ["session.acquire.error", "fail"]],
    "the failure is recorded and the upload request never started");
  const failed = events.at(-1);
  assert.deepEqual([events[2].joined, failed.source, failed.errorName], [false, "public/app.js#ensureSession", "Error"]);
  assert.ok(Number.isFinite(failed.durationMs));
  assert.match(failed.callsite, /^readStream@app\.js:\d+:\d+$/, "the upload caller that waited on the session");
  assert.ok(failed.errorStack.length > 0 && failed.errorStack.every((frame) => /^[\w$.<>()]+@(?:app\.js|\(page\)|\(other\)):\d+:\d+$/.test(frame)), `sanitized code locations only: ${JSON.stringify(failed.errorStack)}`);
  assert.deepEqual(refused.report.pagePending, []);
  assert.match(refused.dom, /Upload failed/, "the upload still fails as before");

  const hung = await uploadDiagnostics(t, uploadHarness({ uploadReply: PREVIEW_STREAM,
    sessionReply: '(n) => n === 1 ? reply({ sessionId: "staff-diag-77" }) : new Promise(() => {})' }));
  assert.deepEqual(hung.report.pageEvents.map((e) => e.phase).slice(-1), ["session.acquire.start"]);
  assert.equal(hung.report.pageEvents.at(-1).joined, false, "the upload started this renewal itself");
  assert.deepEqual(hung.report.pagePending.map((p) => [p.phase, p.source]), [["session.acquire.pending", "public/app.js#ensureSession"]]);
  for (const run of [refused, hung]) {
    const logged = JSON.stringify(run.report);
    for (const secret of [...DIAG_SECRETS, "refused", "/api/session"]) assert.ok(!logged.includes(secret), `${secret} is not in the diagnostics`);
  }
});

test("263 e2e (AC4): without opt-in the upload works, tslog is never requested and the page records no diagnostics", { timeout: 30000 }, async (t) => {
  const requests = [];
  const { dom, report } = await uploadDiagnostics(t, uploadHarness({ optIn: false, uploadReply: PREVIEW_STREAM }), requests);
  assert.match(dom, /Preview: 1 created, 0 updated, 0 rejected/);
  assert.equal(report.pageEvents, null, "no diagnostics on the page");
  assert.deepEqual(requests.filter((url) => url.startsWith("/vendor/")), [], "tslog is not loaded");
  assert.ok(requests.includes("/app.js"));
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
  const clinic = await startTestApp({
    patients: Array.from({ length: 105 }, (_, i) => ({ id: `p-${String(i + 1).padStart(4, "0")}`, name: `Real Paged Pet ${i + 1}`, species: "cat" })),
  });
  t.after(() => clinic.close());
  const stdout = await dumpDom(clinic.url, { budget: 5000, timeout: 18000 });
  assert.match(stdout, /Real Paged Pet 105</);
  assert.match(stdout, /Real Paged Pet 1</);
  assert.equal(stdout.match(/class="patient-row"/g)?.length, 105);
});
