// MA-15: the closed list of record transitions that can start an agent. Derived from the committed before/after pair,
// so saving a record again, or approving an agent's own draft, is not an event.
export const TRIGGER_EVENTS = Object.freeze(["visit.checked_in", "visit.closed", "followup.scheduled"]);

export function recordEvents(type, before, after) {
  if (type !== "visit") return [];
  const events = [];
  if (after.status === "checked-in" && before?.status !== "checked-in") events.push("visit.checked_in");
  if (after.status === "closed" && before && before.status !== "closed") events.push("visit.closed");
  const [was, is] = [before?.followUp, after.followUp];
  if (is?.scheduled === true && (was?.scheduled !== true || (is.date && is.date !== was.date))) events.push("followup.scheduled");
  return events;
}
