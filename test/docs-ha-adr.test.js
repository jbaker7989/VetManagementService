// #177 HA-01: the consistency and availability ADR is a decision every later HA story builds toward, so its shape is
// tested like code: the required sections and dependency rows exist, the runbook points to it instead of the old
// "Single replica" constraint, and every relative link a reader follows from the runbook through the ADR resolves.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ADR = "docs/devops/adr-ha-01-consistency-and-availability.md";
const RUNBOOK = "docs/devops/production-runbook.md";
const GAP = "docs/product/02-planning-and-alignment/gap-analysis-2026-12-25.md";
const ISSUES = "https://github.com/jbaker7989/VetManagementService/issues/";

const read = (path) => readFileSync(resolve(ROOT, path), "utf8");

// ---------- Markdown helpers (unit-tested below) ----------

// Strip fenced code blocks so headings, tables and links inside examples are not counted.
export const stripCode = (md) => md.replace(/^```[\s\S]*?^```/gm, "");

// GitHub-style heading anchor: lower case, drop punctuation except spaces and hyphens, spaces to hyphens.
export const slug = (heading) =>
  heading.trim().toLowerCase().replace(/[`*_]/g, "").replace(/[^\p{L}\p{N}\s-]/gu, "").replace(/\s/g, "-");

// Every heading with its level, text and the body up to the next heading of the same or a higher level.
export function headings(md) {
  const lines = stripCode(md).split(/\r?\n/);
  const found = [];
  lines.forEach((line, index) => {
    const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) found.push({ level: m[1].length, text: m[2], index });
  });
  return found.map((h, i) => {
    const next = found.slice(i + 1).find((o) => o.level <= h.level);
    return { level: h.level, text: h.text, body: lines.slice(h.index + 1, next ? next.index : lines.length).join("\n") };
  });
}

export const section = (md, pattern) => headings(md).find((h) => pattern.test(h.text));

// Rows of the first pipe table in `md`, as arrays of trimmed cells, header first, separator dropped.
export function tableRows(md) {
  const rows = [];
  for (const line of stripCode(md).split(/\r?\n/)) {
    if (!/^\s*\|/.test(line)) { if (rows.length) break; continue; }
    const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim());
    if (cells.every((c) => /^:?-{3,}:?$/.test(c))) continue;
    rows.push(cells);
  }
  return rows;
}

// Inline Markdown links [text](target), excluding images' alt-only use and code spans.
export function links(md) {
  const text = stripCode(md).replace(/`[^`\n]*`/g, "");
  return [...text.matchAll(/(?<!!)\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map((m) => ({ text: m[1], target: m[2] }));
}

export const isRelative = (target) => !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(target);

// Resolve one relative link from `fromFile` (repo-relative); returns a problem string or null.
export function linkProblem(fromFile, target) {
  const [path, anchor] = target.split("#");
  const absolute = path ? resolve(ROOT, dirname(fromFile), decodeURIComponent(path)) : resolve(ROOT, fromFile);
  if (!absolute.startsWith(ROOT)) return `${target} leaves the repository`;
  if (!existsSync(absolute)) return `${target} does not exist (from ${fromFile})`;
  if (anchor && absolute.endsWith(".md")) {
    const anchors = headings(readFileSync(absolute, "utf8")).map((h) => slug(h.text));
    if (!anchors.includes(anchor)) return `${target}: no heading #${anchor} in ${relative(ROOT, absolute)}`;
  }
  return null;
}

// ---------- Unit: helpers ----------

test("unit: Markdown helpers parse headings, tables, links and anchors", () => {
  const md = [
    "# Title", "## Status", "Proposed", "## Decision", "### CAP choice", "text", "## Consequences", "after",
    "```", "## Not a heading", "[not](a-link.md)", "```",
    "| A | B |", "|---|:---:|", "| 1 | x \\| y |", "| 2 | z |", "", "| other | table |",
    "See [ADR](adr.md#decision), [web](https://example.com), [here](#status) and ![img](pic.png) and `[code](c.md)`.",
  ].join("\n");
  assert.deepEqual(headings(md).map((h) => h.text), ["Title", "Status", "Decision", "CAP choice", "Consequences"]);
  assert.match(section(md, /^Decision$/).body, /CAP choice[\s\S]*text/);
  assert.doesNotMatch(section(md, /^Decision$/).body, /after/);
  assert.deepEqual(tableRows(md), [["A", "B"], ["1", "x \\| y"], ["2", "z"]]);
  assert.deepEqual(links(md).map((l) => l.target), ["adr.md#decision", "https://example.com", "#status"]);
  assert.deepEqual(links(md).filter((l) => isRelative(l.target)).map((l) => l.target), ["adr.md#decision"]);
  assert.equal(slug("Per-dependency behaviour (target)"), "per-dependency-behaviour-target");
  assert.equal(slug("RPO and RTO: `clinic` database"), "rpo-and-rto-clinic-database");
  assert.match(linkProblem(ADR, "no-such-file.md"), /does not exist/);
  assert.match(linkProblem(ADR, "../../../outside.md"), /leaves the repository|does not exist/);
  assert.equal(linkProblem(RUNBOOK, "production-runbook.md#constraints"), null);
  assert.match(linkProblem(RUNBOOK, "production-runbook.md#no-such-heading"), /no heading/);
});

// ---------- Unit: the ADR itself ----------

test("unit: the ADR exists with status, context, decision, consequences and alternatives considered", () => {
  assert.ok(existsSync(resolve(ROOT, ADR)), `${ADR} must exist`);
  const md = read(ADR);
  assert.match(headings(md)[0]?.text ?? "", /^ADR HA-01\b/, "the title names the ADR");
  for (const name of [/^Status$/, /^Context$/, /^Decision$/, /^Consequences$/, /^Alternatives considered$/]) {
    const s = section(md, name);
    assert.ok(s && s.level === 2, `missing level-2 section ${name}`);
    assert.ok(s.body.trim().length > 40, `section ${name} is empty`);
  }
  const status = section(md, /^Status$/).body;
  assert.match(status, /\bAccepted\b/, "the decision is accepted");
  assert.match(status, /product owner/i);
  assert.match(status, /2026-12-25/);
  assert.match(status, /#177|issues\/177/);
});

test("unit: the CAP decision is consistency first: one PostgreSQL primary, serializable, fail closed, no split writes", () => {
  const decision = section(read(ADR), /^Decision$/).body;
  assert.match(decision, /consisten\w+ (?:to|over) availability/i);
  assert.match(decision, /one PostgreSQL primary/i);
  assert.match(decision, /serializable/i);
  assert.match(decision, /fails? closed/i);
  assert.match(decision, /never accepted on both sides of a split/i);
  assert.match(decision, /"?Partition tolerant"? here means[^.]*behaves correctly[^.]*recovers by itself/i);
  assert.match(decision, /does not mean[^.]*accepting writes/i);
});

const DEPENDENCIES = [
  { name: /PostgreSQL/, see: /records unavailable, nothing was saved/i, extra: [/503/, /cached for writing later|nothing is cached/i, /readiness fails/i] },
  { name: /OIDC|sign-in provider/i, see: /sign-in/i, extra: [/existing sessions continue until they expire/i] },
  { name: /Model provider/i, see: /unavailable/i, extra: [/fails? over to the second provider or region/i, /if all (?:providers )?are down/i, /chat/i, /intake/i, /Ask Rx/i, /deterministic/i, /retry/i, /HA-09|#185|issues\/185/] },
  { name: /Archive storage/i, see: /./, extra: [/queue[sd]? in the database/i, /alert/i, /deletes nothing/i] },
  { name: /Mail|delivery/i, see: /./, extra: [/outbox/i] },
  { name: /FDA/, see: /./, extra: [/active catalog version/i, /catalog[- ]age warning/i] },
];

test("unit: the per-dependency table has one complete row for each dependency", () => {
  const s = section(read(ADR), /per-dependency/i);
  assert.ok(s, "a per-dependency behaviour section exists");
  const [header, ...rows] = tableRows(s.body);
  assert.ok(header, "the section has a table");
  const want = [/dependency/i, /what fails/i, /what staff see/i, /what keeps working/i, /recover/i];
  assert.equal(header.length, want.length, `columns: ${header.join(" | ")}`);
  header.forEach((cell, i) => assert.match(cell, want[i]));
  for (const dep of DEPENDENCIES) {
    const matching = rows.filter((r) => dep.name.test(r[0]));
    assert.equal(matching.length, 1, `exactly one row for ${dep.name}`);
    const row = matching[0];
    assert.equal(row.length, header.length, `row ${row[0]} has every column`);
    row.forEach((cell, i) => assert.ok(cell.length > 0, `row ${row[0]} column ${header[i]} is empty`));
    assert.match(row[2], dep.see, `${row[0]}: what staff see`);
    for (const pattern of dep.extra) assert.match(row.join(" "), pattern, `${row[0]} mentions ${pattern}`);
  }
  assert.equal(rows.length, DEPENDENCIES.length, "no unexpected dependency rows");
});

const targets = () => {
  const s = section(read(ADR), /^Targets/i);
  assert.ok(s, "a targets section exists");
  return s.body;
};

test("unit: targets are decided by the product owner: whole service incl. AI, 24x7, monthly, 99.99%, no maintenance exclusion", () => {
  const body = targets();
  assert.match(body, /decided by the product owner on 2026-12-25/i);
  assert.doesNotMatch(body, /\bproposed\b/i, "targets are decided, not proposed");
  assert.match(body, /whole service[^.]*AI features included|AI features included[^.]*whole service/i);
  assert.match(body, /24×7|24x7|24\/7/);
  assert.match(body, /measured monthly/i);
  assert.match(body, /successful requests/i);
  assert.match(body, /30-second synthetic probe/i);
  assert.match(body, /whole-region loss is excluded[^.]*disaster recovery/i);
  assert.match(body, /99\.99\s?%[^\n]*monthly|monthly[^\n]*99\.99\s?%/i);
  assert.doesNotMatch(body, /99\.9\s?%(?!9)/, "the superseded 99.9% target is gone");
  assert.match(body, /4 minutes 23 seconds/i);
  assert.match(body, /52\.6 minutes a year/i);
  assert.match(body, /maintenance is not excluded/i);
  assert.match(body, /no downtime[^.]*HA-05[^.]*HA-06|HA-05[^.]*HA-06[^.]*no downtime/i);
  assert.doesNotMatch(body, /48 hours/i, "no announced-maintenance exclusion");
});

test("unit: targets: MTTR, MTTD, MTTA and MTBF", () => {
  const body = targets();
  assert.match(body, /MTTR[^\n]*≤ 5 minutes[^\n]*≤ 2 minutes[^\n]*automated failover/i);
  assert.match(body, /MTTD[^\n]*≤ 1 minute/i);
  assert.match(body, /MTTA[^\n]*acknowledge[^\n]*≤ 5 minutes/i);
  assert.match(body, /MTBF[^\n]*user-facing incidents[^\n]*≥ 35 days/i);
});

test("unit: targets: RPO/RTO for the database, app servers, region disaster and archive", () => {
  const body = targets();
  const rows = tableRows(body);
  const header = rows[0].map((c) => c.toLowerCase());
  const rpo = header.findIndex((c) => /\brpo\b/.test(c));
  const rto = header.findIndex((c) => /\brto\b/.test(c));
  assert.ok(rpo > 0 && rto > 0, "RPO and RTO columns");
  const row = (pattern) => { const r = rows.slice(1).find((x) => pattern.test(x[0])); assert.ok(r, `a row for ${pattern}`); return r; };
  const db = row(/clinic database/i);
  assert.match(db[rto], /≤ 2 minutes/);
  assert.match(db.join(" "), /automatic failover[^\n]*asynchronous standby[^\n]*another zone/i);
  assert.match(db.join(" "), /HA-07/);
  assert.match(db[rpo], /≤ 5 minutes/);
  assert.match(db.join(" "), /replication lag[^\n]*(?:alerted[^\n]*bounded|bounded[^\n]*alerted)/i);
  assert.match(db.join(" "), /WAL/);
  assert.match(db.join(" "), /#145|issues\/145/);
  assert.match(db.join(" "), /point-in-time recovery[^\n]*35 days/i);
  assert.match(db.join(" "), /restore drill every quarter/i);
  assert.doesNotMatch(db.join(" "), /(?<!a)synchronous standby|near zero/i, "the superseded synchronous-standby RPO is gone");
  const app = row(/app servers/i);
  assert.match(app.join(" "), /at least 3 replicas across 3 zones/i);
  assert.match(app[rto], /\b0\b|zero/i);
  const region = row(/region disaster/i);
  assert.match(region[0], /outside the SLO/i);
  assert.match(region[rto], /≤ 1 hour/);
  assert.match(region[rpo], /≤ 5 minutes/);
  assert.match(region.join(" "), /second region[^\n]*WAL archive/i);
  const archive = row(/^archive/i);
  assert.match(archive[rpo], /24 hours/);
  assert.match(archive[rto], /4 hours/);
});

test("unit: targets: AI features at 99.99%, latency, deploys, capacity and the error budget policy", () => {
  const body = targets();
  const ai = body.split(/\r?\n/).filter((l) => /AI features|model provider|live evaluation/i.test(l)).join(" ");
  assert.match(ai, /AI features at 99\.99\s?%/i);
  assert.match(ai, /at least two model providers or regions[^.]*automatic failover/i);
  assert.match(body, /Ask Rx[^.]*clinical model[^.]*pass its live evaluation before it can serve/i);
  assert.match(body, /every provider is down[^.]*deterministic screens and approvals keep working[^.]*counts against the budget/i);
  assert.match(body, /Reads p95 < 300 ms/i);
  assert.match(body, /Saves and approvals p95 < 500 ms, p99 < 1 s/i);
  assert.match(body, /rollback ≤ 2 minutes/i);
  assert.match(body, /change failure rate under 5\s?%/i);
  assert.match(body, /N\+1 at peak[^.]*50\s?% CPU headroom/i);
  assert.match(body, /error budget/i);
  assert.match(body, /feature releases pause/i);
});

test("unit: the gap statement names the closing stories and the filed AI-failover story HA-10 (#214) with acceptance criteria", () => {
  const md = read(ADR);
  const gap = section(md, /^Today's deployment/i);
  assert.ok(gap, "a section states how today's deployment compares with the targets");
  assert.match(gap.body, /single[- ]replica[^.]*does not meet/i);
  for (const id of ["HA-02", "HA-03", "HA-04", "HA-05", "HA-06", "HA-07", "HA-08", "OBS-01", "OBS-02", "OBS-03", "OBS-04", "#145"]) {
    assert.ok(gap.body.includes(id), `the gap names ${id}`);
  }
  assert.match(gap.body, /AI[- ]failover gap|AI features[^.]*gap/i);
  assert.ok(gap.body.includes(`HA-10 ([#214](${ISSUES}214))`), "the gap names the filed story HA-10 (#214)");
  assert.doesNotMatch(gap.body, /no story covers it/i);
  const story = section(md, /^Story HA-10\b/);
  assert.ok(story, "a section for the filed story HA-10 exists");
  assert.equal(section(md, /^Proposed story/i), undefined, "the section no longer calls the story proposed");
  assert.match(story.text, /model provider failover|AI.*failover/i, "the story has a title");
  assert.match(story.body, /new scope/i);
  assert.match(story.body, /\bfiled as\b/i);
  assert.ok(story.body.includes(`(${ISSUES}214)`), "the story links issue #214");
  assert.ok(story.body.includes(`(${ISSUES}170)`), "the story is under HA-001 (#170)");
  assert.doesNotMatch(story.body, /not (?:yet )?filed|to be filed|\bproposed\b/i, "the story is filed, not proposed");
  const criteria = story.body.split(/\r?\n/).filter((l) => /^\s*- \[ \]/.test(l));
  assert.ok(criteria.length >= 4, "at least four acceptance criteria");
  const all = criteria.join(" ");
  assert.match(all, /two model providers or regions/i);
  assert.match(all, /automatic(?:ally)? fail/i);
  assert.match(all, /live evaluation/i);
  assert.match(all, /deterministic screens and approvals/i);
  assert.match(all, /test/i);
});

const HA_STORIES = [
  ["HA-02", 178], ["HA-03", 179], ["HA-04", 180], ["HA-05", 181],
  ["HA-06", 182], ["HA-07", 183], ["HA-08", 184], ["HA-09", 185],
];
// HA-10 (#214) was filed on 2026-12-26 from the ADR's AI-failover gap; it is not in the 2026-12-25 gap analysis.
const MAPPED_STORIES = [...HA_STORIES, ["HA-10", 214]];

test("unit: the story mapping gives the property each of HA-02 to HA-10 delivers", () => {
  const s = section(read(ADR), /story mapping/i);
  assert.ok(s, "a story mapping section exists");
  const [header, ...rows] = tableRows(s.body);
  assert.ok(header.some((c) => /property/i.test(c)), "a property column");
  for (const [id, issue] of MAPPED_STORIES) {
    const row = rows.find((r) => r[0].includes(id));
    assert.ok(row, `a row for ${id}`);
    assert.ok(row[0].includes(`${ISSUES}${issue})`), `${id} links issue #${issue}`);
    assert.ok(row.slice(1).every((c) => c.length > 10), `${id} states its property`);
  }
});

// ---------- Integration: the ADR across the runbook and the gap analysis ----------

test("integration: the runbook replaces the Single replica constraint with a pointer to the ADR and HA-02 to HA-07", () => {
  const runbook = read(RUNBOOK);
  const constraints = section(runbook, /^Constraints$/);
  assert.ok(constraints, "the runbook keeps its Constraints section");
  assert.doesNotMatch(runbook, /\*\*Single replica\.\*\*/, "the old Single replica constraint is gone");
  const pointer = links(constraints.body).find((l) => l.target.split("#")[0] === "adr-ha-01-consistency-and-availability.md");
  assert.ok(pointer, "the Constraints section links the ADR");
  assert.equal(linkProblem(RUNBOOK, pointer.target), null);
  for (const [id, issue] of HA_STORIES.slice(0, 6)) {
    assert.ok(constraints.body.includes(id), `the pointer names ${id}`);
    assert.ok(constraints.body.includes(`${ISSUES}${issue})`), `the pointer links #${issue}`);
  }
  assert.match(constraints.body, /two app containers[^.]*(?:must not|never)[^.]*(?:share|same)[^.]*SQLite volume|never run two app containers on the same (?:SQLite )?volume/i,
    "the factual SQLite volume warning stays");
});

test("integration: the gap analysis marks HA-01 done with a link to the ADR and corrects the backlog hygiene list", () => {
  const gap = read(GAP);
  const row = gap.split(/\r?\n/).find((l) => /^\|/.test(l) && /HA-01 \(#177\)/.test(l));
  assert.ok(row, "the HA-01 finding row exists");
  assert.match(row, /\bDone\b/i);
  const adrLink = links(row).find((l) => l.target.endsWith("adr-ha-01-consistency-and-availability.md"));
  assert.ok(adrLink, "the HA-01 row links the ADR");
  assert.equal(linkProblem(GAP, adrLink.target), null);

  const hygiene = section(gap, /^Backlog hygiene/);
  assert.ok(hygiene, "the backlog hygiene section exists");
  assert.match(hygiene.body, /2026-12-25/);
  assert.match(hygiene.body, /#138, #142 and #131[^\n]*closed/i);
  assert.doesNotMatch(hygiene.body, /appear to be done/i);
  const open = hygiene.body.split(/\r?\n/).find((l) => /#57/.test(l));
  assert.ok(open, "a line for the issues that remain open");
  assert.match(open, /#57[–-]#63/);
  assert.match(open, /#68/);
  assert.match(open, /#69/);
  assert.match(open, /remain open/i);
  assert.match(open, /comments? list what is left/i);
});

// ---------- End-to-end: a reader starts at the runbook and follows every link ----------

test("e2e: from the runbook, the ADR is reachable and every relative link in it resolves, anchors included", () => {
  const pointer = links(read(RUNBOOK)).find((l) => l.target.startsWith("adr-ha-01-consistency-and-availability.md"));
  assert.ok(pointer, "the runbook links the ADR");
  const adrPath = relative(ROOT, resolve(ROOT, dirname(RUNBOOK), pointer.target.split("#")[0]));
  assert.equal(adrPath, ADR);
  const relativeLinks = links(read(adrPath)).filter((l) => isRelative(l.target) || l.target.startsWith("#"));
  assert.ok(relativeLinks.length >= 4, "the ADR cites the runbook, gap analysis and related docs");
  const problems = relativeLinks.map((l) => linkProblem(adrPath, l.target)).filter(Boolean);
  assert.deepEqual(problems, []);
  const cited = new Set(relativeLinks.map((l) => relative(ROOT, resolve(ROOT, dirname(adrPath), l.target.split("#")[0] || adrPath))));
  for (const doc of [RUNBOOK, GAP]) assert.ok(cited.has(doc), `the ADR cites ${doc}`);
  // Every HA issue number the ADR links matches the gap analysis' story table, so the two documents agree.
  const gap = read(GAP);
  for (const [id, issue] of HA_STORIES) assert.ok(gap.includes(`${id} (#${issue})`), `gap analysis maps ${id} to #${issue}`);
  for (const l of links(read(adrPath)).filter((l) => l.target.startsWith(ISSUES))) {
    assert.match(l.target, /\/issues\/\d+$/, `${l.target} is an issue link`);
  }
});
