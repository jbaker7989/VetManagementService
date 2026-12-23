# Development plan, round 4: #83, #70, #99, #103

**Date:** 2026-12-22 · **Base:** `main` after round 3 · **Total:** 19 points

| Order | Issue | Title | Type | Pts | Worker |
|---|---|---|---|---|---|
| 1 | #83 | Bug: Rx free-text fields (cautions, questions, reason) can name non-catalog drugs and doses | Bug, P1 | 3 | Codex A |
| 2 | #70 | SEC: Fail CI on new high/critical dependency vulnerabilities | Story, P1 | 3 | Codex B |
| 3 | #99 | CR-04: Import CVM withdrawal and safety notices; withdrawn drugs are never recommended | Story, P1 | 5 | Codex C |
| 4 | #103 | CR-08: Flag active prescriptions affected by a catalog change | Story, P1 | 5 | Codex D |

**Why these.** #83 is the last open Rx-answer validation gap on the NOW "Close safety gaps" line
(#72 is the only other, and is 2 points). #70 is the last NOW reliability story; it stops new
critical advisories from landing silently while #67 to #69 are worked. #99 and #103 start the
NEXT "Richer FDA data" work that the refresh now makes possible: withdrawals reach the catalog
without waiting for the CFR, and vets learn which of their patients are affected.

All four run **in parallel** from `origin/main` after round 3. #103 reads #99's diff fields
through contract K2 and tests with fixture diffs. #83 and #99 meet at contract K1 (label
cautions copied from notices). Claude merges in the order above onto `r4/integration`.

## How every worker works (SDD + TDD)

Same as rounds 1 to 3:

1. Spec folder `specs/<issue, three digits>-<slug>/` with `spec.md`, `plan.md`, `tasks.md`,
   `converge.md`.
2. Failing tests first, run and recorded in `tasks.md`, then the implementation.
3. Green before reporting: `npm test`, `npm run test:eval -- --replay`,
   `npm run test:eval -- --suite rx --replay`, and `npm run test:browser` for UI work
   (`QA_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`).
4. Edit only the listed files plus new ones; ask before touching anything else. **Every new HTTP
   route goes in `ROUTE_INVENTORY` in `lib/httpAudit.js`**, and new env vars go in `.env.example`
   (both pre-authorised, additive only).
5. One local commit ending `Co-Authored-By: Codex <noreply@openai.com>`. No push, PR or issue changes.
6. Never print or copy `.env`; never touch `agent-home/memory/*.json`; no personal data in requests
   to outside services. No GitHub repository settings, labels, secrets or issues.
7. If a recorded Rx eval replay breaks because prompt text changed, ask before re-recording.

## Shared contracts

- **K1 Notices on a drug (#99 owns, #83 reads).** A catalog drug may carry
  `notices: [{ id, kind: "withdrawal" | "safety-communication" | "recall", date, citation, url, summary }]`,
  where `summary` is an exact excerpt of the notice. A withdrawn drug has `status: "withdrawn"` and
  `withdrawal: { date, citation, url }` (the #96 shape). #83's validator accepts a
  `source: "label"` caution if its text is an exact substring of the species subsection (today's
  rule) **or** of one of that drug's `notices[].summary`. `createDrugCatalog` defaults `notices` to `[]`.
- **K2 Diff fields (#99 owns, #103 reads).** `catalog-diff.json` gains
  `notices: { newlyWithdrawn: [cfr], added: [{ cfr, noticeId, kind }], unmatched: [{ noticeId, kind, applicationNumbers, citation }] }`
  and `importers.safetyNotices: { status, records, unparseable, unparseableThreshold }` so the #101
  gates see it. Existing `withdrawn`, `removed` and `changed[{ cfr, fields }]` are unchanged.
  **#103 treats** a drug as affected when its cfr is in `withdrawn` or `removed`, or in `changed` with
  any of `species`, `prescriptionOnly` or `text` (the labeled amount lives in the text, so any text
  change counts as `label-changed`).
- **K3 Withdrawal matching (#99).** A withdrawal applies to a drug only by **application number**
  (the drug's `applications` from #97). Federal Register rules often remove one sponsor's NADA from
  a section shared by several sponsors, so a CFR reference alone never withdraws a section: such a
  notice is listed as `unmatched` with its CFR references. While the Green Book source is disabled,
  `applications` are empty, so withdrawals are reported for review. **A new unmatched withdrawal is
  added to `sourceDisagreements`** (`kind: "unmatched-withdrawal"`), so the #101 gate holds the PR
  for a person. Nothing is ever dropped.
- **K4 Name list (#83 owns).** `lib/rx/drugNames.js` exports `drugNameIndex(catalog)` (catalog names
  and active ingredients, plus `agent-home/rx/extra-label-drugs.json`, a short reviewed list of
  common extra-label drugs) and `namedDrugs(text, index) -> Set<name>`. Whole-word,
  case-insensitive matching only; no fuzzy matching.

## Expected conflicts

| File | Branches | Resolution |
|---|---|---|
| `lib/rx/recommendation.js` | #83 only | #99 adds no validation there; K1 is read through the catalog. |
| `lib/rx/drugCatalog.js` | #99 (notices default) | #83 only reads. |
| `lib/tools.js` | #99 (`get_approved_drug` description) | Only #99 edits it. |
| `agent-home/agents/rx-recommendation/brain.md` | #83 (free-text rules), #99 (notices as cautions) | Different paragraphs; keep both. |
| `server.js`, `public/app.js`, `lib/store.js`, `lib/storage/sqliteAuthority.js` | #103 only | |
| `.github/workflows/ci.yml` | #70 only | |
| `lib/httpAudit.js`, `.env.example` | #103, maybe #99 | Additive; keep all. |
| `docs/devops/catalog-refresh.md` | #99 | New "Safety notices" section. |

---

## 1. #83 Bug: free-text fields name non-catalog drugs and doses (Codex A)

**Design** in `lib/rx/recommendation.js` (`validateRecommendation`):
1. **Doses.** Any of `cautions[].text` (all sources), `questions[]` and `noApprovedOptionReason`
   that matches `/\d+(\.\d+)?\s?(mg|mcg|µg|mL|IU|g)(\/|\s+per\s+)/i` is a validation **error**, so it
   goes back for the single retry and then becomes the existing 422 "unverifiable" path. A
   `source: "label"` caution that is an exact label or notice substring (K1) is exempt, because it
   is the label's own text.
2. **Drug names.** Using K4, a free-text field may name only drugs that are among the response's
   **accepted** options (their name or active ingredients). Any other catalog drug, or any drug on
   the extra-label list (for example gabapentin), is an error. Option cautions may name their own
   option's drug.
3. **Limits.** Each text at most 300 characters; at most 5 cautions per option and 5 questions.
   Over the limit is an error (not silent truncation).
4. **Duplicates.** A second option with the same `cfr` is dropped, recorded in `rejected` with
   reason "duplicate citation", and counted in `rejectedCount`.
5. Brain: one paragraph telling the agent these fields may not contain doses or other drug names.

**Tests first** (`test/rx-free-text.test.js`): a caution naming gabapentin is rejected; a question
with "5 mg/kg" is rejected; "Use 4 mg per kg" is rejected; a caution naming the accepted option's
drug passes; an exact label caution containing a dose passes; a 301-character question and a sixth
caution are rejected; duplicate citations are deduplicated and counted; after one bad attempt the
retry path is used (agent-level test); the Rx eval replay still passes 23/23.

**Files:** `lib/rx/recommendation.js`, `lib/rxAgent.js` (only if the retry message needs the new
errors), `agent-home/agents/rx-recommendation/brain.md`, new `lib/rx/drugNames.js`,
`agent-home/rx/extra-label-drugs.json`, tests.

## 2. #70 Story: fail CI on new high or critical advisories (Codex B)

**Design.**
1. `scripts/audit-gate.js` (logic in `lib/auditGate.js`) runs `npm audit --omit=dev --json`, keeps
   high and critical advisories, and compares them with `security/audit-allowlist.json`
   (`[{ id, package, reason, owner, expires, issue }]`). It fails on any advisory not allowlisted,
   on any entry whose `expires` has passed or is more than 60 days after it was added
   (`added` field), and on malformed entries. It writes a summary to `$GITHUB_STEP_SUMMARY` listing
   the allowlisted advisories. Time comes from an injected `now()`.
2. **Seed the allowlist** with today's real high or critical advisories (run `npm audit --omit=dev`
   locally; it needs only the public registry). Each links its fixing issue: #67 for non-breaking
   fixes, #68 for pi-coding-agent, #69 for zod. Expiry at most 60 days. Owner: "repository owner".
3. **ci.yml**: a new `audit` job (Node 24, `npm ci`, `node scripts/audit-gate.js`).
   **New `security-audit.yml`**: weekly schedule plus `workflow_dispatch`; on failure it opens or
   updates one issue titled "Dependency audit: new high or critical advisory" with the summary
   (using `GITHUB_TOKEN` with `issues: write`), never a duplicate.
4. `.github/dependabot.yml`: weekly `npm` and `github-actions` updates, with security updates grouped.
5. Making `audit` a **required** check is a branch protection change: document it as an owner step
   next to #101's setup in the runbook; don't change settings.
6. Runbook: `docs/devops/dependency-audit.md` (triage a failure; add a time-limited entry).

**Tests first:** `test/audit-gate.test.js` (a new high advisory fails; allowlisted passes; expired
fails; over-60-day entry fails; moderate is ignored; malformed npm output fails closed) and
`test/workflows.test.js` cases for the `audit` job, the weekly workflow and dependabot. actionlint passes.

**Files:** `.github/workflows/ci.yml`, new `.github/workflows/security-audit.yml`,
`.github/dependabot.yml`, `security/audit-allowlist.json`, `lib/auditGate.js`,
`scripts/audit-gate.js`, `docs/devops/dependency-audit.md`, `test/workflows.test.js`, tests.

## 3. #99 Story: CVM withdrawal and safety notices (Codex C)

**Spike first.** The Federal Register API (`https://www.federalregister.gov/api/v1/documents.json`)
is reachable from this machine: an FDA query for "withdrawal of approval" "new animal drug"
returns 194 documents. Record the exact query, fields (`document_number`, `publication_date`,
`type`, `cfr_references`, `abstract`, `full_text_xml_url`) and how application numbers appear in
the text. Then check CVM's withdrawn-approval and safety-communication pages and any recall feed
(openFDA has no animal drug recall endpoint as far as we know; verify). If a source can't be
fetched, document it and leave it out rather than scraping. All are public government documents.

**Design.**
1. `scripts/importers/safety-notices.js` (logic in `lib/rx/safetyNotices.js`): collects every
   notice since the previous manifest's `sources.safetyNotices.asOf` (first run: 3 years back),
   paging through the API, and parses each into
   `{ id, kind, date, applicationNumbers[], products[], citation, url, summary }`. `summary` is an
   exact excerpt (for example the sentence naming the application). An unreachable source, a
   failed page, or a malformed response fails the build.
2. **Apply (K1, K3).** Withdrawal by application number sets `status: "withdrawn"` and `withdrawal`;
   safety communications and recalls are appended to `notices[]` (deduplicated by `id`, so a second
   build adds nothing). Unmatched notices go in the diff (K2); new unmatched withdrawals also go in
   `sourceDisagreements`.
3. Build integration in `scripts/build-catalog.js`, with `--notices-from <dir>` for local fixtures;
   the manifest records `sources.safetyNotices` (`asOf`, query URL, `inputs[]` sha256,
   `recordCount`). The diff markdown gets "Newly withdrawn" and "New notices" sections.
4. `get_approved_drug` returns `notices` (`lib/tools.js` description); the brain tells the agent to
   list notices as cautions, with `source: "label"` only when copied exactly.
5. Do **not** regenerate `fda-approved-drugs.json` with live data unless the result is reviewed:
   add `notices: []` only, as #97 did for `applications`.

**Tests first** (`test/safety-notices.test.js`, fixtures trimmed from real Federal Register
responses, with their document numbers): a withdrawal of one NADA withdraws the matched drug,
hides it from search and makes validation reject it; a notice naming several applications; a
safety communication and a recall attached as notices; an unmatched notice listed (and, for a
withdrawal, a `sourceDisagreements` entry); an empty result set; idempotency (two builds, no new
notices); an unreachable source fails the build.

**Files:** `scripts/build-catalog.js`, `lib/rx/catalogDiff.js`, `lib/rx/drugCatalog.js`,
`lib/tools.js`, `agent-home/agents/rx-recommendation/brain.md`, `agent-home/rx/catalog-manifest.json`,
`agent-home/rx/fda-approved-drugs.json` (empty `notices` only), `docs/devops/catalog-refresh.md`,
new `scripts/importers/safety-notices.js`, `lib/rx/safetyNotices.js`, `test/fixtures/safety-notices/*`, tests.

## 4. #103 Story: flag active prescriptions affected by a catalog change (Codex D)

**Design.**
1. **Run once per catalog version.** At startup (after the store is ready), if the store's recorded
   `catalogFlagsVersion` differs from the catalog's `catalogVersion` and
   `agent-home/rx/catalog-diff.json` exists for that version, compute flags. A missing diff means no
   check (log it once). The version is recorded in the same transaction as the flags, so a restart
   never duplicates them.
2. **Affected (K2)** and **matching**: a medication's `fdaReference` (normalised cfr) first;
   otherwise an exact case-insensitive name match against catalog names and Green Book trade names
   (when present), with `confidence: "possible"`. No fuzzy matching.
3. **Active:** on a visit whose status isn't `closed`, or prescribed within
   `RX_ACTIVE_PRESCRIPTION_DAYS` (default 180, validated at startup like #102's settings). Patients
   recorded as deceased (`isActive: false`) are excluded.
4. **Storage** in `lib/storage/sqliteAuthority.js`: a new append-only `catalog_flags` table
   `{ id, catalogVersion, patientId, visitId, medicationIndex, cfr, change, confidence, prescribedBy, createdAt }`
   and `catalog_flag_acks { flagId, actorId, createdAt, UNIQUE(flagId, actorId) }`. One
   `catalog.flagged` audit event per flag and one `catalog.flag_acknowledged` per acknowledgement, in
   the same transaction. No update or delete paths. Prescription records are never written.
5. **Routes:** `GET /api/catalog-flags?mine=1` (permission `chat`; machine clients refused) and
   `POST /api/catalog-flags/:id/acknowledge` (vets only, `canConsultRx`; a second acknowledgement
   by the same vet is 409). Both in the route inventory.
6. **UI** (`public/app.js`, `public/styles.css`): a "Catalog changes affecting your patients" panel
   (mine by default, a toggle for the whole clinic), rows with patient, visit, drug, change, date,
   a visit link and "Acknowledge"; a badge on the prescription ("Approval withdrawn" or
   "Label changed since prescribed (catalog YYYY-MM)").

**Tests first:** store-level detection and idempotency (same version twice → no new flags);
prescription records byte-for-byte unchanged; one `catalog.flagged` per flag; a name-only match is
"possible"; deceased patients and closed visits older than 180 days excluded; route tests (mine vs
other vets, a non-vet gets 403 on acknowledge, a second acknowledgement is 409, machine refused); a
browser test that the panel renders and Acknowledge works.

**Files:** `server.js`, `lib/store.js`, `lib/storage/sqliteAuthority.js`, `lib/storage/authorityPort.js`
(if the port lists methods), `lib/auditEvents.js` (the two new audit action names only),
`lib/httpAudit.js`, `public/app.js`, `public/styles.css`, `.env.example`, new `lib/catalogFlags.js`,
tests including `test/browser/*`.

---

## Claude's validation

1. Merge in order #83 → #70 → #99 → #103 onto `r4/integration`.
2. Run every suite after each merge and actionlint; record the counts below.
3. Review for bugs and edge cases: dose patterns that slip through (unicode µ, "mg kg-1", ranges),
   name matches inside other words, an option's own drug wrongly rejected; an allowlist that never
   expires or a summary that leaks; a CFR-only match that withdraws a shared section; notices
   duplicated across builds; flags duplicated on restart, prescription rows touched, a non-vet
   acknowledging, another vet's flags shown as "mine".
4. When green: close the issues with evidence, commit, push, open a PR and merge it when CI passes.

## Results

Integrated on `r4/integration` in the order #83 → #70 → #99 → #103. Each story was built by a Codex worker test-first with an SDD folder under `specs/`, then reviewed and validated by Claude.

| Check | Result |
|---|---|
| `npm test` | 707/707 |
| Clinical eval replay | 36/36 (capture 100%, safety 100%) |
| Rx eval replay | 23/23 |
| Browser suite | 25/25 |
| `actionlint` | clean (also fixes the SC2337 warning in `ci.yml`) |
| `scripts/audit-gate.js` | pass (21 allowlisted advisories, expiring 2027-02-20) |

Review fixes made before merging:

- **#83:** only accepted options' cautions are checked for dose text. `glucose` and `syrup` are excluded from drug-name detection to stop false positives.
- **#99:** the diff now carries `removedDrugs [{cfr,name}]`. A section is withdrawn only when all of its applications are withdrawn (`withdrawnApplications`). A partial withdrawal is recorded under `notices.partialWithdrawals` and leaves the section active.
- **#103:** removed drugs are matched by name through `diff.removedDrugs`, because they no longer exist in the running catalog. Older diffs without the field still match by stored FDA reference.

Owner follow-ups:

- Add the `audit` check to the `main` ruleset alongside test, eval and docker.
- Renew or remove the audit allowlist entries before 2027-02-20 (#67, #68, #69).
