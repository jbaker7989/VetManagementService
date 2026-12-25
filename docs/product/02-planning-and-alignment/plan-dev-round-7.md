# Development plan, round 7: #76, #75, #137, #55, #135

**Date:** 2026-12-25 · **Base:** `main` at bc463bd (after round 6) · **Total:** 24 points

| Order | Issue | Title | Type | Pts | Worker |
|---|---|---|---|---|---|
| 1 | #76 | Bug: re-weighing a pet at the same weight does not refresh `weightRecordedAt` | Bug, P1 | 2 | Codex A |
| 2 | #75 | Bug: dose calculator never suggests tablets for single-value labels | Bug, P1 | 3 | Codex B |
| 3 | #137 | DB-04: No more JSON copies or marker files | Story, P0 | 3 | Codex C |
| 4 | #55 | MA-13: Agent registry: declarative agent definitions | Story, P1 | 8 | Codex D |
| 5 | #135 | DB-02: PostgreSQL adapter | Story, P0 | 8 | Codex E |

**Why these.**
- **The bugs.** #75 and #76 are the two remaining P1 Ask Rx dose bugs from the #47 review. Together they make dose calculation work for stable-weight and legacy patients and for ordinary single-value labels.
  - **#75 sign-off:** the product owner signed off the default tolerance of **±10%** (`RX_TABLET_TOLERANCE_PCT=10`) on 2026-12-25, and it is recorded on #75.
- **The DB-001 path (#133).** #135 and #137 are the next P0 stories after #134 (round 6). #137 only uses existing port operations, so it can run beside #135.
- **#55** unblocks the rest of the orchestration epic: #56, #57, #58 and #59, and the specialist agents.

All five run **in parallel** from the local `r7/integration` branch (`main` plus this plan). Claude merges them in the order above. **#135 merges last.** It implements the port as it exists on `main`, plus the K2 rule from #137, so its shared contract suite also covers #137's new contract test once they are merged.

## How every worker works (SDD + TDD)
Same as earlier rounds: Codex develops and Claude validates.

1. **Spec folder:** `specs/<issue, three digits>-<slug>/` with `spec.md`, `plan.md`, `tasks.md` and `converge.md`.
2. **Failing tests first**, run and recorded in `tasks.md`, then the implementation.
3. **Green before reporting:**
   - `npm test`
   - `npm run test:eval -- --replay`
   - `npm run test:eval -- --suite rx --replay`
   - UI work only: `QA_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run test:browser`
   - Storage work only: `npm run test:archive`
   - Run serially (`--test-concurrency=2`) if the host is loaded, because five workers share it. Browser contention is expected: run the browser tests you added or touched, and Claude runs the full browser suite serially.
4. **Scope:** edit only the files listed for your story, plus new ones. Ask (`orca orchestration ask`) before touching anything else.
   - Every new HTTP route goes in `ROUTE_INVENTORY` in `lib/httpAudit.js`.
   - New env vars go in `.env.example`.
   - Both are pre-authorised, additive only.
5. **Commit:** one local commit ending `Co-Authored-By: Codex <noreply@openai.com>`. No push, PR or issue changes.
6. **Rules:**
   - Never print or copy `.env`.
   - Never touch `agent-home/memory/*.json`.
   - Send no personal data in requests to outside services.
   - Don't change GitHub repository settings, labels, secrets or issues.
7. **Replays:** if a recorded eval replay breaks because prompt text changed, ask before re-recording.
8. **Storage callbacks:** they are **async** now (#134). Always `await` every `t.op()` inside `authority.read` and `authority.write`. Never nest `authority.write` calls.

**Priority change (2026-12-25).** The product owner moved DB-001 (#133) to the top priority. This round continues as planned, with #135 and #137 already in it. From round 8, each round takes the next unblocked DB-001 stories first: #136, then #141, #140, #139, #138, #142, #144 and #145, with #143 last.

**Scope change (2026-12-25).** Codex hit its usage limit partway through this round. The product owner then asked for DB-001 rounds developed by Claude. So **#135 and #137 moved to round 8** (`plan-dev-round-8.md`), where Claude developers continue the partial work in the same worktrees. Round 7 continues on Codex with #76, #75 and #55 once the limit resets.

## Shared contracts

### K1: Weight confirmation (#76 owns)
- Any patient write that includes a positive `weightKg` sets `weightRecordedAt` to the save time, even when the value is unchanged.
- `weightKg: null` clears both fields. A write that doesn't mention `weightKg` leaves both unchanged.
- **New staff route:** `POST /api/patients/:id/confirm-weight`, body `{ weightKg }`.
  - The submitted value must equal the stored weight, so the route can't be used to change a weight.
  - Staff (or local development) only, no LLM, no approval gate.
  - Audited as `patient.weight_confirmed`, the same pattern as `assign-veterinarian`.
  - It records a re-weigh without retyping the weight.

### K2: Clinic binding in the database (#137 owns; #135 implements it for PostgreSQL)
- The clinic binding moves from the `.clinic-id` marker file to the meta key `clinic_id`.
- **Write-once:** once set, the value can never change. A second `setMeta('clinic_id', …)` with a different value must be rejected by the **adapter** (a SQLite trigger on `meta`). Rewriting the same value is a no-op.
- **Migration on first start:** if a legacy `.clinic-id` file exists, its value is copied into meta and the file is renamed `.clinic-id.migrated`, never deleted. A mismatch between file and meta fails readiness, as today.
- **Contract test:** #137 adds "meta `clinic_id` is write-once" to `test/storage-contract/authority.test.js`.
- **#135** adds the equivalent PostgreSQL trigger, so the test passes on both adapters after merge.

### K3: Agent registry (#55 owns)
- `agent-home/agents/<id>/agent.json` is validated by zod at startup by `lib/agents/registry.js`.
- `METADATA_AGENTS` (`lib/auditEvents.js`) is **derived** from the registry. It must still contain exactly `clinic` and `rx-recommendation` after migration.
- No other story changes agent wiring.

### K4: Rx card helpers (#75 and #76)
- **#75** owns the tablet-suggestion rendering in `public/rx.js`: delivered mg, signed % difference and the "no suggestion because …" reason.
- **#76** owns the "Confirm current weight" button in the Ask Rx form and the "weight re-confirmed" note on the approval card (`public/app.js`).
- Each adds its own helper function, and Claude resolves any call-site merge.

## Stories

### #76 Bug: re-weigh refreshes `weightRecordedAt` (Codex A, 2 pts)
**What to build:**
- K1 rules in `applyPatient`.
- The K1 route.
- A "weight re-confirmed" note on the approval card when a proposed `weightKg` equals the stored value.
- A "Confirm current weight" button in the Ask Rx form, shown when the weight is stale or its date is missing.

**Tests:** every case in the issue, plus these:
- The route refuses a different value (400).
- The route is staff-only.
- It is audited.
- Browser tests for the button and the note.

**Files:** `lib/store.js` (`applyPatient` only), `server.js` (the new route only), `lib/httpAudit.js`, `public/rx.js` (form only), `public/app.js` (approval-card note only), tests.

### #75 Bug: tablet tolerance (Codex B, 3 pts)
**Tolerance policy** (written into `spec.md` and the runbook):
- **Single-value labels:** suggest the whole-tablet count (or half-tablet, when the product is scored) nearest to the calculated dose, within ±`RX_TABLET_TOLERANCE_PCT`%. The default is 10, and the value must be a positive number of at most 25; anything else stops startup. Both over and under are allowed.
- **Labelled maximum:** a suggestion never exceeds a maximum stated in the label quote.
- **Range labels:** the suggestion stays inside the range, as today.
- **No suggestion:** if nothing fits, return a closed reason (`outside-tolerance`, `below-smallest-strength`, `no-strengths`).
- **The card** shows the delivered mg and the signed % difference.

**Tests:** the four probes in the issue, plus a scored half-tablet case, a dose below the smallest strength, and the boundary (exactly 10% is accepted, 10.01% is not).

**Files:** `lib/rx/dose.js`, `lib/rx/uiContracts.js`, `public/rx.js` (card only), `.env.example`, `README.md` env table, `docs/devops/multi-agent-rx.md` (dose section), tests.

### #137 DB-04: No more JSON copies or marker files (Codex C, 3 pts)
**What to build:**
- **Stop the JSON copies:** remove the full-collection JSON rewrite after every write (the `writeJsonSync(patientsPath …)` and `visitsPath` projection in `lib/store.js`) and any repair that recreates it.
- **Export command:** add `npm run export -- --format json [--out <dir>]` (`scripts/export.js`). It writes the patient and visit files on demand, read-only from the authority, and is audited as `data.exported` with the counts.
- **One-time import kept:** the legacy JSON import (`lib/storage/legacyImport.js`) still runs on a first start with no authority.
- **K2 clinic binding:** move it into meta, including the migration from the legacy marker file and the contract test.
- **Docker tests:** update any that expect `patients.json` or `.clinic-id` in the volume, then run `npm run test:docker` (Docker is available).
- **Docs:** update the README, the runbook and `docs/security/aud-001-oidc-setup.md` wherever they mention the JSON copies or the marker.

**Files:** `lib/store.js` (projection and marker paths only), `lib/clinicBindingGuard.js`, `lib/storage/sqliteAuthority.js` (meta trigger only), `scripts/export.js` (new), `package.json` (the `export` script), `test/storage-contract/authority.test.js` (one test), docs, tests including `test/docker/*`.

### #55 MA-13: Agent registry (Codex D, 8 pts)
Implement the issue: K3, plus `agent.json` for `clinic` and `rx-recommendation`.

**Each definition declares:**
- id and display name
- instruction files
- allowed tools, from a fixed code allowlist in `lib/agents/tools.js`
- roles allowed to invoke it
- `callees` (empty until #56)
- `triggers` (empty until #57)
- output schema reference
- eval suite
- timeout and budget

**What to build:**
- **Startup validation:** startup stops with a clear message on an unknown tool, unknown callee, missing instruction file, or schema error.
- **Wiring:** `lib/agentSession.js`, `lib/rxAgent.js` and `lib/tools.js` read the registry, with **no behaviour change**. Every existing test passes unchanged, and so do both replays.
- **Write tools:** a test asserts that no definition can grant a write tool except through `propose`, the approval gate.

**Files:** `lib/agents/` (new), `agent-home/agents/*/agent.json` (new), `lib/agentSession.js`, `lib/rxAgent.js`, `lib/tools.js`, `lib/auditEvents.js` (derive `METADATA_AGENTS` only), `docs/product/02-planning-and-alignment/feature-multi-agent-clinic.md` (status line), tests.

### #135 DB-02: PostgreSQL adapter (Codex E, 8 pts)
Implement the issue (`gh issue view 135`).

**Adapter and schema:**
- `lib/storage/postgresAuthority.js` uses `pg`, pinned to an exact version in `package.json` and `package-lock.json`. The audit gate must still pass.
- Versioned SQL migrations live in `lib/storage/migrations/pg/`. They create every table that exists in `lib/storage/sqliteAuthority.js` on your base branch, including `agent_conversations`, `controlled_substance_log`, catalog flags, leases, requests and the legacy-import ledger.
  - Use typed key columns plus a `data JSONB` column for records.
  - Add the K2 `clinic_id` write-once trigger.
- **Transactions:** writes run at `SERIALIZABLE` with a bounded retry on `40001` and `40P01`. Hash-chained logs serialise on a locked chain-head row.
- **Append-only, enforced twice:**
  - plpgsql triggers
  - roles: a migrator role owns the schema, and the app role has no `UPDATE` or `DELETE` on append-only tables. Tests run as the app role.

**Contract suite:**
- Add a PostgreSQL factory beside `test/storage-contract/sqliteFactory.js`. It runs the **same** contract suite when `VET_PG_TEST_URL` is set and is skipped, with a clear message, when it isn't.
- **Locally:** start `docker run --rm -d -e POSTGRES_PASSWORD=… -p <free port>:5432 postgres:16`, with a throwaway password you generate. Do not commit the password, and stop the container when you're done.
- **CI:** add a `postgres:16` service and set `VET_PG_TEST_URL` in the `test` job in `.github/workflows/ci.yml`. `actionlint` must stay clean.

**Out of scope:** the server is **not** wired to PostgreSQL yet. That's #136 (DB-03).

**Files:** `lib/storage/postgresAuthority.js` (new), `lib/storage/migrations/pg/` (new), `lib/storage/authorityPort.js` (docs), `test/storage-contract/` (new factory), `package.json`, `package-lock.json`, `.github/workflows/ci.yml` (test job service only), `.env.example` (`VET_PG_TEST_URL`, commented out), `specs/`.

## Integration (Claude)
1. **Review** each branch for bugs and edge cases. Send fixes back to the same worker.
2. **Merge** in the order #76 → #75 → #137 → #55 → #135, then run the contract suite against **both** adapters, so #137's write-once test also runs on PostgreSQL.
3. **Run** every suite after each merge, plus `actionlint` and the audit gate. Finish with `npm run test:docker`, `npm run test:archive`, and the contract suite against a local `postgres:16`.
4. **Wrap up:** fill in Results, push, open the PR, wait for CI (test with the PostgreSQL service, eval, docker and audit), merge, and close the five issues with evidence.

## Risks
- **PostgreSQL in CI.** It adds a service container to the `test` job. If the service fails to start, the PostgreSQL contract leg fails; the SQLite leg is unaffected.
- **Removing the JSON copies (#137) changes operator expectations.** Anyone reading `patients.json` directly must switch to `npm run export`. This is called out in the PR, the README and the runbook.
- **#55 touches every agent wiring path.** "No behaviour change" is enforced by keeping every existing test and replay green, unchanged.

## Results
Round 7 shipped three stories: #76, #75 and #55. #135 and #137 moved to round 8 (PR #149) after the Codex usage limit. Codex workers built each story test-first with an SDD folder under `specs/`. Claude validated them and reviewed each branch. The integration branch was rebuilt from `main` after round 8 merged. Merge order: #76, then #75, then #55.

| Check (merged branch) | Result |
|---|---|
| `npm test` | 1091 passed, 1 todo (#131), 1 skipped (PostgreSQL tests without `VET_PG_TEST_URL`) |
| Clinical eval replay | 36/36 (capture 100%, safety 100%) |
| Rx eval replay | 24/24 |
| Browser suite (serial) | 38/38 |
| `npm run test:archive` | 16/16 |
| `npm run test:docker` | 25/25 |
| `actionlint` and the audit gate | clean, pass |

**Review findings fixed before merge**
- **#75 (Medium):** any label text mentioning a maximum turned suggestions off with the misleading reason `outside-tolerance`. It also caught per-weight ranges such as "up to 4 mg/kg".
  - A total-dose maximum now caps the suggestion, inclusively. A maximum that can't be parsed fails closed with the new closed reason `labeled-maximum`.
  - Per-weight "up to" wording stays a range.

**Integration fix by Claude**
- **#76 on top of #137:** `confirmPatientWeight` called `boundClinic()` without `await`. #137 made the clinic binding async when it moved the binding into the database. As a result, every staff weight confirmation in clinic mode failed with a binding mismatch. Fixed, and the #76 tests pass (12/12).

**Approved deviations**
- **#76:** an unchanged weight is kept in the approval diff only as a "re-confirmed" marker. It adds an atomic `confirmPatientWeight` with an audit-action override, and the configured `RX_WEIGHT_MAX_AGE_DAYS` in rx-context.

**Product sign-off**
- **#75 tolerance:** ±10% (`RX_TABLET_TOLERANCE_PCT=10`), approved by the product owner on 2026-12-25 and recorded on #75.

