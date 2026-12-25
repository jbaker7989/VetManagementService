// Configuration selects capabilities, never implementations. All write tools in
// lib/tools.js call the supplied propose callback; no direct-store write exists.
export const TOOL_ALLOWLIST = Object.freeze({
  list_patients: Object.freeze({ access: "read" }),
  find_patient: Object.freeze({ access: "read" }),
  upsert_patient: Object.freeze({ access: "write", gate: "propose" }),
  list_visits: Object.freeze({ access: "read" }),
  upsert_visit: Object.freeze({ access: "write", gate: "propose" }),
  search_approved_drugs: Object.freeze({ access: "read" }),
  get_approved_drug: Object.freeze({ access: "read" }),
});
