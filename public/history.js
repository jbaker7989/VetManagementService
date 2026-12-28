export function visitHistoryDateLabel({ id, scheduledAt, checkedInAt, createdAt }) {
  const timestamp = scheduledAt ?? checkedInAt ?? createdAt;
  if (typeof timestamp !== "string") return id;
  // A date-only value is a calendar day: build it in local time, because Date parses it as UTC midnight.
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(timestamp);
  const date = day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : new Date(timestamp);
  if (day && (date.getFullYear() !== Number(day[1]) || date.getMonth() !== Number(day[2]) - 1 || date.getDate() !== Number(day[3]))) return id;
  return Number.isNaN(date.getTime()) ? id : date.toLocaleDateString();
}

// Only filter names accepted by the existing tenant-scoped audit routes are sent. Searches may name an
// explicit order (asc/desc, #37); exports never do, because export always keeps ascending sequence order.
export function historyQuery(filters, { cursor, format, order } = {}) {
  if (order !== undefined && order !== "asc" && order !== "desc") throw new Error("History order must be oldest or newest first.");
  const query = new URLSearchParams();
  for (const name of ["from", "to", "action", "actorId", "outcome", "recordId"]) {
    const value = filters[name]?.trim();
    if (!value) continue;
    if (name === "from" || name === "to") {
      const date = new Date(value);
      if (!Number.isFinite(date.getTime())) throw new Error("Enter a valid date range.");
      query.set(name, date.toISOString());
    } else query.set(name, value);
  }
  if (query.has("from") && query.has("to") && query.get("from") > query.get("to")) throw new Error("From must not be after To.");
  if (format) query.set("format", format);
  else {
    query.set("limit", "100");
    if (order) query.set("order", order);
    if (cursor) query.set("cursor", cursor);
  }
  return query.toString();
}

const who = (p) => `${p?.type ?? "unknown"} / ${p?.id ?? "unknown"}`;
const recorded = (p) => p && typeof p === "object" && p.attribution !== "not_recorded" && (p.id || p.type);

// For agent changes the executor is the system principal; the staff who asked for and approved the
// change are the initiator and reviewer, so they are shown too when the event recorded them.
export function actorLabel(event) {
  const parts = [who(event.executor)];
  if (recorded(event.initiator)) parts.push(`requested by ${who(event.initiator)}`);
  if (recorded(event.reviewer)) parts.push(`approved by ${who(event.reviewer)}`);
  return parts.join(" · ");
}

export function historyRows(events, escapeHtml) {
  return events.map((event) => {
    const cells = [event.timestamp ?? "Unknown", actorLabel(event),
      event.action, event.target ? `${event.target.type} / ${event.target.id ?? "unknown"}` : event.scope?.recordIds?.join(", ") ?? "—", event.outcome];
    // The details contain exactly the already-redacted projectEvent returned by the API.
    return `<tr>${cells.map((value) => `<td>${escapeHtml(value)}</td>`).join("")}<td><details><summary>Details</summary><pre>${escapeHtml(JSON.stringify(event, null, 2))}</pre></details></td></tr>`;
  }).join("");
}

// One History request at a time: starting a request (or cancelling) aborts the previous fetch and makes
// its late completion, error or loading update stale, so an old order or search can never overwrite the
// current one.
export function createRequestGate(Controller = globalThis.AbortController) {
  let current = null;
  const stop = () => { current?.controller.abort(); current = null; };
  return {
    begin() {
      stop();
      const request = { controller: new Controller() };
      current = request;
      return { signal: request.controller.signal, isCurrent: () => current === request };
    },
    cancel: stop,
  };
}
