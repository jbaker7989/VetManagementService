// #196 CLN-01: prescription state and history derived from a visit record. Pure and browser-safe (no imports).
// lib/prescriptionHistory.js is canonical; public/prescriptionHistory.js is a byte-identical copy for the visit view (public/app.js), enforced by
// test/prescription-corrections-unit.test.js, so the server and the page read one representation. Edit both together.
//
// visit.medications is append-only and never rewritten. visit.prescriptionCorrections is an append-only list written only
// by the store's correctPrescription:
//   { id, kind: "void" | "amend", index, name, prescribedAt, replacementIndex, reason, prescribedBy, signedOffBy, correctedAt,
//     controlledEntryId }
// A correction applies to the entry at `index` only while that entry still has the recorded name and prescribedAt (a #53
// forced removal can shift positions); otherwise it is an orphan: kept in the history, never used for state.

const list = (value) => (Array.isArray(value) ? value : []);
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function matches(medications, correction) {
  if (!isObject(correction) || !Number.isSafeInteger(correction.index)) return false;
  const entry = medications[correction.index];
  return isObject(entry) && entry.name === correction.name && entry.prescribedAt === correction.prescribedAt;
}

// One item per medication position: { index, state: "current" | "voided" | "superseded", correction, replacedBy, replaces }.
export function prescriptionStates(visit) {
  const medications = list(visit?.medications);
  const states = medications.map((_entry, index) => ({ index, state: "current", correction: null, replacedBy: null, replaces: null }));
  for (const correction of list(visit?.prescriptionCorrections)) {
    if (!matches(medications, correction)) continue;
    const item = states[correction.index];
    if (item.correction) continue; // the first correction is the one that took effect
    item.correction = correction;
    item.state = correction.kind === "amend" ? "superseded" : "voided";
    const replacement = correction.kind === "amend" && Number.isSafeInteger(correction.replacementIndex) ? states[correction.replacementIndex] : null;
    if (replacement && correction.replacementIndex > correction.index) {
      item.replacedBy = correction.replacementIndex;
      replacement.replaces = correction.index;
    }
  }
  return states;
}

export function currentMedications(visit) {
  const medications = list(visit?.medications);
  return prescriptionStates(visit).filter((item) => item.state === "current").map((item) => medications[item.index]);
}

export function orphanCorrections(visit) {
  const medications = list(visit?.medications);
  return list(visit?.prescriptionCorrections).filter((correction) => !matches(medications, correction));
}

const who = (c) => `${c.prescribedBy ?? "unknown prescriber"}${c.signedOffBy ? ` (signed off by ${c.signedOffBy})` : ""}`;
const entryLabel = (index) => `entry ${index + 1}`;

// Plain text lines for one entry's history (the page sets them with textContent; never parse them as HTML).
export function historyLines(visit, index) {
  const states = prescriptionStates(visit);
  const item = states[index];
  if (!item) return [];
  const lines = [];
  if (item.replaces !== null) {
    const source = states[item.replaces].correction;
    lines.push(`Replaces ${entryLabel(item.replaces)} (amended ${source.correctedAt} by ${who(source)}): ${source.reason}`);
  }
  if (item.correction) {
    const c = item.correction;
    lines.push(item.state === "voided"
      ? `Voided ${c.correctedAt} by ${who(c)}: ${c.reason}`
      : `Superseded ${c.correctedAt} by ${item.replacedBy === null ? "a replacement" : entryLabel(item.replacedBy)}, ${who(c)}: ${c.reason}`);
  }
  return lines;
}
