// #57 MA-15 browser test: the clinic page, as staff see it, with a visit whose bill draft failed after three attempts
// and whose summary is waiting for review. The page is the real public/ code with fetch stubbed (synthetic data);
// Chromium dumps the DOM once the page has rendered.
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

async function dumpDom(t, url, budget = 20000) {
  const browser = process.env.QA_CHROME;
  assert.ok(browser, "Set QA_CHROME to the path of a Chromium or Chrome executable");
  const profile = await mkdtemp(path.join(os.tmpdir(), "vet-ma15-drafts-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const { stdout } = await run(browser, [
    "--headless", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--user-data-dir=${profile}`, `--virtual-time-budget=${budget}`, "--dump-dom", url,
  ], { timeout: 30000 });
  return stdout;
}

const ROUTES = {
  "/api/config": { mode: "production" },
  "/api/me": { role: "staff", capabilities: {} },
  "/api/session": { sessionId: "desk" },
  "/api/agents/status": { available: true, providers: [] },
  "/api/patients": [{ id: "p-1", name: "Rex", species: "dog", ownerFirstName: "Sam" }],
  "/api/visits": [{ id: "v-1", patientId: "p-1", status: "closed", reasonForVisit: "limping" }],
  "/api/agents": { deployed: true, killSwitch: false, agents: [ // the merged #58 shape
    { id: "bill-draft", displayName: "Bill draft", triggers: ["visit.closed"], state: "on", clinicState: "on", cause: null, enabled: true },
    { id: "visit-summary", displayName: "Visit summary", triggers: ["visit.closed"], state: "on", clinicState: "on", cause: null, enabled: true },
    { id: "owner-reminder", displayName: "Owner reminder", triggers: ["followup.scheduled"], state: "off", clinicState: "off", cause: "clinic", enabled: false },
  ] },
  "/api/visits/v-1/agent-runs": [
    { id: "j1", agentId: "bill-draft", event: "visit.closed", status: "failed", attempts: 3, queuedAt: "2026-12-26T10:00:00.000Z" },
    { id: "j2", agentId: "visit-summary", event: "visit.closed", status: "drafted", attempts: 1, queuedAt: "2026-12-26T10:00:00.001Z" },
    { id: "j3", agentId: "owner-reminder", event: "followup.scheduled", status: "skipped", reason: "agent_off", attempts: 0, queuedAt: "2026-12-26T10:00:00.002Z" },
  ],
  "/api/actions?sessionId=desk": [{ id: "a1", tool: "upsert_visit", source: "agent", agent: "visit-summary", event: "visit.closed", notes: [], summary: "Update visit v-1", changes: [] }],
};

async function stubbedPage(t) {
  const names = ["index.html", "app.js", "paging.js", "history.js", "agents.js", "prescriptionHistory.js"];
  const [html, ...scripts] = await Promise.all(names.map((name) => readFile(new URL(`../../public/${name}`, import.meta.url), "utf8")));
  const harness = `<script>
    const routes = ${JSON.stringify(ROUTES)};
    window.fetch = async (url) => new Response(JSON.stringify(routes[url] ?? []), { headers: { "Content-Type": "application/json" } });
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

const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");

test("Chromium: a failed draft reads 'draft failed — re-run' on the visit, with a Re-run button per enabled agent and the event on the review card (#57)", { timeout: 60000 }, async (t) => {
  const dom = await dumpDom(t, await stubbedPage(t));
  const drafts = dom.match(/<details class="visit-drafts"[\s\S]*?<\/details>/)?.[0];
  assert.ok(drafts, "the visit's drafts panel is rendered");
  assert.match(text(drafts.match(/<summary>[\s\S]*?<\/summary>/)[0]), /Drafts and summary · v-1 · draft failed — re-run/, "seen without opening the panel");
  assert.match(text(drafts), /Bill: draft failed — re-run · Visit summary: ready in the review queue · Owner reminder: not run — switched off/);
  assert.deepEqual([...drafts.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]), ["Re-run bill draft", "Re-run visit summary draft"], "no button for the switched-off agent");
  assert.match(text(dom), /Automatic · Visit summary draft \(visit closed\)/);
});
