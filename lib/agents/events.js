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

// #57: a staff "Re-run" is the one job event that is not a record transition.
export const STAFF_EVENT = "staff.requested";
export const JOB_EVENTS = Object.freeze([...TRIGGER_EVENTS, STAFF_EVENT]);
const EVENT_ID = /^[A-Za-z0-9_-]{1,128}$/;
const AGENT_ID = /^[a-z][a-z0-9-]{0,63}$/;
// #57 (AC1): the id of the job one trigger of one committed change queues for one agent. A pure function of the change's
// audit event id, the trigger and the agent, so the same (event, agent) can only ever name one job row.
export function jobKey(eventId, event, agentId) {
  if (typeof eventId !== "string" || !EVENT_ID.test(eventId)) throw new TypeError("jobKey: invalid event id");
  if (!TRIGGER_EVENTS.includes(event)) throw new TypeError("jobKey: not a record event");
  if (typeof agentId !== "string" || !AGENT_ID.test(agentId)) throw new TypeError("jobKey: invalid agent id");
  return `${eventId}:${event}:${agentId}`;
}
