// Only filter names accepted by the existing tenant-scoped audit routes are sent.
export function historyQuery(filters, { cursor, format } = {}) {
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
    if (cursor) query.set("cursor", cursor);
  }
  return query.toString();
}

export function historyRows(events, escapeHtml) {
  return events.map((event) => {
    const cells = [event.timestamp ?? "Unknown", `${event.executor?.type ?? "unknown"} / ${event.executor?.id ?? "unknown"}`,
      event.action, event.target ? `${event.target.type} / ${event.target.id ?? "unknown"}` : event.scope?.recordIds?.join(", ") ?? "—", event.outcome];
    // The details contain exactly the already-redacted projectEvent returned by the API.
    return `<tr>${cells.map((value) => `<td>${escapeHtml(value)}</td>`).join("")}<td><details><summary>Details</summary><pre>${escapeHtml(JSON.stringify(event, null, 2))}</pre></details></td></tr>`;
  }).join("");
}
