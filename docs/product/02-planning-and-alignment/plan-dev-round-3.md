# Development plan, round 3: #78, #97, #101, #102

**Date:** 2026-12-22 · **Base:** `main` after round 2 (PR #106, `f339840`) · **Total:** 16 points

| Order | Issue | Title | Type | Pts | Worker |
|---|---|---|---|---|---|
| 1 | #78 | SEC: MCP server saves patient, visit and prescription changes without staff approval | Bug, P1 security | 5 | Codex A |
| 2 | #102 | CR-07: Warn on a stale FDA catalog after 190 days and block Ask Rx after 365 | Story, P1 | 3 | Codex B |
| 3 | #97 | CR-02: Import the FDA Green Book and cross-check approvals against the eCFR | Story, P1 | 5 | Codex C |
| 4 | #101 | CR-06: Auto-merge refresh PRs behind safety gates | Story, P0 | 3 | Codex D |

**Why these.** They are the rest of the NOW roadmap after round 2. #78 is the last open item on
the "No Rx at a clinic before #78, #48 and #49" rule: while MCP can save without approval, the #48
prescribing-vet check can be bypassed. #97, #101 and #102 finish the core catalog refresh, which
must run on its own from 1 July 2027 (roadmap rule 6). Round 4 takes #70, #99, #103 and bug #83.

All four run **in parallel** from `origin/main`. #101 depends on #97's diff fields, so it codes
against contract K1 and tests with fixtures. Claude merges in the order above onto
`r3/integration`, runs every suite after each merge, reviews for bugs and edge cases, then closes
the issues, pushes and merges the PR when CI passes.

## How every worker works (SDD + TDD)

Same as rounds 1 and 2 (`plan-dev-round-1.md`):

1. Spec folder `specs/<issue, three digits>-<slug>/` (for example `specs/078-mcp-approval/`) with
   `spec.md`, `plan.md`, `tasks.md`, `converge.md`.
2. Failing tests first, run and recorded in `tasks.md`, then the implementation.
3. Green before reporting: `npm test`, `npm run test:eval -- --replay`,
   `npm run test:eval -- --suite rx --replay`, and `npm run test:browser` for UI work
   (`QA_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`).
4. Edit only the listed files plus new ones; ask before touching anything else. **Every new HTTP
   route goes in `ROUTE_INVENTORY` in `lib/httpAudit.js`** (pre-authorised).
5. One local commit ending `Co-Authored-By: Codex <noreply@openai.com>`. No push, PR or issue changes.
6. Never print or copy `.env`; never touch `agent-home/memory/*.json`; no personal data in requests
   to outside services.
7. No GitHub repository settings changes (rulesets, branch protection, Apps, secrets). Those are
   owner actions; document them instead.

## Shared contracts

- **K1 Source cross-check (#97 owns, #101 reads).** `catalog-diff.json` gains:
  ```json
  {
    "sourceDisagreements": [
      { "kind": "status-conflict" | "new-green-book-only" | "new-cfr-only",
        "cfr": "520.1234" | null, "applicationNumber": "141-123" | null, "detail": "..." }
    ],
    "importers": {
      "greenBook": { "records": 0, "matched": 0, "unmatched": 0, "unparseable": 0, "unparseableThreshold": 0 },
      "ecfr":      { "records": 0, "unparseable": 0, "unparseableThreshold": 0 }
    },
    "crossCheck": { "unmatchedGreenBook": [ ... ], "unmatchedCfr": [ ... ] }
  }
  ```
  **Decision:** only *status conflicts* and *one-source approvals that are new in this build* are
  `sourceDisagreements`. Long-standing one-source rows go in `crossCheck` (reported, never dropped,
  not a gate). Otherwise the gate would trip on every run and nothing could auto-merge.
- **K2 Gates (#101 owns).** `lib/rx/catalogGates.js` exports
  `evaluateGates(diff, { minDrugs = 500, maxRemovalPercent = 5 }) -> { pass, gates: [{ id, tripped, reason }] }`.
  Gate ids: `large-removal` (removed + withdrawn, as a percentage of the old count, `> 5`),
  `count-floor` (`totals.new < minDrugs`), `source-disagreement`, `unparseable-rows`. **Fail closed:**
  a diff without `sourceDisagreements` or `importers` trips `source-disagreement` or
  `unparseable-rows` with reason "missing from diff".
- **K3 Catalog age (#102 owns).** `lib/rx/catalogAge.js` exports
  `catalogAgeConfig(env) -> { warnDays, blockDays }` (throws on invalid values) and
  `catalogAge({ manifest, now, warnDays, blockDays }) -> { version, asOf, ageDays, stale, blocked }`,
  with age measured from `sources.ecfr.asOf`. `stale = ageDays > warnDays`, `blocked = ageDays > blockDays`.
- **K4 MCP proposals (#78 owns).** In clinic-scoped mode, MCP `upsert_patient` and `upsert_visit`
  never call the store directly. They send the change to the running web server over HTTP with the
  integration's machine credential, so it is parked in the one in-process approval gate and
  appears in the staff queue with `source: "integration"`. The tool waits for the decision and
  returns `approved`, `rejected` or `expired`. Tool permissions are enforced: `read` for list and
  find, `upload` for `bulk_intake`, `propose` for upserts. Unscoped local mode keeps direct writes
  only with `VET_MCP_DIRECT_WRITES=true` (development only); otherwise upserts are refused.
- The catalog's refresh doc is `docs/devops/catalog-refresh.md` (created by #100). #97 adds a
  "Green Book source" section and #101 adds "Auto-merge and repository setup". Do not create
  `fda-catalog-refresh.md`.
- The refresh App names stay `vars.REFRESH_APP_ID` and `secrets.REFRESH_APP_PRIVATE_KEY` (already
  used by #100), not the `CATALOG_APP_*` names in the issue text.

## Expected conflicts

| File | Branches | Resolution |
|---|---|---|
| `server.js` | #78 (integration proposal routes), #102 (consultation block, health) | Different blocks; merge both. |
| `lib/httpAudit.js` | #78, maybe #102 | Additive entries; keep all. |
| `docs/devops/catalog-refresh.md` | #97, #101 | Separate sections; keep both. |
| `scripts/build-catalog.js`, `lib/rx/catalogDiff.js` | #97 only | #101 only reads `catalog-diff.json`. |
| `agent-home/rx/fda-approved-drugs.json`, `catalog-manifest.json` | #97 regenerates | #102 only reads the manifest. |
| `.github/workflows/fda-catalog-refresh.yml` | #101 only | #97 changes no workflow. |
| `public/rx.js`, `public/styles.css` | #102 only | Stale banner on the card. |

---

## 1. #78 Bug: MCP writes go through staff approval (Codex A)

**Problem.** `agent-home/mcp/server.js` calls `store.upsertPatient` and `store.upsertVisit`
directly, so an MCP client can record a prescription, mark a pet deceased or replace a bill with
no staff review, and bypass #48. The integration actor's `permissions` (`read`, `upload`) are never
checked.

**Design.**
1. **Hand-off over HTTP (K4).** The MCP stdio process is separate from the web server, so a
   durable queue would need a second decision path. Instead, add machine-only routes in
   `server.js`:
   - `POST /api/integrations/proposals` (permission `propose`) with `{ tool, params }`, validated
     with the same `patientFields`/`visitFields` schemas the web agent uses. It calls the existing
     approval gate under the machine client's integration session and returns `202 { id }`.
   - `GET /api/integrations/proposals/:id` returns `{ status: "pending" | "approved" | "rejected" | "expired" | "failed", reason?, record? }`
     to the integration that created it only (404 for any other caller). Outcomes are kept for at
     least the gate timeout plus a margin, then pruned.
   The proposal shows up through the existing `listForStaff` path (`source: "integration"`), and
   the #48 prescriber rule and the #50 DEA block apply unchanged because the same gate and store
   are used.
2. **MCP client side.** New env `VET_MCP_API_URL` and `VET_MCP_API_TOKEN` (the machine credential;
   read from the environment, never logged). `upsert_*` posts the proposal, then polls with
   backoff until a final status or the gate timeout, and returns a tool result naming the outcome.
   The API being unreachable is a tool error, never a direct write.
3. **Per-tool permissions.** A table in `agent-home/mcp/server.js`: list/find tools need `read`,
   `bulk_intake` needs `upload`, upserts need `propose`. A missing permission is a tool error and a
   durable denial (the workflow audit's denied outcome with reason `permission`). The scoped
   machine actor gets `read`, `upload` and `propose` by default, overridable with
   `VET_MCP_PERMISSIONS` (comma list, validated).
4. **`bulk_intake`.** In scoped mode it must not change `isActive`, `deathDate`, `medications` or
   `costs` directly: rows that would are skipped and listed as needing a staff proposal.
5. **Unscoped local mode.** Upserts are refused unless `VET_MCP_DIRECT_WRITES=true`, which keeps
   today's behaviour, logs a startup warning to stderr, and is documented as development-only.
6. Docs: `agent-home/mcp/SKILL.md` (setup, permissions, the dev opt-in) and the MCP section of the
   README if it describes writes.

**Tests first** (`test/mcp-approval.test.js`, plus route tests):
- An MCP upsert with medications creates a pending proposal and no record change.
- Approval saves it (the tool reports approved); rejection saves nothing; expiry reports expired.
- A prescription proposal from MCP is approvable only by the prescribing vet (#48 still holds).
- A missing permission is denied, audited, and writes nothing.
- The API unreachable → tool error, no write. Unscoped without the opt-in → refused; with it → direct.
- `GET` on another integration's proposal → 404. `bulk_intake` skips a deceased-marking row.

**Files:** `agent-home/mcp/server.js`, `agent-home/mcp/SKILL.md`, `server.js`,
`lib/approvalGate.js` (only if a non-blocking propose/outcome hook is needed), `lib/httpAudit.js`,
`README.md` (MCP section), new `lib/integrationProposals.js`, new tests.

## 2. #102 Story: stale catalog warning and block (Codex B)

**Design.**
1. `lib/rx/catalogAge.js` (K3). `catalogAgeConfig` accepts positive whole numbers only, requires
   `warn < block`, defaults 190 and 365, and is called at startup so a bad value refuses to start
   (same style as the #86-style env checks in `lib/startupChecks.js`).
2. **Warning.** Every Rx consultation response carries
   `catalog: { version, asOf, ageDays, stale }`. When stale, the plain-text answer and the Ask Rx
   card (`public/rx.js`) show "The FDA drug catalog is N days old (from <date>). The scheduled
   update may have failed. Check with your administrator." The A2A validation row records
   `stale: true`.
3. **Block.** `POST /api/visits/:id/rx-consultations` returns
   `409 { error: "The FDA drug catalog is out of date", asOf }`, audited like the switched-off
   case, before any model call and with no A2A row. `GET /api/rx/status` reports the same so the
   card shows why Ask Rx is unavailable. Everything else keeps working.
4. **Visibility.** `/health` and `/readyz` add `catalog: { version, asOf, ageDays, stale, blocked }`
   (no change to the status code: an old catalog is not an outage). A startup warning is logged
   when stale. `scripts/smoke-prescription.js` adds the check "FDA catalog within age limit"
   (fail over block, warn over warn), in both full and `--config-only` modes.
5. Age uses an injected `now()` everywhere (app option and smoke-script option).

**Tests first:**
- Boundaries 189, 190, 191, 365, 366 days (warn when over 190; block when over 365).
- A blocked consultation returns 409, makes no model call and writes no A2A row; it is audited.
- Invalid env (`0`, `-1`, `1.5`, `abc`) and `WARN >= BLOCK` refuse to start.
- The card shows the stale banner (browser test); the response carries `catalog`.
- The smoke check, in `test/rx-switch-and-smoke.test.js`.

**Files:** `server.js`, `lib/rx/recommendation.js` or `lib/rxAgent.js` (response field),
`lib/agentMessages.js` (the `stale` flag on the validation row), `lib/startupChecks.js`,
`public/rx.js`, `public/styles.css`, `scripts/smoke-prescription.js`, `.env.example`,
`docs/devops/multi-agent-rx.md`, new `lib/rx/catalogAge.js`, tests.

## 3. #97 Story: Green Book import and cross-check (Codex C)

**Spike first.** Confirm the Green Book's current machine-readable download on fda.gov (Animal
Drugs @ FDA has published monthly data files), its fields, update cadence and terms of use, and
record them in `docs/devops/catalog-refresh.md`. **If there is no machine-readable download, stop
and ask the coordinator before writing a scraper.** Use only public FDA URLs; send no personal data.

**Design.**
1. `scripts/importers/green-book.js` (logic in `lib/rx/greenBook.js` for testing): fetches the
   latest edition or reads `--from <file>`, parses to
   `{ applicationNumber, type: "NADA" | "ANADA" | "CNADA", tradeName, ingredients[], sponsor, species[], status, cfr? }`,
   and refuses (throws) when the record count is under 80% of the previous manifest count, or the
   download fails. The build fails closed.
2. **Matching**, in order: the CFR citation in the row; else active ingredient plus the sponsor's
   drug labeler code from 21 CFR 510.600 (parsed from the eCFR, with a fixture); else unmatched.
   Never fuzzy names alone. Matched numbers go on each catalog drug as `applications: [...]`.
3. **Cross-check (K1).** Status conflicts both ways, and one-source approvals new since the
   previous build, go in `sourceDisagreements`; long-standing unmatched rows go in `crossCheck`.
   The build prints the match rate. `catalog-manifest.json` gains `sources.greenBook` with
   `asOf`, `url`, `inputs[]` (sha256) and `recordCount`. `importers` counts go in the diff.
4. **Rx agent.** `get_approved_drug` returns `applications`; `agent-home/rx/` brain text says the
   agent may cite the NADA number, but validation still uses `cfr`.
5. Regenerate `agent-home/rx/fda-approved-drugs.json` from the local sources (no network needed
   if a trimmed real edition fixture is used for tests; record the real edition in the manifest
   only if it was actually downloaded).

**Tests first** (`test/green-book.test.js`), with a trimmed real edition as the fixture:
- Match by CFR; match by ingredient and sponsor; an unmatched row is listed, not dropped.
- A Green Book withdrawal whose CFR section stands → a `status-conflict` disagreement.
- A truncated file (under the floor) and a failed download both fail the build.
- `get_approved_drug` includes `applications`; the manifest records the source.

**Files:** `scripts/build-catalog.js`, `lib/rx/catalogDiff.js`, `lib/rx/drugCatalog.js`,
the Rx tool definitions (`lib/rxAgent.js` or `lib/rx/*`), the Rx brain under `agent-home/rx/`,
`agent-home/rx/fda-approved-drugs.json`, `agent-home/rx/catalog-manifest.json`,
`docs/devops/catalog-refresh.md`, new `scripts/importers/green-book.js`, `lib/rx/greenBook.js`,
`test/fixtures/green-book*`, tests.

## 4. #101 Story: auto-merge gates (Codex D)

**Design.**
1. `lib/rx/catalogGates.js` (K2) and the CLI `scripts/catalog-gates.js --diff <path>`, which prints
   a Markdown gate report, writes `gates` into `catalog-diff.json`, and sets the GitHub output
   `pass=true|false`.
2. **Workflow** (`fda-catalog-refresh.yml`, after publish): if any gate trips, label the PR
   `catalog-needs-review` (create the label if missing), comment the report, and do not enable
   auto-merge. If all pass, `gh pr merge --auto --merge` with the App token. Skip on dry-run.
   `refresh-cycle.js publish` puts the gate results and a link to the diff artifact in the PR body.
3. **CI failure never merges**: auto-merge only completes when required checks pass, which needs
   branch protection. The workflow verifies `allow_auto_merge` and the required checks with
   `gh api` and, if missing, labels the PR `catalog-needs-review` with "repository not set up for
   auto-merge (#101)" instead of merging.
4. **Docs.** `docs/devops/catalog-refresh.md` "Auto-merge and repository setup": the GitHub App
   (permissions `contents: write`, `pull_requests: write`, `issues: write`, `metadata: read`), the
   exact `gh api` commands for `allow_auto_merge` and a ruleset requiring a PR and the CI checks
   with 0 reviews, the effect on human PRs, and the stated risk that a gate can't catch label text
   changes that remove nothing. **Do not run these commands.**

**Tests first** (`test/catalog-gates.test.js`):
- Each gate trips on its own with fixture diffs; a clean diff passes.
- Boundaries: exactly 5% removed doesn't trip; 5.01% does; 500 drugs passes, 499 trips.
- A diff missing `sourceDisagreements` or `importers` trips (fail closed).
- The CLI writes `pass=` to `$GITHUB_OUTPUT` and the report; `actionlint` passes on the workflow.

**Files:** `.github/workflows/fda-catalog-refresh.yml`, `scripts/refresh-cycle.js`,
`lib/rx/refreshCycle.js`, `docs/devops/catalog-refresh.md`, new `lib/rx/catalogGates.js`,
`scripts/catalog-gates.js`, `test/fixtures/catalog-diff-*.json`, tests.

---

## Claude's validation

1. Merge in order #78 → #102 → #97 → #101 onto `r3/integration`.
2. Run every suite after each merge; record the counts below.
3. Review for bugs and edge cases: an MCP path that still writes directly (bulk intake, a missing
   token, an API error treated as success, polling forever); the outcome route leaking another
   integration's result; stale-age off-by-one and time zones (`asOf` is a date, not a timestamp);
   the block being skippable through another Rx route; Green Book matching on names only; gates
   that pass when a field is missing; the workflow enabling auto-merge on a dry run or after a
   tripped gate.
4. When green: close the issues with evidence, commit, push, open a PR and merge it when CI passes.

## Results

Merged onto `r3/integration` in the order #102 → #97 → #101 → #78 (#78 last because it went back
for a fix). Conflicts in `.env.example` and `docs/devops/catalog-refresh.md` were additive; both
sides kept.

| Check | After #102 + #97 + #101 | After #78 (final) |
|---|---|---|
| `npm test` | 612/612 | 640/640 |
| Clinical replay | 36/36 (capture and safety 100%) | 36/36 |
| Rx replay | 23/23 | 23/23 |
| Browser | 23/23 | 23/23 |
| actionlint, refresh workflow | clean | clean |

**Review findings fixed before merge**

- **#78:** scoped `bulk_intake` checked raw field names, but intake trims and strips control
  characters from keys before the schema sees them, so `" isActive"` or `"deathDate\u0007"` could
  mark a pet deceased without review. Now keys are normalised with intake's own sanitiser and
  nested objects are checked too (12 regression tests).
- **#97 / #101 contract:** the gates need eCFR unparseable counts; #97 now counts skipped DIV8
  sections and reports `status: "unknown"` when raw XML isn't available, instead of an invented 0.

**Decisions**

- The Green Book site (animaldrugsatfda.fda.gov) resets every connection from this network (curl
  and Chrome). #97 ships a strict CSV importer tested on clearly labelled **synthetic** fixtures,
  disabled by default; while disabled, the #101 gate holds every refresh PR for review.
- The eCFR skipped-section baseline is unknown (raw XML wasn't retained; the API returns 406 here).
  The threshold is 0 for now, so the first real refresh with skips is held for review.
- MCP proposals go over HTTP to the web server's single approval gate with a new opt-in `propose`
  machine scope; local direct writes need `VET_MCP_DIRECT_WRITES=true`.

**Still open**

- #97 acceptance 1 (a real trimmed edition, verified columns and terms), then enable the source.
- #101 owner setup: the GitHub App, `allow_auto_merge`, and a `main` ruleset requiring the CI checks.
- #78 deployment: set `VET_MCP_API_URL` and a machine token with `propose`. Outcome lookups are
  in-memory (lost on restart; the MCP tool then reports the API as unavailable, never a write).
  Each status poll writes one audit read event (up to about 150 per proposal): a follow-up.
- `ci.yml` has a pre-existing shellcheck SC2337 warning; #70 fixes it in round 4.
