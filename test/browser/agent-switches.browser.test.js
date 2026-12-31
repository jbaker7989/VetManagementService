// #58 MA-16 browser test: the real public/ code in headless Chromium with fetch stubbed. An admin sees a state and
// reason control per agent and saves a change; run buttons exist only for agents that are on; a draft from a disabled
// agent is marked in the review queue; with the kill switch on, no controls and no run buttons are shown.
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

async function page(t, harness) {
  assert.ok(process.env.QA_CHROME, "Set QA_CHROME to Chromium or Chrome");
  const assets = Object.fromEntries(await Promise.all(["index.html", "app.js", "paging.js", "agents.js", "history.js", "prescriptionHistory.js"].map(async (name) => [name, await readFile(new URL(`../../public/${name}`, import.meta.url), "utf8")])));
  const server = createServer((req, res) => {
    const name = req.url.slice(1);
    if (name.endsWith(".js")) { res.setHeader("Content-Type", "text/javascript"); return res.end(assets[name]); }
    if (name === "styles.css") { res.setHeader("Content-Type", "text/css"); return res.end("[hidden]{display:none!important}"); }
    res.setHeader("Content-Type", "text/html");
    res.end(assets["index.html"].replace('<script type="module" src="/app.js"></script>', `<script>${harness}</script><script type="module" src="/app.js"></script>`));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const profile = await mkdtemp(path.join(os.tmpdir(), "vet-agent-switches-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const { stdout } = await run(process.env.QA_CHROME, ["--headless", "--disable-gpu", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${profile}`,
    "--virtual-time-budget=8000", "--dump-dom", `http://127.0.0.1:${server.address().port}`], { timeout: 22000 });
  return stdout;
}

const harness = ({ killSwitch, pauseAvailable }) => `
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
  const agent = (id, displayName, state) => ({ id, displayName, triggers: ["visit.closed"], state, clinicState: state, cause: killSwitch ? "kill_switch" : state === "on" ? null : "clinic", enabled: !killSwitch && state === "on" });
  const killSwitch = ${JSON.stringify(killSwitch)};
  const pauseAvailable = ${JSON.stringify(pauseAvailable)};
  const agents = [agent("bill-draft", "Bill draft", "on"), agent("visit-summary", "Visit summary", "paused"), agent("triage", "Triage", "off"), agent("owner-reminder", "Owner reminder", "on")]
    .map((a) => killSwitch ? { ...a, state: "off" } : a);
  window.fetch = async (url, options = {}) => {
    if (options.method === "PUT" && url.startsWith("/api/agents/")) {
      document.body.dataset.put = url + " " + options.body;
      const body = JSON.parse(options.body);
      const changed = agents.find(({ id }) => id === url.split("/").pop());
      const previousState = changed.state;
      Object.assign(changed, agent(changed.id, changed.displayName, body.state));
      return reply({ ...changed, previousState });
    }
    if (url === "/api/me") return reply({ role: "admin", capabilities: {} });
    if (url === "/api/session") return reply({ sessionId: "s" });
    if (url === "/api/config") return reply({ mode: "production" });
    if (url === "/api/agents") return reply({ deployed: true, killSwitch, pauseAvailable, agents });
    if (url === "/api/agents/status") return reply({ available: true, providers: [] });
    if (url === "/api/rx/status") return reply({ enabled: false });
    if (url.startsWith("/api/patients")) return reply([{ id: "p-1", name: "Rex", species: "dog", ownerFirstName: "Sam" }]);
    if (url.startsWith("/api/visits")) return reply([{ id: "v-1", patientId: "p-1", status: "closed", reasonForVisit: "limping" }]);
    if (url.startsWith("/api/actions")) return reply([{ id: "a-1", summary: "Update visit (v-1)", source: "agent", agent: "visit-summary", disabledAgent: "paused", notes: ["from a disabled agent"],
      changes: [{ field: "visitSummary", before: null, after: "x", appended: false, highRisk: false }] }]);
    return reply([]);
  };
  // As an admin: choose "paused" with reason "incident" for the bill agent and save.
  let saved = false;
  const timer = setInterval(() => {
    const row = document.querySelector('[data-agent="bill-draft"]');
    const state = row?.querySelector("select.agent-state");
    if (!saved && state && !state.querySelector('option[value="paused"]').disabled) {
      saved = true;
      state.value = "paused";
      row.querySelector("select.agent-reason").value = "incident";
      row.querySelector("button.agent-save").click();
    }
    if (document.body.dataset.put) clearInterval(timer);
  }, 40);
  setTimeout(() => clearInterval(timer), 6000);
`;

test("Chromium (MA-16): admin state controls, run buttons only for on agents, and a disabled agent's draft is marked", { timeout: 40000 }, async (t) => {
  const dom = await page(t, harness({ killSwitch: false }));
  for (const id of ["bill-draft", "visit-summary", "triage", "owner-reminder"]) assert.match(dom, new RegExp(`data-agent="${id}"[\\s\\S]*?select[^>]*class="agent-state"`), id);
  assert.match(dom, /select[^>]*class="agent-reason"/);
  assert.match(dom, /data-put="\/api\/agents\/bill-draft \{&quot;state&quot;:&quot;paused&quot;,&quot;reason&quot;:&quot;incident&quot;\}"/, "the admin's change and reason were sent");
  assert.match(dom, /<button[^>]*>Re-run owner reminder draft<\/button>/, "an on agent can be run again");
  assert.doesNotMatch(dom, /<button[^>]*>Re-run (bill|visit summary|triage) draft<\/button>/, "paused and off agents have no run button");
  assert.match(dom, /Automatic · Visit summary draft · from a disabled agent/);
});

test("Chromium (MA-16): with the kill switch on, no state controls and no run buttons", { timeout: 40000 }, async (t) => {
  const dom = await page(t, harness({ killSwitch: true }));
  assert.match(dom, /All agents are stopped by the deployment kill switch/);
  assert.doesNotMatch(dom, /class="agent-state"/);
  assert.doesNotMatch(dom, /<button[^>]*>Re-run [a-z ]+ draft<\/button>/);
});

test("Chromium (#343 AC1): Pause is disabled while PostgreSQL activation is pending", { timeout: 40000 }, async (t) => {
  const dom = await page(t, harness({ killSwitch: false, pauseAvailable: false }));
  assert.match(dom, /Pause is available after the database rollout is activated/);
  assert.equal((dom.match(/<option value="paused" disabled="">/g) ?? []).length, 4);
  assert.doesNotMatch(dom, /data-put=/);
});
