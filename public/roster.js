// #138 DB-05 admin roster page. Talks only to /api/admin/veterinarians (admin-only, audited by the server). The DEA
// number is never shown back: rows show the server's masked value, and a blank DEA field on edit keeps the stored one.
// The pure helpers are exported for the UI contract test (test/roster-ui.test.js); the page wires itself when loaded.
// The list is paged by the server (100 rows, X-Next-Offset); every page is loaded, and a roster that cannot be loaded
// completely is not shown at all (never a shortened list presented as the whole roster).
import { collectPages, withOffset } from "./paging.js";

const LIST = "/api/admin/veterinarians";
export const INCOMPLETE_ROSTER = "The roster could not be loaded completely; reload to try again.";
const FIELDS = ["name", "specialty", "staffId", "deaRegistration", "deaExpiresAt"];
const OPTIONAL = new Set(["specialty", "staffId", "deaRegistration", "deaExpiresAt"]);
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// New entry: only filled roster fields.
export function createPayload(values) {
  return Object.fromEntries(FIELDS.filter((field) => typeof values[field] === "string" && values[field] !== "").map((field) => [field, values[field]]));
}

// Edit: the changed fields (a blank optional field clears it) plus the revision the admin edited.
export function editPayload(changes, revision) {
  const body = {};
  for (const [field, value] of Object.entries(changes)) {
    if (field === "active") body.active = value === true;
    else if (FIELDS.includes(field)) body[field] = OPTIONAL.has(field) && value === "" ? null : value;
  }
  return { ...body, expectedRevision: revision };
}

export function rosterRowHtml(vet) {
  const toggle = vet.active
    ? `<button type="button" data-action="deactivate" data-id="${escapeHtml(vet.id)}" data-revision="${escapeHtml(vet.revision)}">Deactivate</button>`
    : `<button type="button" data-action="reactivate" data-id="${escapeHtml(vet.id)}" data-revision="${escapeHtml(vet.revision)}">Reactivate</button>`;
  return `<tr data-id="${escapeHtml(vet.id)}" class="${vet.active ? "" : "inactive"}">
    <td>${escapeHtml(vet.name)}</td><td>${escapeHtml(vet.specialty)}</td><td>${escapeHtml(vet.staffId)}</td>
    <td>${escapeHtml(vet.deaRegistrationMasked)}</td><td>${escapeHtml(vet.deaExpiresAt)}</td><td>${vet.active ? "Active" : "Inactive"}</td>
    <td><button type="button" data-action="edit" data-id="${escapeHtml(vet.id)}" data-revision="${escapeHtml(vet.revision)}">Edit</button> ${toggle}</td></tr>`;
}

// Every page of the admin list. A refused first page (for example 403) keeps the server's own message.
async function loadRoster() {
  const get = (url) => fetch(url, { headers: { "X-Requested-With": "vet-agent" } });
  const first = await get(LIST);
  if (!first.ok) {
    const data = await first.json().catch(() => ({}));
    throw Object.assign(new Error(data.error || `Request failed (${first.status})`), { refused: true });
  }
  try { return await collectPages(first, (offset) => get(withOffset(LIST, offset))); }
  catch { throw new Error(INCOMPLETE_ROSTER); }
}

async function api(path, { method = "GET", body } = {}) {
  const response = await fetch(path, {
    method, headers: { "X-Requested-With": "vet-agent", ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

function wire() {
  const table = document.querySelector("#roster-table tbody");
  const status = document.getElementById("roster-status");
  const form = document.getElementById("roster-form");
  const title = document.getElementById("roster-form-title");
  const input = (id) => document.getElementById(id);
  let rows = [];
  const say = (message) => { status.textContent = message; };
  async function load() {
    try {
      rows = await loadRoster();
      table.innerHTML = rows.map(rosterRowHtml).join("");
    } catch (error) {
      rows = []; // fail closed: no partial roster, and no stale rows to edit
      table.innerHTML = "";
      say(error.message);
    }
  }
  // The native reset (Clear, or reset() after a save) empties the visible fields; its listener only leaves edit mode.
  // It must never reset again: that re-queued resets forever and erased whatever the admin typed next.
  const leaveEditMode = () => { input("vet-id").value = ""; input("vet-revision").value = ""; title.textContent = "Add a veterinarian"; };
  const reset = () => form.reset();
  table.addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button) return;
    const vet = rows.find((row) => row.id === button.dataset.id);
    if (!vet) return;
    if (button.dataset.action === "edit") {
      input("vet-id").value = vet.id; input("vet-revision").value = String(vet.revision);
      input("vet-name").value = vet.name; input("vet-specialty").value = vet.specialty ?? ""; input("vet-staff-id").value = vet.staffId ?? "";
      input("vet-dea").value = ""; input("vet-dea-expires").value = vet.deaExpiresAt ?? "";
      title.textContent = `Edit ${vet.name}`;
      return;
    }
    try {
      await api(`${LIST}/${encodeURIComponent(vet.id)}`, { method: "POST", body: editPayload({ active: button.dataset.action === "reactivate" }, vet.revision) });
      say(`${vet.name} ${button.dataset.action === "reactivate" ? "reactivated" : "deactivated"}.`);
    } catch (error) { say(error.message); }
    await load();
  });
  form.addEventListener("reset", leaveEditMode);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const values = { name: input("vet-name").value, specialty: input("vet-specialty").value, staffId: input("vet-staff-id").value,
      deaRegistration: input("vet-dea").value, deaExpiresAt: input("vet-dea-expires").value };
    const id = input("vet-id").value;
    try {
      if (id) {
        const vet = rows.find((row) => row.id === id);
        const changes = Object.fromEntries(Object.entries(values).filter(([field, value]) => field !== "deaRegistration" && (vet?.[field] ?? "") !== value));
        if (values.deaRegistration) changes.deaRegistration = values.deaRegistration; // blank keeps the stored DEA number
        await api(`${LIST}/${encodeURIComponent(id)}`, { method: "POST", body: editPayload(changes, Number(input("vet-revision").value)) });
        say("Saved.");
      } else {
        await api(LIST, { method: "POST", body: createPayload(values) });
        say("Added.");
      }
      reset();
    } catch (error) { say(error.message); }
    await load();
  });
  load();
}

if (typeof document !== "undefined") wire();
