// MA-15/16: automatic drafts in the staff UI. All record and agent text enters the DOM as text, never as HTML.
const HEADERS = { "X-Requested-With": "vet-agent" };
// #57: a failed draft tells staff what to do; a switched-off agent's event is shown as kept but not run.
// #58 MA-16: a paused agent's event is held; one stopped by the deployment kill switch says so.
const STATUS = { held: "paused, waiting", queued: "waiting to start", running: "being written", drafted: "ready in the review queue", failed: "draft failed — re-run", skipped: "not run", deferred: "waiting for the assistant" };
const SKIPPED = { agent_off: "not run — switched off", kill_switch: "not run — all agents stopped", not_evaluated: "not run — needs a passing evaluation" };
const NAMES = { "bill-draft": "Bill", "visit-summary": "Visit summary", "owner-reminder": "Owner reminder", triage: "Triage" };
const WHEN = { "visit.closed": "when a visit closes", "visit.checked_in": "at check-in", "followup.scheduled": "when a follow-up is booked" };

const EVENTS = { "visit.closed": "visit closed", "visit.checked_in": "checked in", "followup.scheduled": "follow-up booked", "staff.requested": "re-run by staff" };

// #57: a draft's title names the event that caused it; drafts stored before #57 carry none.
export const draftTitle = (agent, event) => `${NAMES[agent] ?? "Agent"} draft${EVENTS[event] ? ` (${EVENTS[event]})` : ""}`;
export const rerunLabel = (agent) => `Re-run ${(NAMES[agent] ?? "agent").toLowerCase()} draft`;
export const runText = (run) => `${NAMES[run.agentId] ?? run.agentId}: ${(run.status === "skipped" && SKIPPED[run.reason]) || STATUS[run.status] || run.status}`;
// The latest run of each agent (runs as GET /api/visits/:id/agent-runs lists them), in the order agents first ran.
export function latestRuns(runs) {
  const latest = new Map();
  for (const run of [...runs].sort((a, b) => String(a.queuedAt).localeCompare(String(b.queuedAt)))) latest.set(run.agentId, run);
  return [...latest.values()];
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = String(text);
  if (className) node.className = className;
  return node;
}
async function request(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { ...HEADERS, ...(options.body ? { "Content-Type": "application/json" } : {}) }, signal: AbortSignal.timeout(10000) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || "The request failed. Try again.");
  return body;
}
// Drafts are an addition to the page: any failure or unexpected reply hides them and nothing else.
const NONE = Object.freeze({ deployed: false, agents: [] });
export const loadAgents = () => request("/api/agents").then((body) => (body?.deployed === true && Array.isArray(body.agents) ? body : NONE), () => NONE);

// #185 HA-09 (K3): the unavailable banner follows GET /api/agents/status. Polled on the breaker's own retry cadence; an
// unreadable status leaves the banner as it was, so a network blip neither raises nor clears it.
export const PROVIDER_STATUS_INTERVAL_MS = 15000;
export function watchProviderStatus(banner, { intervalMs = PROVIDER_STATUS_INTERVAL_MS } = {}) {
  if (!banner) return { refresh: async () => {} };
  const refresh = async () => {
    try {
      const status = await request("/api/agents/status");
      if (typeof status?.available === "boolean") banner.hidden = status.available;
    } catch { /* keep the current state */ }
  };
  refresh();
  setInterval(refresh, intervalMs);
  return { refresh };
}

// #58 MA-16 switches: everyone sees each agent's state; the server lets only an administrator change it, with a reason.
// The kill switch (an environment setting) replaces the controls: nothing here can turn an agent back on.
const STATE_LABELS = { on: "On", paused: "Paused", off: "Off" };
const REASON_LABELS = { incident: "Incident", maintenance: "Maintenance", evaluation: "Evaluation", clinic_request: "Clinic request", testing: "Testing", other: "Other" };
export const isOn = (agent) => agent?.state === "on" || (agent?.state === undefined && agent?.enabled === true);
const stateText = (agent) => `${NAMES[agent.id] ?? agent.displayName}: ${(STATE_LABELS[agent.state] ?? "Off").toLowerCase()}${agent.cause === "kill_switch" ? " (kill switch)" : ""}`;
function selectOf(className, label, labels, value) {
  const select = element("select", undefined, className);
  select.setAttribute("aria-label", label);
  for (const [key, text] of Object.entries(labels)) {
    const option = element("option", text);
    option.value = key;
    if (key === value) option.selected = true;
    select.append(option);
  }
  return select;
}
export function renderAgentSwitches(container, { deployed, killSwitch = false, pauseAvailable = true, agents }, { canChange, onChanged }) {
  container.replaceChildren();
  container.hidden = !deployed;
  if (!deployed) return;
  container.append(element("h2", "Automatic drafts"), element("p", "Agents write these on their own. Nothing is saved or sent until staff approve it.", "empty-hint"));
  if (killSwitch) container.append(element("p", "All agents are stopped by the deployment kill switch. Clinic settings take effect again only after it is turned off.", "agent-kill-switch"));
  if (canChange && !killSwitch && !pauseAvailable) container.append(element("p", "Pause is available after the database rollout is activated.", "empty-hint"));
  const status = element("p", "", "assign-status");
  status.setAttribute("role", "status");
  for (const agent of agents) {
    const name = NAMES[agent.id] ?? agent.displayName;
    const row = element("div", undefined, "agent-switch");
    row.dataset.agent = agent.id;
    const when = agent.triggers.map((trigger) => WHEN[trigger] ?? trigger).join(" and ");
    if (!canChange || killSwitch) {
      row.append(element("span", `${stateText(agent)}, ${when}`));
      container.append(row);
      continue;
    }
    const state = selectOf("agent-state", `State for ${name}`, STATE_LABELS, agent.clinicState ?? agent.state ?? "off");
    state.querySelector('option[value="paused"]').disabled = !pauseAvailable;
    const reason = selectOf("agent-reason", `Reason for changing ${name}`, { "": "Reason…", ...REASON_LABELS }, "");
    const save = element("button", "Save", "ghost-btn agent-save");
    save.type = "button";
    save.addEventListener("click", async () => {
      if (!reason.value) { status.textContent = `Choose a reason for changing ${name}.`; return; }
      save.disabled = true;
      try {
        const result = await request(`/api/agents/${encodeURIComponent(agent.id)}`, { method: "PUT", body: JSON.stringify({ state: state.value, reason: reason.value }) });
        status.textContent = `${name} drafts are ${(STATE_LABELS[result.state] ?? result.state).toLowerCase()}.`;
        onChanged();
      } catch (error) { status.textContent = error.message; }
      save.disabled = false;
    });
    row.append(element("span", `${name}, ${when} `), state, reason, save);
    container.append(row);
  }
  container.append(status);
}

// The approved results on the visit, and a way to run any enabled agent again.
export function attachVisitDrafts(container, { visit, agents, onRequested }) {
  const { visitSummary: summary, ownerReminder: reminder, triage } = visit;
  // #58: run buttons only for agents that are on; #163: and that have current evaluation evidence (the server refuses the rest with 409).
  const enabled = agents.filter((agent) => isOn(agent) && agent.evaluation?.eligible !== false);
  if (!summary && !reminder && !triage && !enabled.length) return;
  const details = element("details", undefined, "visit-drafts");
  const heading = element("summary", `Drafts and summary · ${visit.id}`);
  details.append(heading);
  if (triage) details.append(element("p", `Triage: ${triage.level}${triage.specialty ? `, ${triage.specialty}` : ""}. ${triage.reasons}`));
  if (summary) for (const [title, text] of [["Reason", summary.reason], ["Findings", summary.findings], ["Treatment", summary.treatment], ["Medications", (summary.medications ?? []).join("\n") || "None"], ["When to call", summary.whenToCall]]) {
    details.append(element("strong", title), element("p", text, "visit-draft-text"));
  }
  if (reminder) details.append(element("strong", "Reminder message (not sent)"), element("p", reminder.message, "visit-draft-text"));
  const status = element("div", "", "assign-status");
  status.setAttribute("role", "status");
  // #57 (AC4): each agent's latest run; a failed one is also named on the closed panel, so it is seen without opening it.
  const refresh = async () => {
    try {
      const runs = latestRuns(await request(`/api/visits/${encodeURIComponent(visit.id)}/agent-runs`));
      status.textContent = runs.map(runText).join(" · ");
      heading.textContent = `Drafts and summary · ${visit.id}${runs.some((run) => run.status === "failed") ? " · draft failed — re-run" : ""}`;
    } catch (error) { status.textContent = error.message; }
  };
  for (const agent of enabled) {
    const button = element("button", rerunLabel(agent.id), "ghost-btn");
    button.type = "button";
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await request(`/api/visits/${encodeURIComponent(visit.id)}/agent-runs`, { method: "POST", body: JSON.stringify({ agentId: agent.id }) });
        await refresh();
        onRequested();
      } catch (error) { status.textContent = error.message; }
      button.disabled = false;
    });
    details.append(button);
  }
  details.append(status);
  details.addEventListener("toggle", () => { if (details.open && enabled.length) refresh(); });
  container.append(details);
  if (enabled.length) refresh();
}
