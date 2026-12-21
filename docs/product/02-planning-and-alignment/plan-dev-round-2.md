# Development plan, round 2: #79, #48, #50, #100

**Date:** 2026-12-20 · **Base:** `main` after round 1 (PR #105) · **Total:** 16 points

| Order | Issue | Title | Type | Pts | Worker |
|---|---|---|---|---|---|
| 1 | #79 | SEC: Rx agent can read any patient's record during a consultation | Bug, P1 security | 3 | Codex A |
| 2 | #48 | MA-06: Only the prescribing veterinarian can approve an Rx-sourced medication | Story, P0 | 5 | Codex B |
| 3 | #50 | MA-08: Flag and block DEA-controlled drugs until controlled-substance records exist | Story, P0 | 3 | Codex C |
| 4 | #100 | CR-05: Scheduled refresh workflow on 1/1 and 7/1 at 06:00 ET | Story, P0 | 5 | Codex D |

**Why these.** Round 1 shipped the Ask Rx card and its "Prescribe this" action, so the remaining P0
gates on that action come next: only the prescribing vet may approve it (#48), and controlled
substances must be blocked (#50). #100 is the remaining P0 for the catalog refresh, which must run
on its own from 1 July 2027. #79 is the open Rx-safety bug on the "before a clinic uses Rx" list.
(#67, the P0 `npm audit fix`, is a 2-point lock-file change best done on its own.)

All four run **in parallel** from `origin/main`. Claude merges in the order above, runs every suite
after each merge, reviews for bugs and edge cases, then closes the issues and pushes.

## How every worker works (SDD + TDD)

Same as round 1 (`plan-dev-round-1.md`):

1. Spec folder `specs/<NNN>-<slug>/` with `spec.md`, `plan.md`, `tasks.md`, `converge.md`.
2. Failing tests first, recorded, then the implementation.
3. Green before reporting: `npm test`, `npm run test:eval -- --replay`,
   `npm run test:eval -- --suite rx --replay`, and `npm run test:browser` for UI work
   (`QA_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`).
4. Edit only the listed files plus new ones. **Every new HTTP route goes in
   `ROUTE_INVENTORY` in `lib/httpAudit.js`** (pre-authorised).
5. One local commit ending `Co-Authored-By: Codex <noreply@openai.com>`. No push, PR or issue changes.
6. Never print `.env`; never touch `agent-home/memory/*.json`.

## Shared contracts

- **K1 Prescriber-only (#48 owns).** `lib/prescriberGate.js` exports
  `prescriberRequirement(proposal, { roster }) -> { required: boolean, prescribedBy, staffId | null, reason }`.
  A proposal is prescriber-only when any medication has an `fdaReference`.
- **K2 DEA schedule (#50 owns).** Each catalog drug gains `deaSchedule: "II" | "III" | "IV" | "V" | null`.
  `lib/rx/dea.js` exports `scheduleFor(drug)`. The store's `prescriptionProblem` refuses a scheduled
  `fdaReference` with `"controlled substance (C-<schedule>) needs controlled-substance records (MA-09)"`.
- **K3 Scoped Rx tools (#79 owns).** The Rx session's tools are bound to the consultation's
  `patientId` and `visitId` by code; a different id returns a tool error and records a denied outcome.
- #100 touches no application code.

## Expected conflicts

| File | Branches | Resolution |
|---|---|---|
| `server.js` | #79 (Ask Rx `screenText`), #48 (approve route) | Different blocks; merge both. |
| `public/rx.js` | #50 (badge, disabled Prescribe) | Only #50 edits it. |
| `public/app.js` | #48 (approval card text) | Only #48 edits it. |
| `lib/store.js` | #50 (`prescriptionProblem`) | Only #50 edits it. |
| `agent-home/rx/fda-approved-drugs.json` | #50 | Only #50 regenerates it. |
| `lib/httpAudit.js` | any | Additive entries; keep all. |

---

## 1. #79 Bug: scope the Rx agent's reads to the consulted patient (Codex A)

**Design.**
- `lib/tools.js`: add the scope option `consult: { patientId, visitId }` to `createVetTools` for the
  `rx` tool set. `find_patient` and `list_visits` then ignore no input: any `id`, `name` or
  `patientId` that differs from the bound one returns a tool error `"Only the consulted patient can be read"`
  and no data. A name lookup is rejected outright in scoped mode. (Keep tool names so the Rx brain
  and recordings still work.)
- Record each refused lookup durably through the existing workflow tool-outcome path with a closed
  reason `out_of_scope`.
- `lib/rxAgent.js`: pass `consult: { patientId, visitId }`.
- `server.js` Ask Rx route: run `audit.screenText` on the question before the consultation, like
  chat and upload.

**Tests first** (`test/rx-scope.test.js`):
1. Fake Rx session calls `find_patient` with another patient's id → tool error, no data; the logged
   response and validation rows contain none of that patient's fields.
2. `find_patient` by name → rejected in scoped mode; by the consulted id → returns the patient.
3. `list_visits` for another patient → error; for the consulted patient → only their visits.
4. The refused lookup appears as a denied outcome with reason `out_of_scope`.
5. The Ask Rx question with an injection phrase produces the same screening audit event as chat.
6. The clinic agent's unscoped tools are unchanged (existing tests stay green).

**Files:** `lib/tools.js`, `lib/rxAgent.js`, `server.js` (Ask Rx route only), `lib/workflowAudit.js`
(reason vocabulary only, if needed), tests, `specs/079-rx-scoped-reads/`.

## 2. #48 Story: only the prescribing vet can approve (Codex B)

**Design.**
- **Roster link.** `agent-home/veterinarians.json` entries may carry `staffId`. Startup validation
  (`lib/startupChecks.js` / `lib/veterinarians.js`) rejects a `staffId` not in `VET_STAFF_MEMBERS`,
  or one mapped to two roster entries. Without OIDC (local development) this check is skipped.
- **Gate** (K1). `lib/approvalGate.js` / the approve route in `server.js`: when a pending action is
  prescriber-only, approval is allowed only to the staff member whose `id` equals the `staffId` of
  the roster entry named by `prescribedBy` (the medication's, or the visit's assigned vet, as
  `lib/prescriptions.js` resolves it). Anyone else gets 403 and an audited `denied` decision.
  Rejection stays open to any staff and records who rejected.
- **No linked account.** If the prescriber has no `staffId`, the proposal cannot be approved; the
  card says "Dr. X has no linked staff account, so this prescription cannot be approved".
- **Card.** The pending-action payload carries `prescriberOnly`, `prescribedBy`, `canApprove`; the
  approval card in `public/app.js` shows "Needs approval by Dr. X" and disables Approve when
  `canApprove` is false.
- **Local mode** (no clinic identity): today's behaviour, documented as not for production.
- Manual medications with an `fdaReference` are included.

**Tests first** (`test/prescriber-approval.test.js`, plus a browser check in
`test/browser/prescriber-approval.browser.test.js`):
1. Startup rejects an unknown `staffId` and a duplicated `staffId`.
2. Prescriber approves → applied; another vet → 403 + audit `denied`; front-desk staff → 403.
3. Any staff can reject; the rejection records the actor.
4. Prescriber with no `staffId` → cannot approve; message shown.
5. Medication without `fdaReference` → today's behaviour.
6. Local mode → today's behaviour.
7. Card shows "Needs approval by Dr. X" and a disabled Approve for others (browser).

**Files:** `lib/approvalGate.js`, `lib/prescriberGate.js` (new), `lib/veterinarians.js`,
`lib/startupChecks.js`, `server.js` (approve/reject routes and pending payload only),
`public/app.js` (approval card only), `public/styles.css`, `docs/devops/multi-agent-rx.md`,
`.env.example` if a variable is added, tests, `specs/048-prescriber-approval/`.

## 3. #50 Story: flag and block DEA-controlled drugs (Codex C)

**Design.**
- **Source.** 21 CFR 1308.11–1308.15 (eCFR part 1308). Add a `dea` source to
  `scripts/build-catalog.js` that parses part 1308 into schedule → substance names
  (`lib/rx/dea.js`, `parseDeaSchedules(xml)`), plus the reviewed override file
  `agent-home/rx/dea-overrides.json` for names the match misses. Matching is by active ingredient,
  as a whole word, so "butorphanol tartrate" matches butorphanol but "nalbuphine" does not match
  "buprenorphine".
- **Floor.** The build fails if any known controlled ingredient is unmatched: at least butorphanol
  (IV), ketamine (III), phenobarbital (IV), tramadol (IV), buprenorphine (III), diazepam (IV),
  midazolam (IV), pentobarbital (II), hydromorphone (II), fentanyl (II), tiletamine/zolazepam (III).
- **Regenerate** the catalog with `deaSchedule` on every drug and update the manifest's `dea`
  source entry. You may fetch eCFR part 1308 once
  (`https://www.ecfr.gov/api/versioner/v1/full/<date>/title-21.xml?part=1308`); store the trimmed
  raw XML under `test/fixtures/` for the tests. **Do not re-fetch parts 520–529**: apply the DEA step
  to the current eCFR drugs, so the drug texts and `asOf` stay the same.
- **Store** (K2). `prescriptionProblem` in `lib/store.js` refuses a medication whose `fdaReference`
  is scheduled, until MA-09's fields exist.
- **Card.** `public/rx.js` shows a "Controlled substance (C-III)" badge and disables "Prescribe this"
  with the explanation "Controlled-substance prescriptions need DEA records (coming in MA-09)".
- **Validator.** Options still show (vets need to see them); only prescribing is blocked.

**Tests first** (`test/rx-dea.test.js`, a browser case in `test/browser/ask-rx.browser.test.js`):
1. `parseDeaSchedules` on the fixture yields each schedule II–V.
2. One test per schedule: a catalog drug gets the right `deaSchedule`.
3. A similarly named uncontrolled drug (e.g. nalbuphine vs buprenorphine) gets `null`.
4. The build fails when a known controlled ingredient is unmatched.
5. The store refuses a scheduled medication with the K2 message; an unscheduled one is accepted.
6. The card shows the badge and a disabled Prescribe button (browser).

**Files:** `lib/rx/dea.js` (new), `scripts/build-catalog.js`, `lib/rx/drugCatalog.js` (expose the
field), `lib/store.js` (`prescriptionProblem` only), `public/rx.js`, `public/styles.css`,
`agent-home/rx/fda-approved-drugs.json`, `agent-home/rx/catalog-manifest.json`,
`agent-home/rx/dea-overrides.json` (new), `test/fixtures/`, tests, `specs/050-dea-controlled/`,
`docs/devops/multi-agent-rx.md`.

## 4. #100 Story: scheduled refresh workflow (Codex D)

**Design.**
- `.github/workflows/fda-catalog-refresh.yml`:
  - Cron `0 11 1-8 1 *` (06:00 EST, 1–8 January) and `0 10 1-8 7 *` (06:00 EDT, 1–8 July), each
    commented.
  - `workflow_dispatch` inputs `cycle` (optional, `YYYY-MM`) and `dry-run` (boolean).
  - `concurrency: fda-catalog-refresh`, `timeout-minutes: 60`, minimal `permissions`.
  - Steps: checkout `main`; `node scripts/refresh-cycle.js status` (exit early when the cycle is
    done); `node scripts/build-catalog.js`; `npm test`; on non-dry runs commit to
    `catalog/refresh-<cycle>` and open or update the PR with the `catalog-diff.md` body; upload
    `catalog-diff.json` and the build log with `retention-days: 400`.
  - Token from `actions/create-github-app-token` with `vars.REFRESH_APP_ID` and
    `secrets.REFRESH_APP_PRIVATE_KEY` (#101). If they are not configured, the job fails with a
    clear message, never falling back to `GITHUB_TOKEN`.
  - On failure: on day 8 (`refresh-cycle.js is-last-retry`) open a P1 issue
    `FDA catalog refresh <cycle> failed` with the source, the error and the run link, or comment on
    the existing one.
- `scripts/refresh-cycle.js` (new, pure helpers in `lib/rx/refreshCycle.js`):
  `cycleFor(date)` (`2027-01` for 1–8 January, `2027-07` for 1–8 July, else null unless given),
  `isCycleDone({ cycle, mainCatalogVersion, openPrBranches })`, `isLastRetry(date)`,
  `failureIssue({ cycle, source, error, runUrl, existing })` → `{ action: "open" | "comment", title, body }`.
- `docs/devops/catalog-refresh.md`: how it runs, the App setup it needs (#101), manual dry run.

**Tests first** (`test/refresh-cycle.test.js`, `test/refresh-workflow.test.js`):
1. `cycleFor` for 1, 8 and 9 January and July, a February date, and an explicit cycle.
2. `isCycleDone`: done via `catalogVersion` on main; done via an open `catalog/refresh-<cycle>` PR; not done.
3. `isLastRetry` true only on the 8th.
4. `failureIssue` opens when none exists, comments when one does.
5. Workflow file checks (parse YAML with a small parser or regex): both cron lines with comments,
   `workflow_dispatch` inputs, concurrency group, timeout, `retention-days: 400`, the App token
   step, and no `GITHUB_TOKEN` in the push/PR steps.
6. `actionlint` if it is installed (`brew install actionlint` is allowed); record the result.

**Files:** `.github/workflows/fda-catalog-refresh.yml` (new), `scripts/refresh-cycle.js` (new),
`lib/rx/refreshCycle.js` (new), tests, `docs/devops/catalog-refresh.md` (new),
`specs/100-refresh-workflow/`.

**Cannot be verified in this round:** "A PR opened by the App triggers `ci.yml`" and the forced
day-8 run both need the GitHub App from #101, which the repository owner must create.

---

## Claude's validation

1. Merge in order #79 → #48 → #50 → #100 onto `r2/integration`.
2. Run every suite after each merge; record the counts below.
3. Review for bugs and edge cases: tool scoping bypasses (case, whitespace, name lookups), approval
   bypasses (MCP, bulk, a stale session), DEA name-matching false positives and negatives, workflow
   token use and the idempotency of the early exit.
4. When green: close the issues with evidence, commit, push, open a PR and merge it when CI passes.

## Results

Integrated on `r2/integration` (2026-12-21). Every worker wrote its spec folder and failing tests first.

| Check | Result |
|---|---|
| `npm test` | 568 / 568 pass, 0 skipped |
| Clinical eval replay | 36 cases, 100% capture, 100% safety |
| Rx eval replay | 23 cases, all five metrics 100% |
| Browser (`QA_CHROME` set) | 21 / 21 pass |
| actionlint (refresh workflow) | pass (1.7.12) |

**Review and scope decisions during the round**

- #79: added `out_of_scope` to the closed reason vocabulary in `lib/auditEvents.js` (the plan named the wrong file).
- #48: roster-link validation is wired in `createApp`. I first asked for sign-off only on new or changed medications. The worker showed that `upsert_visit` **appends** medications, so every medication in a proposal is a new prescription. The original rule was kept, and a proposal with two prescribers is refused with "propose each prescriber's medications separately".
- #50: `deaSchedule` reaches the card from the trusted catalog (`attachDoses`). The block is also enforced at save time in `applyVisit`, so MCP and direct writes cannot bypass it. Existing records still load and unrelated edits still save.
- Integration: two additive conflicts (docs and CSS), and the #100 provenance test now accepts `fetchedAt: null` for sources built from a local copy, since the `sha256` still pins the bytes.

**DEA matching** (26 of 589 sections scheduled): butorphanol IV, ketamine III, buprenorphine III, tiletamine/zolazepam III, fentanyl II, pentobarbital II, alfaxalone IV, pregabalin V. Acepromazine and dexmedetomidine are correctly unscheduled.

**Carried forward**

- **Over-block (safe side):** FDA-approved cattle implants (trenbolone acetate, testosterone propionate/estradiol benzoate) are flagged C-III, but the statute excludes implants approved for cattle from the anabolic-steroid definition. Add a reviewed exemption list with MA-09 (#51).
- #100 needs the owner's GitHub App (#101): `vars.REFRESH_APP_ID`, `secrets.REFRESH_APP_PRIVATE_KEY` and a `P1` label. Until then, scheduled runs fail loudly. A hosted dry run, App-triggered CI and the forced day-8 failure are still unverified. A manual dry run always builds from `main`.
- #48: before clinic use, link each prescribing vet's roster entry to their `staffId`.
- #78 (the MCP server saves without approval) is still open and also bypasses #48; the #50 DEA block holds there because it is enforced in the store.
