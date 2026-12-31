import { attachVisitDrafts, draftTitle, loadAgents, renderAgentSwitches, watchProviderStatus } from "./agents.js";
import { collectPages, withOffset } from "./paging.js";
import { createRequestGate, historyQuery, historyRows, visitHistoryDateLabel } from "./history.js";
import { historyLines, orphanCorrections, prescriptionStates } from "./prescriptionHistory.js";

const chatScroll = document.getElementById("chatScroll");
const composer = document.getElementById("composer");
const composerInput = document.getElementById("composerInput");
const sendBtn = document.getElementById("sendBtn");
const statusDot = document.getElementById("statusDot");
const statusLabel = document.getElementById("statusLabel");
const dropzone = document.getElementById("dropzone");
const fileInput = document.getElementById("fileInput");
const uploadStatus = document.getElementById("uploadStatus");
const uploadActions = document.getElementById("uploadActions");
const uploadPreview = document.getElementById("uploadPreview");
const confirmBtn = document.getElementById("confirmBtn");
const cancelBtn = document.getElementById("cancelBtn");
const patientsList = document.getElementById("patientsList");
const refreshBtn = document.getElementById("refreshBtn");
const pendingActions = document.getElementById("pendingActions");
const reviewStatus = document.getElementById("reviewStatus");
const retryReview = document.getElementById("retryReview");

let capabilities = { auditRead: false, auditExport: false };
let staffRole = null;
let signedIn = false;
let draftAgents = [];
let rxUI = null;
let catalogFlags = [];
let catalogMine = true;
let catalogPanel;
let catalogListGeneration = 0;
// #190: a persistent banner while the server runs in development mode; production or an unreadable mode shows none.
fetch("/api/config", { headers: { "X-Requested-With": "vet-agent" } })
  .then(async (res) => {
    if (res.ok && (await res.json()).mode === "development") document.getElementById("devModeBanner").hidden = false;
  }).catch(() => {});
const capabilitiesReady = fetch("/api/me", { headers: { "X-Requested-With": "vet-agent" } })
  .then(async (res) => {
    if (!res.ok) return;
    const me = await res.json();
    signedIn = true;
    staffRole = me.role;
    capabilities = { auditRead: me.capabilities?.auditRead === true, auditExport: me.capabilities?.auditExport === true };
    // #138: the roster page link is shown to clinic administrators only (the API enforces the same rule).
    const rosterLink = document.getElementById("rosterLink");
    if (rosterLink) rosterLink.hidden = me.role !== "admin";
  }).catch(() => {}); // Fail closed when identity cannot be established.

// #185 HA-09: a non-blocking banner while no model provider can serve (signed-in staff only).
let providerStatus = null;
capabilitiesReady.then(() => { if (signedIn) providerStatus = watchProviderStatus(document.getElementById("providerBanner")); });

const rxReady = capabilitiesReady.then(async () => {
  if (staffRole !== "veterinarian") return;
  try {
    const response = await fetch("/api/rx/status", { headers: { "X-Requested-With": "vet-agent" }, signal: AbortSignal.timeout(10000) });
    if (response.ok && (await response.json()).enabled === true) rxUI = await import("./rx.js");
  } catch { /* Unavailable status keeps the button hidden. */ }
});

let sessionId = localStorage.getItem("vetAgentSessionId") || null;
let streaming = false;
let pendingIntake = null;
let sessionRequest;

function setStatus(state, label) {
  statusDot.className = "pulse-dot" + (state ? ` ${state}` : "");
  statusLabel.textContent = label;
}

// Serialize startup, streaming requests and queue recovery within this tab.
function ensureSession(requestedSession = sessionId) {
  if (sessionRequest) return sessionRequest;
  if (requestedSession !== sessionId && sessionId) return Promise.resolve(sessionId);

  sessionRequest = (async () => {
    const res = await fetch("/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" },
      body: JSON.stringify({ sessionId: requestedSession }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error(await describeFailure(res));
    const { sessionId: next } = await res.json();
    if (typeof next !== "string" || !next.trim()) throw new Error("Invalid session response");
    if (sessionId !== requestedSession || next === sessionId) return sessionId;

    sessionId = next;
    // Another tab may have replaced the shared starting ID while we were waiting.
    if (localStorage.getItem("vetAgentSessionId") === requestedSession) {
      localStorage.setItem("vetAgentSessionId", next);
    }
    privateProposalForms.clear();
    clearReviewQueue();
    if (pendingIntake) {
      hideUploadActions();
      setUploadStatus("Session changed. Upload the file again for a new preview.", "error");
    }
    return sessionId;
  })().finally(() => { sessionRequest = undefined; });
  return sessionRequest;
}

function scrollToBottom() {
  chatScroll.scrollTop = chatScroll.scrollHeight;
}

function addMessage(role, text) {
  const row = document.createElement("div");
  row.className = `msg msg-${role}`;
  const avatar = document.createElement("div");
  avatar.className = "msg-avatar";
  avatar.textContent = role === "user" ? "🧑" : "🐾";
  const bubble = document.createElement("div");
  bubble.className = "msg-bubble";
  bubble.textContent = text;
  row.append(avatar, bubble);
  chatScroll.appendChild(row);
  scrollToBottom();
  return bubble;
}

function addNotice(text) {
  const row = document.createElement("div");
  row.className = "msg-notice";
  row.setAttribute("role", "status");
  row.textContent = text;
  chatScroll.appendChild(row);
  scrollToBottom();
  return row;
}

function addToolBadge(toolName) {
  const el = document.createElement("div");
  el.className = "msg-tool";
  el.dataset.tool = toolName;
  const dots = document.createElement("span");
  dots.className = "typing-dots";
  dots.append(document.createElement("span"), document.createElement("span"), document.createElement("span"));
  el.append(dots, ` ${toolLabel(toolName)}`);
  chatScroll.appendChild(el);
  scrollToBottom();
  return el;
}

function toolLabel(name) {
  const labels = {
    list_patients: "Checking patient records…",
    find_patient: "Looking up patient…",
    upsert_patient: "Saving patient record…",
    list_visits: "Checking visit history…",
    upsert_visit: "Saving visit record…",
  };
  return labels[name] || `Running ${name}…`;
}

function settleToolBadge(el, isError) {
  el.innerHTML = isError ? "⚠ tool error" : "✓ done";
  el.classList.toggle("error", !!isError);
}

async function describeFailure(res) {
  if (res.status === 429) return `Too many requests. Try again in ${res.headers.get("Retry-After") || "a few"} seconds.`;
  const text = await res.text().catch(() => "");
  try {
    return JSON.parse(text).error || `Request failed (${res.status})`;
  } catch {
    return text || `Request failed (${res.status})`;
  }
}

async function streamRequest(url, body, callbacks) {
  try {
    await readStream(url, body, callbacks);
  } catch (error) {
    callbacks.onError(error.message);
  }
}

async function readStream(url, body, { onText, onToolStart, onToolEnd, onDone, onError, onEvent }) {
  const requestSession = await ensureSession();
  if (url === "/api/upload/confirm" && body.sessionId !== requestSession) {
    throw new Error("Session changed. Upload the file again for a new preview.");
  }
  const res = await fetch(url, {
    method: "POST",
    // #180 HA-04: the proxy keeps a conversation on one replica by this header (deploy/replicas-proxy.conf).
    headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent", "X-Vet-Session": requestSession },
    body: JSON.stringify({ ...body, sessionId: requestSession }),
  });

  if (!res.ok || !res.body) {
    onError(await describeFailure(res));
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      let evt;
      try {
        evt = JSON.parse(line);
      } catch {
        continue;
      }
      if (evt.type === "session") continue;
      if (evt.type === "text") onText(evt.delta);
      else if (evt.type === "tool_start") onToolStart(evt.toolName);
      else if (evt.type === "tool_end") onToolEnd(evt.toolName, evt.isError);
      else if (evt.type === "error") {
        if (evt.code === "PROVIDER_UNAVAILABLE") providerStatus?.refresh(); // #185: show the banner now, not at the next poll
        onError(evt.message);
      }
      else if (evt.type === "done") onDone();
      // #180 HA-04: another server rebuilt this conversation; staff are told what it could not carry over.
      else if (evt.type === "notice" && typeof evt.message === "string") addNotice(evt.message);
      else onEvent?.(evt, requestSession);
    }
  }
}

async function sendMessage(text) {
  if (streaming) return;
  streaming = true;
  sendBtn.disabled = true;
  setStatus(null, "thinking…");

  addMessage("user", text);
  let bubble = null;
  let fullText = "";
  const toolEls = new Map();

  await streamRequest(
    "/api/chat",
    { message: text },
    {
      onText: (delta) => {
        if (!bubble) bubble = addMessage("agent", "");
        fullText += delta;
        bubble.textContent = fullText;
        scrollToBottom();
      },
      onToolStart: (toolName) => {
        toolEls.set(toolName, addToolBadge(toolName));
      },
      onToolEnd: (toolName, isError) => {
        const el = toolEls.get(toolName);
        if (el) settleToolBadge(el, isError);
        if (toolName.startsWith("upsert_")) refreshPatients();
      },
      onError: (message) => {
        if (!bubble) bubble = addMessage("agent", "");
        bubble.textContent = fullText || `Sorry — something went wrong: ${message}`;
        setStatus("error", "error");
      },
      onDone: () => {
        setStatus("ready", "ready");
      },
    },
  );

  streaming = false;
  sendBtn.disabled = false;
  refreshPatients();
}

composer.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = composerInput.value.trim();
  if (!text) return;
  composerInput.value = "";
  autoGrow();
  sendMessage(text);
});

composerInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    composer.requestSubmit();
  }
});

function autoGrow() {
  composerInput.style.height = "auto";
  composerInput.style.height = Math.min(composerInput.scrollHeight, 140) + "px";
}
composerInput.addEventListener("input", autoGrow);

// ---------- Upload ----------

["dragenter", "dragover"].forEach((evt) =>
  dropzone.addEventListener(evt, (e) => {
    e.preventDefault();
    dropzone.classList.add("dragover");
  }),
);
["dragleave", "drop"].forEach((evt) =>
  dropzone.addEventListener(evt, (e) => {
    e.preventDefault();
    dropzone.classList.remove("dragover");
  }),
);
dropzone.addEventListener("drop", (e) => {
  const file = e.dataTransfer.files?.[0];
  if (file) handleFile(file);
});
fileInput.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  if (file) handleFile(file);
  fileInput.value = "";
});

function setUploadStatus(text, kind) {
  uploadStatus.textContent = text;
  uploadStatus.className = "upload-status" + (kind ? ` ${kind}` : "");
}

function hideUploadActions() {
  pendingIntake = null;
  uploadActions.hidden = true;
  uploadPreview.innerHTML = "";
}

function summaryText(headline, { created, updated, rejected, skipped = [] }) {
  const lines = [`${headline}: ${created} created, ${updated} updated, ${rejected.length} rejected${skipped.length ? `, ${skipped.length} skipped` : ""}.`];
  rejected.forEach((r) => lines.push(`Row ${r.row}: ${r.errors.join("; ")}`));
  skipped.forEach((s) => lines.push(`Row ${s.row} skipped (${s.name}): high-risk changes to ${s.fields.join(", ")} were not ticked as checked`));
  return lines.join("\n");
}

// #88: one before/after table per previewed row (the same diff rows as an approval card); a row with high-risk
// changes gets an "I've checked these changes" tick box, and only ticked rows' high-risk changes are saved.
function uploadDiffTable(changes) {
  if (!changes?.length) return `<div class="empty-hint">No field changes.</div>`;
  const rows = changes.map((c) => `
    <tr class="${c.highRisk ? "high-risk" : ""}">
      <th>${escapeHtml(c.field)}${c.highRisk ? ' <span class="risk-flag">⚠ high risk</span>' : ""}</th>
      <td class="before">${escapeHtml(formatValue(c.before))}</td>
      <td class="after">${escapeHtml(formatValue(c.after))}</td>
    </tr>${weightReconfirmationNotes(c).length ? `<tr class="diff-notes"><td colspan="3">${weightReconfirmationNotes(c).map((note) => `<div>${escapeHtml(note)}</div>`).join("")}</td></tr>` : ""}`).join("");
  return `<table class="diff"><thead><tr><th>Field</th><th>Before</th><th>After</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function renderUploadPreview(preview) {
  const refused = preview.rejected.filter((r) => r.changes);
  uploadPreview.innerHTML = [
    ...preview.patients.map((p) => `
      <div class="upload-row" data-row="${Number(p.row)}">
        <div class="upload-row-title">Row ${Number(p.row)}: ${p.action === "created" ? "New" : "Update"} ${escapeHtml(p.name ?? "")}</div>
        ${uploadDiffTable(p.changes)}
        ${p.highRisk ? `<label class="upload-row-confirm"><input type="checkbox" class="upload-row-check" data-row="${Number(p.row)}"> I've checked these changes</label>` : ""}
      </div>`),
    ...refused.map((r) => `
      <div class="upload-row refused" data-row="${Number(r.row)}">
        <div class="upload-row-title">Row ${Number(r.row)}: not imported${r.name ? ` (${escapeHtml(r.name)})` : ""}</div>
        <div class="assign-status error">${escapeHtml(r.errors.join("; "))}</div>
        ${uploadDiffTable(r.changes)}
      </div>`),
  ].join("");
}

function checkedUploadRows() {
  return [...uploadPreview.querySelectorAll(".upload-row-check:checked")].map((box) => Number(box.dataset.row)).filter(Number.isInteger);
}

function showPreview(preview, previewSession) {
  if (previewSession !== sessionId) {
    setUploadStatus("Session changed. Upload the file again for a new preview.", "error");
    return;
  }
  setUploadStatus(summaryText("Preview", preview));
  renderUploadPreview(preview);
  if (preview.pendingId) {
    pendingIntake = { pendingId: preview.pendingId, sessionId: previewSession };
    uploadActions.hidden = false;
  }
}

async function handleFile(file) {
  if (!/\.(csv|json|txt)$/i.test(file.name)) {
    setUploadStatus("Please upload a .csv, .json or .txt file.", "error");
    return;
  }
  hideUploadActions();
  setUploadStatus(`Reading ${file.name}…`);
  const content = await file.text();

  setUploadStatus(`Checking ${file.name}…`);
  let summary = "";
  let sawError = null;
  let preview = null;
  let previewSession;

  await streamRequest(
    "/api/upload",
    { filename: file.name, content },
    {
      onText: (delta) => {
        summary += delta;
        setUploadStatus(summary);
      },
      onToolStart: () => {},
      onToolEnd: (toolName) => {
        if (toolName.startsWith("upsert_")) refreshPatients();
      },
      onError: (message) => {
        sawError = message;
      },
      onDone: () => {},
      onEvent: (evt, requestSession) => {
        if (evt.type === "preview") {
          preview = evt;
          previewSession = requestSession;
        }
      },
    },
  );

  if (sawError) setUploadStatus(`Upload failed: ${sawError}`, "error");
  else if (preview) showPreview(preview, previewSession);
  else setUploadStatus(summary || "Done.", "success");
  refreshPatients();
}

confirmBtn.addEventListener("click", async () => {
  if (!pendingIntake) return;
  const confirmation = { ...pendingIntake, checkedRows: checkedUploadRows() };
  hideUploadActions();
  setUploadStatus("Importing…");
  let result = null;
  let sawError = null;

  await streamRequest(
    "/api/upload/confirm",
    confirmation,
    {
      onText: () => {},
      onToolStart: () => {},
      onToolEnd: () => {},
      onError: (message) => {
        sawError = message;
      },
      onDone: () => {},
      onEvent: (evt) => {
        if (evt.type === "summary") result = evt;
      },
    },
  );

  if (sawError) setUploadStatus(`Import failed: ${sawError}`, "error");
  else if (result) setUploadStatus(summaryText("Imported", result), "success");
  else setUploadStatus("Import outcome could not be confirmed.", "error");
  refreshPatients();
});

cancelBtn.addEventListener("click", () => {
  hideUploadActions();
  setUploadStatus("Import cancelled. Nothing was saved.");
});

// ---------- Patients list ----------

// notice: { patientId, message } of a just-saved assignment, shown on that pet's row after the reload.
async function refreshPatients(notice) {
  try {
    await capabilitiesReady;
    await rxReady;
    const [patients, visits, roster] = await Promise.all([
      fetchAll("/api/patients"),
      fetchAll("/api/visits").catch(() => null),
      fetchAll("/api/veterinarians").catch(() => null),
    ]);
    if (staffRole === "veterinarian") {
      catalogFlags = await fetchAll("/api/catalog-flags").catch(() => []);
      await refreshCatalogPanel();
    }
    const drafts = await loadAgents();
    draftAgents = drafts.agents;
    renderAgentSwitches(document.getElementById("agentSwitches"), drafts, { canChange: signedIn && (staffRole === "admin" || staffRole === null), onChanged: () => refreshPatients() });
    renderPatients(patients, visits, roster, notice);
    if (location.hash.startsWith("#visit-")) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
  } catch {
    patientsList.innerHTML = `<p class="empty-hint">Couldn't load patients.</p>`;
  }
}

// Protected lists arrive at most 100 rows per response; load every advertised page.
async function fetchAll(url) {
  const get = (target) => fetch(target, { headers: { "X-Requested-With": "vet-agent" } });
  return collectPages(await get(url), (offset) => get(withOffset(url, offset)));
}

function speciesEmoji(species) {
  const map = { dog: "🐶", cat: "🐱", bird: "🐦", rabbit: "🐰", fish: "🐠", reptile: "🦎", horse: "🐴" };
  return map[(species || "").toLowerCase()] || "🐾";
}

// The most recent visit that is not closed; the server stores visits oldest first.
const openVisitFor = (visits, patientId) => visits.findLast((v) => v.patientId === patientId && v.status !== "closed");

// Select value for a vet name set outside the roster (e.g. by the chat agent); saving it changes nothing.
function vetSelect(roster, label, selectedName) {
  const offRoster = selectedName && !roster.some((v) => v.name === selectedName);
  const options = (offRoster ? `<option value="__unchanged__" selected>${escapeHtml(selectedName)} (not on roster)</option>` : "") + roster
    .map((v) => `<option value="${escapeHtml(v.id)}"${v.name === selectedName ? " selected" : ""}>${escapeHtml(v.name)}</option>`)
    .join("");
  return `<select aria-label="${escapeHtml(label)}"><option value="">Unassigned</option>${options}</select>`;
}

async function assignVeterinarian(form, patient, roster) {
  const status = form.querySelector(".assign-status");
  const button = form.querySelector("button");
  const reason = form.querySelector("input");
  const veterinarianId = form.querySelector("select").value || null;
  if (veterinarianId === "__unchanged__") {
    status.className = "assign-status";
    status.textContent = "Choose a veterinarian from the roster to replace this name";
    return;
  }
  if (form.querySelector("select").selectedOptions[0].defaultSelected) {
    status.className = "assign-status";
    status.textContent = "No change to save";
    return;
  }
  button.disabled = true;
  status.className = "assign-status";
  status.textContent = "Saving…";
  try {
    const res = await fetch(`/api/patients/${encodeURIComponent(patient.id)}/assign-veterinarian`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" },
      body: JSON.stringify({ veterinarianId, ...(reason && { reasonForVisit: reason.value }) }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error);
    const vet = roster.find((v) => v.id === veterinarianId);
    await refreshPatients({ patientId: patient.id, message: vet ? `Assigned ${vet.name} to ${patient.name}` : `Cleared the veterinarian for ${patient.name}` });
  } catch (err) {
    status.className = "assign-status error";
    status.textContent = err.message;
    button.disabled = false;
  }
}

// Flags are a separate append-only history. Acknowledgement never hides prescription badges.
function catalogChangeText(flag) {
  return flag.change === "withdrawn" ? "Approval withdrawn" : flag.change === "removed" ? "Removed from catalog" : `Label changed since prescribed (catalog ${flag.catalogVersion})`;
}
async function refreshCatalogPanel() {
  if (staffRole !== "veterinarian") return;
  if (!catalogPanel) {
    catalogPanel = document.createElement("section");
    catalogPanel.className = "catalog-flags";
    catalogPanel.innerHTML = `<h2>Catalog changes affecting your patients</h2><label><input class="catalog-clinic-toggle" type="checkbox"> Whole clinic</label><div class="catalog-flags-list" aria-live="polite"></div>`;
    patientsList.before(catalogPanel);
    catalogPanel.querySelector("input").addEventListener("change", event => {
      catalogMine = !event.target.checked;
      refreshCatalogPanel();
    });
  }
  const generation = ++catalogListGeneration;
  const list = catalogPanel.querySelector(".catalog-flags-list");
  try {
    const flags = await fetchAll(catalogMine ? "/api/catalog-flags?mine=1" : "/api/catalog-flags");
    if (generation !== catalogListGeneration) return;
    list.replaceChildren();
    if (!flags.length) list.textContent = "No catalog changes affecting these prescriptions.";
    for (const flag of flags) {
      const row = document.createElement("article");
      row.className = "catalog-diff-entry";
      row.id = `catalog-change-${flag.id}`;
      row.innerHTML = `<strong>${escapeHtml(flag.patientName)}</strong> · ${escapeHtml(flag.drug)}
        <div>${escapeHtml(catalogChangeText(flag))}${flag.confidence === "possible" ? " · possible match" : ""}</div>
        <div>${escapeHtml(flag.cfr)} · catalog ${escapeHtml(flag.catalogVersion)} · ${escapeHtml(flag.createdAt)}</div>
        ${flag.diffEntry ? `<details><summary>Catalog diff entry</summary><pre>${escapeHtml(JSON.stringify(flag.diffEntry, null, 2))}</pre></details>` : ""}
        <a class="catalog-visit-link" href="#visit-${escapeHtml(encodeURIComponent(flag.visitId))}">Visit ${escapeHtml(flag.visitId)}</a>
        <button class="ghost-btn catalog-ack" type="button" ${flag.acknowledged ? "disabled" : ""}>${flag.acknowledged ? "Acknowledged" : "Acknowledge"}</button><span role="status"></span>`;
      row.querySelector("button").addEventListener("click", async event => {
        const button = event.currentTarget;
        const status = row.querySelector('[role="status"]');
        button.disabled = true;
        try {
          const response = await fetch(`/api/catalog-flags/${encodeURIComponent(flag.id)}/acknowledge`, {
            method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" }, body: "{}", signal: AbortSignal.timeout(10000),
          });
          if (!response.ok) throw new Error(response.status === 409 ? "Already acknowledged by you. Refresh the list." : "Could not acknowledge. Try again.");
          button.textContent = "Acknowledged";
        } catch (error) { status.textContent = error.message; button.disabled = false; }
      });
      list.appendChild(row);
    }
  } catch {
    if (generation === catalogListGeneration) list.textContent = "Catalog changes unavailable. Refresh to try again.";
  }
}
// #51 K7: DEA schedule chip for a controlled-substance medication entry ("C-II · 10 tablets"); empty otherwise.
const DEA_SCHEDULE_NAMES = ["II", "III", "IV", "V"];
function scheduleChip(medication) {
  const schedule = medication?.deaSchedule;
  if (!DEA_SCHEDULE_NAMES.includes(schedule)) return "";
  const quantity = typeof medication.quantityDispensed === "number" ? ` · ${medication.quantityDispensed} ${medication.quantityUnits ?? ""}`.trimEnd() : "";
  return ` <span class="schedule-chip calculated-badge" title="DEA Schedule ${schedule} controlled substance">${escapeHtml(`C-${schedule}${quantity}`)}</span>`;
}

// K7 (#52): extra-label (AMDUCA) entries are always marked, on the visit and on the approval card.
function extraLabelBadge(medication) {
  return medication?.extraLabel === true
    ? '<span class="calculated-badge extra-label-badge" title="Extra-label (AMDUCA) use recorded by the prescriber">Extra-label</span>'
    : "";
}

// #196 CLN-01: state badge, linked history (always set as text) and, for a veterinarian, the void or amend form on a current
// saved entry. The server decides who may sign: only the original prescriber's own account succeeds.
const RX_STATE_LABELS = { voided: "Voided", superseded: "Superseded" };
const RX_REPLACEMENT_FIELDS = [["name", "Medication"], ["dosage", "Dosage"], ["frequency", "Frequency"], ["route", "Route"], ["instructions", "Instructions"],
  ["quantityDispensed", "Quantity dispensed (controlled only)"], ["quantityUnits", "Units (controlled only)"]];
function rxLink(visitId, index, text) {
  const link = document.createElement("a");
  link.className = "rx-history-link";
  link.href = `#rx-${visitId}-${index}`;
  link.textContent = text;
  return link;
}
function addPrescriptionHistory(prescription, visit, medication, state) {
  if (!state) return;
  const label = RX_STATE_LABELS[state.state] ?? (state.replaces !== null ? "Replacement" : null);
  if (label) {
    const badge = document.createElement("span");
    badge.className = `calculated-badge rx-state-badge rx-state-${state.state}`;
    badge.textContent = label;
    prescription.append(" ", badge);
  }
  const lines = historyLines(visit, state.index);
  if (lines.length) {
    const history = document.createElement("div");
    history.className = "rx-history";
    for (const text of lines) {
      const line = document.createElement("div");
      line.textContent = text;
      history.appendChild(line);
    }
    if (state.replacedBy !== null) history.appendChild(rxLink(visit.id, state.replacedBy, `View replacement (entry ${state.replacedBy + 1})`));
    if (state.replaces !== null) history.appendChild(rxLink(visit.id, state.replaces, `View original (entry ${state.replaces + 1})`));
    prescription.appendChild(history);
  }
  if (staffRole === "veterinarian" && state.state === "current" && typeof medication.prescribedAt === "string") {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ghost-btn rx-correct-btn";
    button.textContent = "Void or amend";
    button.addEventListener("click", () => {
      const open = prescription.querySelector("form.rx-correct-form");
      if (open) open.remove();
      else prescription.appendChild(correctionForm(visit, medication, state.index));
    });
    prescription.append(" ", button);
  }
}
function correctionForm(visit, medication, index) {
  const form = document.createElement("form");
  form.className = "rx-correct-form";
  let idempotencyKey = crypto.randomUUID(); // one per submission; a retry of the same submission reuses it
  const kind = document.createElement("select");
  kind.name = "kind";
  for (const [value, text] of [["void", "Void (entered by mistake)"], ["amend", "Amend (replace with a corrected entry)"]]) kind.add(new Option(text, value));
  const reason = document.createElement("textarea");
  reason.name = "reason";
  reason.required = true;
  reason.maxLength = 500;
  reason.placeholder = "Reason (required)";
  const amend = document.createElement("fieldset");
  amend.hidden = true;
  for (const [field, text] of RX_REPLACEMENT_FIELDS) {
    const input = document.createElement("input");
    input.name = field;
    input.placeholder = text;
    input.setAttribute("aria-label", text);
    const value = medication[field];
    if (value !== undefined && value !== null) input.value = String(value);
    amend.appendChild(input);
  }
  kind.addEventListener("change", () => { amend.hidden = kind.value !== "amend"; });
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.textContent = "Sign and save correction";
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  form.append(kind, reason, amend, submit, status);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const body = { kind: kind.value, reason: reason.value, expected: { name: medication.name, prescribedAt: medication.prescribedAt }, idempotencyKey };
    if (kind.value === "amend") {
      const replacement = {};
      for (const [field] of RX_REPLACEMENT_FIELDS) {
        const value = amend.querySelector(`[name="${field}"]`).value.trim();
        if (value) replacement[field] = field === "quantityDispensed" ? Number(value) : value;
      }
      body.replacement = replacement;
    }
    submit.disabled = true;
    status.textContent = "";
    try {
      const response = await fetch(`/api/visits/${encodeURIComponent(visit.id)}/prescriptions/${index}/correction`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : "The correction was not saved. Try again.");
      idempotencyKey = crypto.randomUUID();
      status.textContent = "Correction saved.";
      refreshPatients();
    } catch (error) {
      status.textContent = error.message;
      submit.disabled = false;
    }
  });
  return form;
}

function addPrescriptions(info, patientId, visits) {
  for (const visit of (visits ?? []).filter(visit => visit.patientId === patientId && visit.medications?.length)) {
    const entry = document.createElement("div");
    entry.className = "catalog-prescriptions";
    entry.id = `visit-${visit.id}`;
    const title = document.createElement("strong");
    title.textContent = `Prescriptions · ${visit.id}`;
    entry.appendChild(title);
    const states = prescriptionStates(visit);
    visit.medications.forEach((medication, index) => {
      const prescription = document.createElement("div");
      prescription.id = `rx-${visit.id}-${index}`;
      prescription.className = "rx-entry";
      prescription.textContent = medication.name;
      prescription.insertAdjacentHTML("beforeend", scheduleChip(medication));
      const extraLabel = extraLabelBadge(medication);
      if (extraLabel) prescription.insertAdjacentHTML("beforeend", ` ${extraLabel}`);
      for (const flag of catalogFlags.filter(flag => flag.visitId === visit.id && flag.medicationIndex === index)) {
        const badge = document.createElement("a");
        badge.className = "catalog-prescription-badge";
        badge.href = `#catalog-change-${encodeURIComponent(flag.id)}`;
        badge.textContent = catalogChangeText(flag);
        badge.addEventListener("click", async event => {
          event.preventDefault();
          catalogMine = false;
          catalogPanel.querySelector("input").checked = true;
          await refreshCatalogPanel();
          location.hash = badge.hash;
          document.getElementById(`catalog-change-${flag.id}`)?.scrollIntoView();
        });
        prescription.appendChild(badge);
      }
      addPrescriptionHistory(prescription, visit, medication, states[index]);
      entry.appendChild(prescription);
    });
    for (const orphan of orphanCorrections(visit)) {
      const line = document.createElement("div");
      line.className = "rx-history";
      line.textContent = `Correction of an entry no longer at its position (${orphan.name ?? "unknown"}, ${orphan.correctedAt ?? ""}): ${orphan.reason ?? ""}`;
      entry.appendChild(line);
    }
    info.appendChild(entry);
  }
}

function renderPatients(patients, visits, roster, notice) {
  if (!patients.length) {
    patientsList.innerHTML = `<p class="empty-hint">No patients on file yet.</p>`;
    return;
  }
  const degraded = !visits || !roster;
  patientsList.innerHTML = degraded ? `<p class="empty-hint" role="status">Veterinarian list unavailable — assignment disabled</p>` : "";
  patients
    .slice()
    .reverse()
    .forEach((p) => {
      const row = document.createElement("div");
      row.className = "patient-row";
      row.dataset.patientId = p.id;
      const visit = visits && openVisitFor(visits, p.id);
      const care = !visits
        ? ""
        : visit
        ? `<div class="care">${escapeHtml(visit.reasonForVisit || "Visit")} · ${escapeHtml(visit.status)} · ${escapeHtml(visit.assignedVeterinarian || "Unassigned")}</div>`
        : `<div class="care">No open visit</div>`;
      let assign = visit
        ? `${vetSelect(roster, `Veterinarian for ${p.name}`, visit.assignedVeterinarian)}<button class="ghost-btn" type="submit">Save</button>`
        : `<input type="text" required maxlength="1000" placeholder="Reason for visit" aria-label="Reason for visit for ${escapeHtml(p.name)}" />${vetSelect(roster, `Veterinarian for ${p.name}`, null)}<button class="ghost-btn" type="submit">Check in for care</button>`;
      assign = degraded ? "" : `<form class="assign-form">${assign}<div class="assign-status" role="status"></div></form>`;
      row.innerHTML = `
        <div class="avatar">${speciesEmoji(p.species)}</div>
        <div class="info">
          <div class="name">${escapeHtml(p.name)}${p.flagged ? ' <span class="risk-flag" title="Contains text that looks like instructions to the AI agent. Review this record.">⚠ review</span>' : ""}</div>
          <div class="meta">${escapeHtml(p.species || "")} · ${escapeHtml(p.ownerFirstName || "no owner on file")}</div>
          ${care}
          <div class="contact" hidden></div>
          ${assign}
        </div>
        <button class="ghost-btn contact-btn" type="button">Show contact info</button>`;
      row.querySelector(".contact-btn").addEventListener("click", (e) => toggleContact(p.id, e.currentTarget, row.querySelector(".contact")));
      addHistoryButton(row.querySelector(".info"), p.id, "History", "History for patient " + p.name);
      if (visit && rxUI && rxUI.patientCanAskRx(p)) rxUI.attachAskRx(row.querySelector(".info"), {
        visit, getSession: ensureSession,
        onProposed: () => pollPendingActions({}, true),
      });
      if (capabilities.auditRead) {
        for (const v of (visits || []).filter((v) => v.patientId === p.id)) {
          const entry = document.createElement("div");
          entry.className = "visit-history-entry";
          entry.textContent = [visitHistoryDateLabel(v), v.reasonForVisit || "Visit", v.status || "unknown", ""].join(" · ");
          addHistoryButton(entry, v.id, "History", "History for visit " + v.id);
          row.querySelector(".info").appendChild(entry);
        }
      }
      addPrescriptions(row.querySelector(".info"), p.id, visits);
      const latest = visits?.findLast((v) => v.patientId === p.id);
      if (latest) attachVisitDrafts(row.querySelector(".info"), { visit: latest, agents: draftAgents, onRequested: () => pollPendingActions({}, true) });
      const form = row.querySelector(".assign-form");
      if (form && notice?.patientId === p.id) {
        const status = form.querySelector(".assign-status");
        status.classList.add("success");
        status.textContent = notice.message;
      }
      form?.addEventListener("submit", (e) => {
        e.preventDefault();
        assignVeterinarian(form, p, roster);
      });
      patientsList.appendChild(row);
    });
}

async function toggleContact(patientId, button, contactEl) {
  if (!contactEl.hidden) {
    contactEl.hidden = true;
    button.textContent = "Show contact info";
    return;
  }
  const res = await fetch(`/api/patients/${encodeURIComponent(patientId)}/contact`, { headers: { "X-Requested-With": "vet-agent" } });
  if (!res.ok) {
    contactEl.textContent = "Couldn't load contact info.";
  } else {
    const { owner } = await res.json();
    contactEl.innerHTML = ["name", "phone", "email", "address"]
      .map((field) => `${field}: ${escapeHtml(owner?.[field] || "—")}`)
      .join("<br>");
  }
  contactEl.hidden = false;
  button.textContent = "Hide contact info";
}

function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

refreshBtn.addEventListener("click", () => refreshPatients());

// ---------- Pending agent changes (approval gate) ----------

function formatValue(value) {
  if (value === null || value === undefined) return "—";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

const pendingDecisions = new Set();
const privateProposalForms = new Map();
let lastPendingKey = "";
let reviewGeneration = 0;
let reviewRequest;
let queuedReview;
let unavailableSession;
let reviewDelay = 0;
let nextReviewAt = 0;

function setReviewStatus(message, retry = false) {
  reviewStatus.textContent = message;
  retryReview.hidden = !retry;
}

function clearReviewQueue() {
  reviewGeneration++;
  lastPendingKey = "";
  pendingActions.replaceChildren();
}

async function sessionUnavailable(res) {
  if (res.status !== 403) return false;
  const body = await res.clone().json().catch(() => null);
  return body?.code === "SESSION_UNAVAILABLE";
}

async function loadReviewQueue({ expiredSession, message = "" }) {
  if (expiredSession && expiredSession === sessionId) unavailableSession = expiredSession;
  let requestSession = sessionId;
  let generation = reviewGeneration;
  const isCurrent = () => requestSession === sessionId && generation === reviewGeneration;
  try {
    if (!requestSession) {
      requestSession = await ensureSession();
      generation = reviewGeneration;
    }
    let res;
    let recovered = false;
    if (unavailableSession !== requestSession) {
      res = await fetchReviewQueue(requestSession);
      if (await sessionUnavailable(res) && isCurrent()) unavailableSession = requestSession;
    }
    if (!isCurrent()) return;
    if (unavailableSession === requestSession) {
      clearReviewQueue();
      generation = reviewGeneration;
      setReviewStatus("Restoring the review queue…");
      requestSession = await ensureSession(requestSession);
      generation = reviewGeneration;
      recovered = true;
      res = await fetchReviewQueue(requestSession);
      const unavailable = await sessionUnavailable(res);
      if (!isCurrent()) return;
      unavailableSession = unavailable ? requestSession : undefined;
    }
    if (!res.ok) {
      throw new Error([401, 403].includes(res.status) && unavailableSession !== requestSession
        ? "Access to the review queue was denied."
        : "Could not load the review queue. Try again.");
    }
    const actions = await collectPages(res, (offset) => fetchReviewQueue(requestSession, offset));
    if (!isCurrent()) return;
    const key = JSON.stringify(actions);
    if (key !== lastPendingKey) {
      lastPendingKey = key;
      renderPendingActions(actions, requestSession, reviewGeneration);
      if (actions.length) scrollToBottom();
    }
    reviewDelay = 0;
    nextReviewAt = 0;
    if (recovered || message || !retryReview.hidden) {
      setReviewStatus(message || (recovered ? "Review session restored. Review the current proposals before taking action." : ""));
    }
  } catch (error) {
    if (!isCurrent()) return;
    clearReviewQueue();
    reviewDelay = Math.min(reviewDelay ? reviewDelay * 2 : 5000, 30000);
    nextReviewAt = Date.now() + reviewDelay;
    setReviewStatus(message
      ? `${message} The review queue could not be refreshed.`
      : error.message || "Could not load the review queue. Try again.", true);
  }
}

function fetchReviewQueue(id, offset) {
  const url = `/api/actions?sessionId=${encodeURIComponent(id)}`;
  return fetch(offset === undefined ? url : withOffset(url, offset), {
    headers: { "X-Requested-With": "vet-agent" },
    signal: AbortSignal.timeout(10000),
  });
}

function pollPendingActions(options, followUp = false) {
  if (reviewRequest) {
    if (followUp) queuedReview = { ...queuedReview, ...options };
    return reviewRequest;
  }
  if (!options && Date.now() < nextReviewAt) return;
  reviewRequest = (async () => {
    await loadReviewQueue(options ?? {});
    while (queuedReview) {
      const followUp = queuedReview;
      queuedReview = undefined;
      await loadReviewQueue(followUp);
    }
  })().finally(() => { reviewRequest = undefined; });
  return reviewRequest;
}

function renderCostLines(costs) {
  if (!Array.isArray(costs)) return escapeHtml(formatValue(costs));
  if (!costs.length) return "(no cost lines)";
  const cents = (lines) => lines.reduce((sum, cost) => sum + Math.round(Number(cost.amount) * 100), 0);
  const gross = cents(costs.filter((cost) => cost.type !== "discount"));
  const discounts = cents(costs.filter((cost) => cost.type === "discount"));
  const money = (value) => escapeHtml((value / 100).toFixed(2));
  return `<table class="cost-lines"><thead><tr><th>Item</th><th>Type</th><th>Amount</th></tr></thead><tbody>${costs.map((cost) => `
    <tr${cost.type === "discount" ? ' class="discount-line high-risk"' : ""}><td>${escapeHtml(cost.item)}${cost.type === "office-charge" ? ' <span class="calculated-badge">office charge</span>' : ""}${cost.type === "discount" ? ` <span class="risk-flag">Discount</span><div>${escapeHtml(cost.reason ?? "")}</div>` : ""}</td>
    <td>${escapeHtml(cost.type ?? "uncategorized")}</td><td class="cost-amount">${escapeHtml(Number(cost.amount).toFixed(2))}</td></tr>`).join("")}</tbody>
    <tfoot><tr><th colspan="2">Gross subtotal (including office charge)</th><td class="cost-amount">${money(gross)}</td></tr>
    <tr><th colspan="2">Discounts</th><td class="cost-amount">${money(discounts)}</td></tr>
    <tr><th colspan="2">Total</th><td class="cost-amount">${money(gross + discounts)}</td></tr></tfoot></table>`;
}

function renderChangeValue(change, value) {
  if (change.field === "costs") return renderCostLines(value);
  if (change.field === "medications" && Array.isArray(value)) {
    return value.map((medication) => `<div class="medication-entry">${escapeHtml(formatValue(medication))}${scheduleChip(medication)}</div>`).join("");
  }
  if (change.field === "totalCost" && change.derived && typeof value === "number") return escapeHtml(value.toFixed(2));
  return escapeHtml(formatValue(value));
}

function weightReconfirmationNotes(change) {
  const notes = [...(change.notes ?? [])];
  if (change.field === "weightKg" && typeof change.after === "number" && change.after > 0 && change.before === change.after && !notes.includes("weight re-confirmed")) {
    notes.push("weight re-confirmed");
  }
  return notes;
}

function addLocalInput(parent, title, dataset, { type = "text", value = "", required = false, maxLength = 200 } = {}) {
  const label = document.createElement("label");
  const input = document.createElement("input");
  label.textContent = title;
  input.type = type;
  input.value = value ?? "";
  input.required = required;
  input.maxLength = maxLength;
  if (type === "number") input.step = "0.01";
  Object.assign(input.dataset, dataset);
  label.appendChild(input);
  parent.appendChild(label);
  return input;
}

function editBill(parent, current) {
  const section = document.createElement("fieldset");
  const toggle = addLocalInput(parent, "Edit full bill", { localBill: "" }, { type: "checkbox" });
  const title = document.createElement("legend");
  title.textContent = "Bill lines";
  section.appendChild(title);
  const lines = document.createElement("div");
  section.appendChild(lines);
  const add = document.createElement("button");
  add.type = "button";
  add.className = "ghost-btn";
  add.textContent = "Add line";
  section.appendChild(add);
  const calculation = document.createElement("small");
  calculation.textContent = "The office charge and total are calculated on approval.";
  section.appendChild(calculation);
  const rowCount = () => lines.childElementCount;
  function addLine(cost = {}) {
    const row = document.createElement("div");
    row.className = "local-bill-line";
    addLocalInput(row, "Item", { costItem: "" }, { value: cost.item, required: true });
    const label = document.createElement("label");
    label.textContent = "Type";
    const type = document.createElement("select");
    type.dataset.costType = "";
    type.required = true;
    for (const [key, name] of [["", "Choose type"], ["vet-fee", "Veterinarian fee"], ["medication", "Medication"],
      ["procedure", "Procedure"], ["other", "Other"], ["discount", "Discount"]]) type.add(new Option(name, key));
    type.value = cost.type ?? "";
    label.appendChild(type);
    row.appendChild(label);
    addLocalInput(row, "Amount", { costAmount: "" }, { value: cost.amount, required: true, type: "number" });
    const reason = addLocalInput(row, "Discount reason", { costReason: "" }, { value: cost.reason });
    const updateReason = () => {
      reason.required = type.value === "discount";
      reason.parentElement.hidden = !reason.required;
    };
    type.addEventListener("change", updateReason);
    updateReason();
    const remove = document.createElement("button");
    remove.className = "ghost-btn";
    remove.type = "button";
    remove.textContent = "Remove line";
    remove.addEventListener("click", () => { row.remove(); add.disabled = rowCount() >= 50; });
    row.appendChild(remove);
    lines.appendChild(row);
    add.disabled = rowCount() >= 50;
  }
  add.addEventListener("click", () => addLine());
  current.forEach(addLine);
  const toggleBill = () => { section.hidden = !toggle.checked; section.disabled = !toggle.checked; };
  toggle.addEventListener("change", toggleBill);
  toggleBill();
  parent.appendChild(section);
  return () => toggle.checked ? [...lines.children].map((row) => {
    const type = row.querySelector("[data-cost-type]").value;
    const cost = { item: row.querySelector("[data-cost-item]").value.trim(), type, amount: row.querySelector("[data-cost-amount]").valueAsNumber };
    if (type === "discount") cost.reason = row.querySelector("[data-cost-reason]").value.trim();
    return cost;
  }) : undefined;
}

function localProposalForm(card, action, decisionKey) {
  if (!action.localEntry) return null;
  const prior = privateProposalForms.get(decisionKey);
  const formSlot = card.querySelector(".local-entries");
  if (prior) {
    formSlot.appendChild(prior.form);
    return prior;
  }
  const form = document.createElement("form");
  form.className = "local-proposal-fields";
  form.addEventListener("submit", (event) => event.preventDefault());
  const fields = document.createElement("fieldset");
  const legend = document.createElement("legend");
  legend.textContent = "Private details";
  fields.appendChild(legend);
  form.appendChild(fields);
  const text = document.createElement("small");
  text.textContent = "These entries stay in VetScribe.";
  fields.appendChild(text);
  let values;
  if (action.localEntry.kind === "patient") {
    const entries = [["name", "Owner name", "text", 200], ["phone", "Owner phone", "tel", 50],
      ["email", "Owner email", "email", 254], ["address", "Owner address", "text", 500]];
    const inputs = entries.map(([key, title, type, maxLength]) => [key, addLocalInput(fields, title, { localOwner: key }, { type, maxLength })]);
    const clears = new Map();
    for (const [key, input] of inputs) {
      input.placeholder = "Leave blank to keep existing";
      if (key === "name" || !action.localEntry.existing) continue;
      const clear = addLocalInput(fields, `Clear saved ${key}`, {}, { type: "checkbox" });
      clear.addEventListener("change", () => { input.disabled = clear.checked; });
      clears.set(key, clear);
    }
    values = () => ({ owner: Object.fromEntries(inputs.filter(([key, input]) => clears.get(key)?.checked || input.value.trim())
      .map(([key, input]) => [key, clears.get(key)?.checked ? "" : input.value.trim()])) });
  } else {
    const assigned = addLocalInput(fields, "Assigned veterinarian", { localAssigned: "" });
    assigned.placeholder = "Leave blank to keep existing";
    const entries = (field) => action.changes.find((change) => change.field === field)?.after ?? [];
    const performers = entries("treatmentLog").map((entry, index) =>
      addLocalInput(fields, `Performed treatment ${index + 1}`, { localPerformer: String(index) }, { required: true }));
    const prescribers = entries("medications").map((entry, index) =>
      addLocalInput(fields, `Prescriber for ${entry.name ?? `medication ${index + 1}`}`, { localPrescriber: String(index) }));
    for (const input of prescribers) input.placeholder = "Use assigned veterinarian";
    const costs = editBill(fields, action.localEntry.costs ?? []);
    values = () => ({ assignedVeterinarian: assigned.value.trim() || undefined,
      performedBy: performers.map(({ value }) => value.trim()), prescribedBy: prescribers.map(({ value }) => value.trim() || null), costs: costs() });
  }
  formSlot.appendChild(form);
  const controls = { form, values };
  privateProposalForms.set(decisionKey, controls);
  return controls;
}

function renderPendingActions(actions, cardSession, generation) {
  const active = new Set(actions.filter((action) => action.localEntry).map((action) => `${cardSession}:${action.id}`));
  for (const key of privateProposalForms.keys()) if (!active.has(key)) privateProposalForms.delete(key);
  pendingActions.innerHTML = "";
  actions.forEach((action) => {
    const card = document.createElement("div");
    card.className = "pending-action";
    card.id = `pending-${action.id}`;
    const canApprove = action.canApprove !== false || action.canCompleteLocally === true;
    card.dataset.canApprove = String(canApprove);
    const rows = action.changes
      .map(
        (c) => `
          <tr class="${c.highRisk ? "high-risk" : ""}">
            <th>${escapeHtml(c.field)}${c.derived ? ' <span class="calculated-badge" title="Calculated by the server">calculated</span>' : ""}${c.highRisk ? ' <span class="risk-flag">⚠ high risk</span>' : ""}</th>
            <td class="before">${c.appended ? "(added to existing)" : renderChangeValue(c, c.before)}</td>
            <td class="after">${renderChangeValue(c, c.after)}</td>
          </tr>${weightReconfirmationNotes(c).length ? `<tr class="diff-notes"><td colspan="3">${weightReconfirmationNotes(c).map((note) => `<div>${escapeHtml(note)}</div>`).join("")}</td></tr>` : ""}`,
      )
      .join("");
    card.innerHTML = `
      <div class="pending-title">${action.agent ? `Automatic · ${escapeHtml(draftTitle(action.agent, action.event))}${action.disabledAgent ? " · from a disabled agent" : ""}` : action.source === "integration" ? "Integration agent proposes" : "Agent proposes"}: ${escapeHtml(action.summary)}</div>
      ${(action.notes ?? []).map((note) => `<div class="draft-note">${escapeHtml(note)}</div>`).join("")}
      ${(action.changes ?? []).filter((c) => c.field === "medications" && Array.isArray(c.after)).flatMap((c) => c.after)
        .filter((medication) => extraLabelBadge(medication))
        .map((medication) => `<div class="extra-label-medication">${extraLabelBadge(medication)} ${escapeHtml(medication.name)}</div>`).join("")}
      ${action.prescriberOnly || action.approvalMessage ? `<div class="prescriber-requirement">${escapeHtml(action.approvalMessage ?? `Needs approval by ${action.prescribedBy}`)}</div>` : ""}
      <table class="diff"><thead><tr><th>Field</th><th>Before</th><th>After</th></tr></thead><tbody>${rows}</tbody></table>
      <div class="local-entries"></div>
      <div class="upload-actions">
        <button class="ghost-btn" data-decision="approve" type="button">Approve</button>
        <button class="ghost-btn" data-decision="reject" type="button">Reject</button>
      </div>
      <div class="assign-status error" role="status"></div>`;
    const decisionKey = `${cardSession}:${action.id}`;
    const isCurrent = () => cardSession === sessionId && generation === reviewGeneration;
    const privateFields = localProposalForm(card, action, decisionKey);
    const decisions = card.querySelectorAll("[data-decision]");
    decisions.forEach((button) => {
      button.disabled = pendingDecisions.has(decisionKey) || (button.dataset.decision === "approve" && !canApprove);
      button.addEventListener("click", async () => {
        const approving = button.dataset.decision === "approve";
        if (!card.isConnected || !isCurrent() || pendingDecisions.has(decisionKey) || (approving && !canApprove)) return;
        if (approving && privateFields && !privateFields.form.reportValidity()) return;
        const localFields = approving ? privateFields?.values() : undefined;
        pendingDecisions.add(decisionKey);
        decisions.forEach((control) => { control.disabled = true; });
        setReviewStatus("");
        try {
          const res = await fetch(`/api/actions/${encodeURIComponent(action.id)}/${button.dataset.decision}`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" },
            body: JSON.stringify({ sessionId: cardSession, localFields }),
            signal: AbortSignal.timeout(15000),
          });
          const lostSession = await sessionUnavailable(res);
          if (!isCurrent()) {
            if (res.ok || lostSession) {
              await pollPendingActions(lostSession ? { expiredSession: cardSession } : {}, true);
            }
            return;
          }
          if (lostSession) {
            clearReviewQueue();
            await pollPendingActions({
              expiredSession: cardSession,
              message: "Session expired. Review the refreshed queue before deciding again.",
            }, true);
          } else if (privateFields && (res.status === 422 || res.status === 403 && (await res.clone().json().catch(() => ({}))).code === "PRESCRIBER_REQUIRED")) {
            const error = await res.json().catch(() => ({}));
            card.querySelector(".assign-status").textContent = error.error ?? "Check the private details and try again.";
          } else if (res.status === 401 || res.status === 403) {
            clearReviewQueue();
            setReviewStatus("Access to the review queue was denied.");
          } else if (res.status === 409 && (await res.json().catch(() => ({}))).code === "conflict") {
            // #34: nothing was saved because the record changed after the proposal.
            clearReviewQueue();
            await pollPendingActions({ message: "This record changed since the proposal; review the current record." }, true);
          } else if (res.ok || res.status === 404) {
            clearReviewQueue();
            await pollPendingActions(res.ok ? {} : { message: "This proposal is no longer available." }, true);
          } else {
            throw new Error("Decision outcome could not be confirmed.");
          }
        } catch {
          if (!isCurrent()) return;
          clearReviewQueue();
          await pollPendingActions({ message: "Decision outcome could not be confirmed. Review the queue before trying again." }, true);
        } finally {
          pendingDecisions.delete(decisionKey);
          // A refresh may have replaced the card while this request was pending.
          if (cardSession === sessionId) {
            const currentCard = document.getElementById(card.id);
            currentCard?.querySelectorAll("[data-decision]").forEach((control) => {
              control.disabled = control.dataset.decision === "approve" && currentCard.dataset.canApprove === "false";
            });
          }
        }
      });
    });
    pendingActions.appendChild(card);
  });
}

retryReview.addEventListener("click", () => pollPendingActions({}));
setInterval(pollPendingActions, 1500);

// ---------- Admin audit history (existing redacted API only) ----------
const historyPanel = document.getElementById("historyPanel");
const historyFilters = document.getElementById("historyFilters");
const historyBody = document.getElementById("historyRows");
const historyStatus = document.getElementById("historyStatus");
const historyMore = document.getElementById("historyMore");
const historyExports = document.getElementById("historyExports");
const historyOrderButton = document.getElementById("historyOrder");
const historyOrderText = document.getElementById("historyOrderText");
const historyRequests = createRequestGate();
let historyCursor = null;
let historySearch = {};
let historyEvents = [];
let historyGeneration = 0;
let historyOrder = "desc"; // History opens newest first; the API default (asc) is never relied on.
let historyOpener;

// Conversation tabs are built here so the History panel remains the single entry point.
const historyEventsPanel = document.createElement("div");
historyEventsPanel.id = "historyEventsPanel";
for (const child of [...historyPanel.children].slice(1)) historyEventsPanel.append(child);
historyPanel.append(historyEventsPanel);
const historyTabs = document.createElement("div");
historyTabs.setAttribute("role", "tablist");
historyTabs.setAttribute("aria-label", "History views");
historyTabs.innerHTML = `<button type="button" role="tab" id="historyEventsTab" aria-controls="historyEventsPanel" aria-selected="true">Events</button>
  <button type="button" role="tab" id="conversationTab" aria-controls="conversationPanel" aria-selected="false" hidden>Agent conversations</button>`;
historyPanel.insertBefore(historyTabs, historyEventsPanel);
historyEventsPanel.setAttribute("role", "tabpanel");
historyEventsPanel.setAttribute("aria-labelledby", "historyEventsTab");
const conversationPanel = document.createElement("div");
conversationPanel.id = "conversationPanel";
conversationPanel.hidden = true;
conversationPanel.setAttribute("role", "tabpanel");
conversationPanel.setAttribute("aria-labelledby", "conversationTab");
conversationPanel.innerHTML = `<form id="conversationFilters" class="history-filters">
  <label>Patient ID <input name="patientId" maxlength="128"></label>
  <label>Visit ID <input name="visitId" maxlength="128"></label>
  <label>Agent <select name="agent"><option value="">All</option><option>clinic</option><option>rx-recommendation</option></select></label>
  <label>Kind <select name="kind"><option value="">All</option><option>request</option><option>response</option><option>validation</option><option>error</option></select></label>
  <label>From <input type="datetime-local" name="from"></label><label>To <input type="datetime-local" name="to"></label>
  <button type="submit">Apply filters</button></form>
  <p id="conversationChain" role="status"></p><p id="conversationStatus" role="status" aria-live="polite"></p>
  <div id="conversationList"></div><button type="button" id="conversationMore" hidden>More conversations</button>
  <button type="button" id="conversationBack" hidden>Back to conversations</button>
  <div id="conversationMessages"></div><button type="button" id="conversationMessagesMore" hidden>More messages</button>`;
historyPanel.append(conversationPanel);
const conversationTab = document.getElementById("conversationTab");
const eventsTab = document.getElementById("historyEventsTab");
const conversationFilters = document.getElementById("conversationFilters");
const conversationList = document.getElementById("conversationList");
const conversationMessages = document.getElementById("conversationMessages");
const conversationStatus = document.getElementById("conversationStatus");
const conversationMore = document.getElementById("conversationMore");
const conversationMessagesMore = document.getElementById("conversationMessagesMore");
const conversationBack = document.getElementById("conversationBack");
const conversationRequests = createRequestGate();
let conversationCursor = null;
let conversationSearch = {};
let selectedConversation = null;
let conversationAfter = 0;
function chooseHistoryTab(conversations) {
  historyRequests.cancel(); conversationRequests.cancel();
  historyEventsPanel.hidden = conversations;
  conversationPanel.hidden = !conversations;
  conversationTab.setAttribute("aria-selected", String(conversations));
  eventsTab.setAttribute("aria-selected", String(!conversations));
}
function conversationChain(chain) {
  const banner = document.getElementById("conversationChain");
  banner.textContent = chain.ok ? `Agent message chain intact · ${chain.count} messages checked.` : `Alert: agent message chain broken at row ${chain.brokenAt}: ${chain.reason}`;
  banner.setAttribute("role", chain.ok ? "status" : "alert");
}
async function loadConversations(reset = false) {
  if (reset) {
    conversationCursor = null; selectedConversation = null; conversationAfter = 0;
    conversationSearch = Object.fromEntries([...new FormData(conversationFilters)].filter(([, value]) => value));
    for (const key of ["from", "to"]) if (conversationSearch[key]) conversationSearch[key] = new Date(conversationSearch[key]).toISOString();
    conversationList.replaceChildren(); conversationMessages.replaceChildren();
  }
  conversationList.hidden = false; conversationFilters.hidden = false; conversationBack.hidden = true;
  conversationMessagesMore.hidden = true;
  const request = conversationRequests.begin();
  conversationMore.disabled = true; conversationMore.hidden = true;
  conversationStatus.textContent = "Loading conversations…";
  try {
    const query = new URLSearchParams({ ...conversationSearch, limit: "100", ...(conversationCursor ? { cursor: conversationCursor } : {}) });
    const res = await fetch(`/api/audit/agent-conversations?${query}`, { headers: { "X-Requested-With": "vet-agent" }, signal: request.signal });
    if (!res.ok) throw new Error(await historyFailure(res));
    const page = await res.json(); if (!request.isCurrent()) return;
    conversationChain(page.chain);
    for (const row of page.items) {
      const item = document.createElement("p");
      const open = document.createElement("button"); open.type = "button";
      open.dataset.conversationId = row.conversationId;
      open.textContent = `${new Date(row.startedAt).toLocaleString()} · ${row.fromAgent} → ${row.toAgent} · Patient: ${row.patientId ?? "unknown"} · Visit: ${row.visitId ?? "unknown"} · Initiator: ${row.initiator.type} ${row.initiator.id ?? "unknown"} · ${row.outcome}`;
      open.addEventListener("click", () => openConversation(row.conversationId));
      item.append(open); conversationList.append(item);
    }
    conversationCursor = page.page.nextCursor; conversationMore.hidden = !conversationCursor;
    conversationStatus.textContent = conversationList.children.length ? `${conversationList.children.length} conversations shown · newest first` : "No matching conversations.";
  } catch (error) { if (request.isCurrent()) conversationStatus.textContent = error.message; }
  finally { if (request.isCurrent()) conversationMore.disabled = false; }
}
async function openConversation(id, more = false) {
  selectedConversation = id;
  if (!more) { conversationAfter = 0; conversationMessages.replaceChildren(); }
  conversationList.hidden = true; conversationFilters.hidden = true; conversationMore.hidden = true;
  conversationBack.hidden = false; conversationMessagesMore.hidden = true;
  conversationStatus.textContent = "Loading messages…";
  const request = conversationRequests.begin();
  try {
    const query = new URLSearchParams({ conversationId: id, afterSeq: String(conversationAfter), limit: "100" });
    const res = await fetch(`/api/audit/agent-messages?${query}`, { headers: { "X-Requested-With": "vet-agent" }, signal: request.signal });
    if (!res.ok) throw new Error(await historyFailure(res));
    const page = await res.json(); if (!request.isCurrent()) return;
    conversationChain(page.chain);
    for (const row of page.items) {
      const article = document.createElement("article");
      article.dataset.messageId = row.messageId;
      // #56 MA-14 hop tree: indented by depth with the parent message. Rows written before hops existed have neither.
      const hop = Number.isInteger(row.depth) && row.depth >= 1 && row.depth <= 2;
      if (hop) { article.dataset.depth = String(row.depth); article.classList.add(`hop-depth-${row.depth}`); }
      const heading = document.createElement("h3"); heading.textContent = `${row.seq} · ${row.kind} · ${row.fromAgent} → ${row.toAgent}`;
      const identifiers = document.createElement("pre");
      identifiers.textContent = `Message ID: ${row.messageId}\nHash: ${row.hash}\nPrevious hash: ${row.prevHash}`
        + (hop ? `\nHop depth ${row.depth} · Parent message: ${row.parentMessageId ?? "none (started by the clinic system)"}` : "");
      const text = document.createElement("pre"); text.textContent = row.content;
      article.append(heading, identifiers, text); conversationMessages.append(article);
    }
    conversationAfter = page.page.nextAfterSeq;
    conversationMessagesMore.hidden = page.items.length < 100;
    conversationStatus.textContent = `${conversationMessages.children.length} messages shown in order.`;
  } catch (error) { if (request.isCurrent()) conversationStatus.textContent = error.message; }
}
conversationTab.addEventListener("click", () => { if (staffRole !== "admin") return; chooseHistoryTab(true); loadConversations(true); });
eventsTab.addEventListener("click", () => { chooseHistoryTab(false); startHistorySearch(); });
conversationFilters.addEventListener("submit", (event) => { event.preventDefault(); loadConversations(true); });
conversationMore.addEventListener("click", () => loadConversations());
conversationBack.addEventListener("click", () => loadConversations(true));
conversationMessagesMore.addEventListener("click", () => openConversation(selectedConversation, true));

// The toggle is pressed when the panel shows oldest first.
function setHistoryOrder(order) {
  historyOrder = order;
  historyOrderButton.setAttribute("aria-pressed", String(order === "asc"));
  historyOrderText.textContent = order === "asc" ? "Oldest first" : "Newest first";
}
const orderLabel = () => (historyOrder === "asc" ? "oldest first" : "newest first");

function addHistoryButton(parent, recordId, label, accessibleLabel) {
  if (!capabilities.auditRead) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ghost-btn history-btn";
  button.textContent = label;
  button.setAttribute("aria-label", accessibleLabel);
  button.addEventListener("click", () => {
    historyOpener = button;
    conversationTab.hidden = staffRole !== "admin";
    chooseHistoryTab(false);
    historyFilters.reset();
    historyFilters.elements.recordId.value = recordId;
    setHistoryOrder("desc");
    historyPanel.hidden = false;
    historyExports.hidden = !capabilities.auditExport;
    document.getElementById("historyTitle").focus();
    startHistorySearch();
  });
  parent.appendChild(button);
}

async function historyFailure(res) {
  if (res.status === 403) return "You don't have permission to view history";
  return describeFailure(res); // Includes the existing unavailable and export-refusal messages.
}

// A new search, filter or order always restarts paging from the first page of a new snapshot.
function startHistorySearch() {
  historyGeneration++;
  historySearch = Object.fromEntries(new FormData(historyFilters));
  historyCursor = null;
  historyEvents = [];
  historyBody.innerHTML = "";
  loadHistory();
}

async function loadHistory() {
  // Starting a request cancels any earlier one; a stale completion, error or finally changes nothing.
  const request = historyRequests.begin();
  const order = historyOrder;
  historyMore.disabled = true;
  historyMore.hidden = !historyCursor;
  historyStatus.textContent = "Loading history…";
  try {
    const query = historyQuery(historySearch, { cursor: historyCursor, order });
    const res = await fetch(`/api/audit/history?${query}`, { headers: { "X-Requested-With": "vet-agent" }, signal: request.signal });
    if (!request.isCurrent()) return;
    if (!res.ok) throw new Error(await historyFailure(res));
    const page = await res.json();
    if (!request.isCurrent()) return;
    historyEvents.push(...page.items);
    historyBody.innerHTML = historyRows(historyEvents, escapeHtml);
    historyCursor = page.page.nextCursor;
    historyMore.hidden = !historyCursor;
    historyStatus.textContent = historyEvents.length ? `${historyEvents.length} events shown · ${orderLabel()}` : historyCursor ? "No matching events yet. Load more to continue searching." : "No matching events.";
  } catch (error) {
    if (request.isCurrent()) historyStatus.textContent = error.message;
  } finally {
    if (request.isCurrent()) historyMore.disabled = false;
  }
}

historyFilters.addEventListener("submit", (event) => { event.preventDefault(); startHistorySearch(); });
historyMore.addEventListener("click", loadHistory);
historyOrderButton.addEventListener("click", () => {
  setHistoryOrder(historyOrder === "asc" ? "desc" : "asc");
  startHistorySearch();
});
document.getElementById("closeHistory").addEventListener("click", () => {
  historyPanel.hidden = true;
  conversationRequests.cancel();
  conversationMessages.replaceChildren();
  historyRequests.cancel();
  historyGeneration++;
  historyEvents = [];
  historyBody.innerHTML = "";
  historyOpener?.focus();
});

historyExports.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-history-format]");
  if (!button || !capabilities.auditExport) return;
  const generation = historyGeneration;
  button.disabled = true;
  try {
    // Export the visible search, excluding paging cursors; the API bounds/refuses whole windows.
    const format = button.dataset.historyFormat;
    const res = await fetch(`/api/audit/export?${historyQuery(historySearch, { format })}`, { headers: { "X-Requested-With": "vet-agent" } });
    if (!res.ok) throw new Error(await historyFailure(res));
    const blob = await res.blob();
    if (generation !== historyGeneration) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `audit-history.${format}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    historyStatus.textContent = "Export downloaded.";
  } catch (error) {
    if (generation === historyGeneration) historyStatus.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

// ---------- Init ----------

setStatus("ready", "ready");
refreshPatients();
ensureSession().catch(() => {});
