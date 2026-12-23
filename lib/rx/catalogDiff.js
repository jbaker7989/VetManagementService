// Deterministic CFR-keyed changes; text excerpts are centered on the first changed character.
const FIELDS = ["name", "route", "species", "prescriptionOnly", "text", "applications"];
function textExcerpt(oldText, newText) {
  let index = 0;
  while (index < Math.min(oldText.length, newText.length) && oldText[index] === newText[index]) index++;
  const start = Math.max(0, index - 80);
  const excerpt = (text) => `${start ? "…" : ""}${text.slice(start, start + 280)}${text.length > start + 280 ? "…" : ""}`;
  return { old: excerpt(oldText), new: excerpt(newText) };
}
export function diffCatalogs(oldCatalog, newCatalog) {
  const old = new Map(oldCatalog.drugs.map((drug) => [drug.cfr, drug]));
  const next = new Map(newCatalog.drugs.map((drug) => [drug.cfr, drug]));
  const sorted = (keys) => [...keys].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const added = sorted(next.keys()).filter((cfr) => !old.has(cfr));
  const removed = sorted(old.keys()).filter((cfr) => !next.has(cfr));
  const withdrawn = [], changed = [];
  for (const cfr of sorted(next.keys())) {
    const before = old.get(cfr), after = next.get(cfr);
    if (!before) continue;
    if (after.status === "withdrawn" && before.status !== "withdrawn") withdrawn.push(cfr);
    const fields = {};
    for (const key of FIELDS) {
      if (JSON.stringify(before[key]) === JSON.stringify(after[key])) continue;
      fields[key] = key === "text" ? textExcerpt(before.text ?? "", after.text ?? "") : { old: before[key] ?? null, new: after[key] ?? null };
    }
    if (Object.keys(fields).length) changed.push({ cfr, fields });
  }
  const noticeAdditions = [], newlyWithdrawn = [];
  for (const cfr of sorted(next.keys())) {
    const before = old.get(cfr), after = next.get(cfr);
    if (after.status === "withdrawn" && before?.status !== "withdrawn") newlyWithdrawn.push(cfr);
    for (const notice of after.notices ?? []) if (!(before?.notices ?? []).some((n) => n.id === notice.id)) {
      noticeAdditions.push({ cfr, noticeId: notice.id, kind: notice.kind });
    }
  }
  return { added, removed, withdrawn, changed,
    notices: { newlyWithdrawn, added: noticeAdditions, unmatched: [] },
    totals: { old: old.size, new: next.size, added: added.length, removed: removed.length, withdrawn: withdrawn.length, changed: changed.length },
    removalPercentage: old.size ? removed.length / old.size * 100 : 0 };
}
const escape = (value) => String(value).replace(/[&<>|`*_[\]\\]/g, (char) => `&#${char.charCodeAt(0)};`).replace(/\r?\n/g, " ");
export function renderCatalogDiff(diff) {
  const lines = ["# Catalog diff", "", `Records: ${diff.totals.old} → ${diff.totals.new}. Removed: ${diff.removalPercentage.toFixed(2)}%.`, ""];
  for (const key of ["added", "removed", "withdrawn"]) {
    lines.push(`## ${key} (${diff[key].length})`, "", ...diff[key].map((cfr) => `- ${escape(cfr)}`), "");
  }
  lines.push(`## changed (${diff.changed.length})`, "");
  for (const item of diff.changed) {
    lines.push(`- ${escape(item.cfr)}`);
    for (const [field, values] of Object.entries(item.fields)) lines.push(`  - ${field}: ${escape(JSON.stringify(values.old))} → ${escape(JSON.stringify(values.new))}`);
  }
  if (diff.notices) {
    lines.push("", "## Newly withdrawn", "", ...diff.notices.newlyWithdrawn.map((cfr) => `- ${escape(cfr)}`),
      "", "## New notices", "", ...diff.notices.added.map((row) => `- ${escape(row.cfr)}: ${escape(row.kind)} ${escape(row.noticeId)}`),
      "", "## Unmatched notices", "", ...diff.notices.unmatched.map((row) => `- ${escape(JSON.stringify(row))}`));
  }
  if (diff.sourceDisagreements) {
    lines.push("", `## Source disagreements (${diff.sourceDisagreements.length})`, "",
      ...diff.sourceDisagreements.map((row) => `- ${escape(row.kind)}: ${escape(row.cfr ?? "no CFR")} / ${escape(row.applicationNumber ?? "no application")}: ${escape(row.detail)}`));
    lines.push("", "## Importers", "", escape(JSON.stringify(diff.importers)), "", "## Cross-check unmatched rows", "",
      ...["unmatchedGreenBook", "unmatchedCfr"].flatMap((key) => (diff.crossCheck?.[key] ?? []).map((row) => `- ${key}: ${escape(JSON.stringify(row))}`)));
  }
  return lines.join("\n") + "\n";
}
