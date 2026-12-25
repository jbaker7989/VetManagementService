# Converge: DB-05 roster and reference data in the database (#138)

**Branch:** `jbaker7989/vetscribe-db05-138` from `origin/main` 1b0ab46 · **Runtime:** Node v24, PostgreSQL 16
(`postgres:16` throwaway container, `VET_PG_TEST_URL`), SQLite (node:sqlite) · **Status:** implemented and verified
locally; GitHub issue left open for integration QA.

## Acceptance criteria → implementation → evidence

| AC | Implementation | Automated evidence |
|---|---|---|
| AC1 `veterinarians` table (id, name, specialty, staffId, DEA registration and expiry) | SQLite schema block and PostgreSQL `004-roster-catalog.sql`; port ops `listVeterinarians/getVeterinarian/insertVeterinarian/updateVeterinarian`; `lib/veterinarians.js` domain rules (#51 check digit, pair rule, expiry) | unit `roster-domain-unit` (6); contract "#138 roster rows" (SQLite, PostgreSQL); integration roster tests (both adapters) |
| AC2 admin-only add/edit/deactivate; no hard delete | `server.js` `/api/admin/veterinarians` (+`/:id`), `rosterAdmin` guard, store-level `requireAdmin`; DELETE 405; SQL triggers + PostgreSQL REVOKE DELETE/TRUNCATE; `public/roster.html` + `roster.js` | e2e "AC2/AC3" (admin flow, vet/desk/machine/anonymous refused, stale revision 409, DELETE 415/405, id change 400); integration "never deleted" (DELETE and id UPDATE refused as the app role / raw connection); PostgreSQL migration test (42501 on DELETE); UI contract `roster-ui` (3) |
| AC3 audit with before/after field names; DEA masked | `lib/rosterStore.js` `record()`: `clinic.veterinarian.*` event with `metadata.fields`, `collection: "veterinarians"`; protected `roster_change` revision with masked before/after values | integration: field lists, revisions masked, `JSON.stringify(events)` has no DEA; e2e: no DEA in any event or API body |
| AC4 one-time import from `agent-home/veterinarians.json` | `importLegacy()`: validate whole file first, one transaction, `roster_import` meta ledger, never overwrites, retry is a no-op | unit (duplicates, malformed, bad check digit); integration (fail-closed with zero rows, import, retry after file change, ids preserved); manual `node server.js` start (below) |
| AC5 versioned `catalog_versions` + child tables loaded from reviewed artefacts at deploy | tables in both adapters; `lib/rx/catalogArtifacts.js`, `lib/rx/catalogStore.js` `loadCatalogVersion/deployCatalog`; `start()` deploy step; `scripts/catalog.js load` | integration load test; e2e CLI load; unit artefact validation; manual start: 589 sections loaded |
| AC6 idempotent by version + manifest hash; refused on manifest mismatch | manifest `artifacts` (SHA-256 + size, written by `scripts/build-catalog.js`; added to the bundled manifest with no data change); verification before any write; `version_conflict` | unit (tampered, missing, unlisted, undeclared, bad manifest; bundled manifest verifies); integration (re-load unchanged, conflict, tamper, bad content rolls back every child row); e2e CLI (unchanged, exit 2 for conflict and mismatch) |
| AC7 runtime reads only from the database; activation one audited transaction | `lib/rx/activeCatalog.js` (database mode: no file fallback, `CatalogUnavailableError`); readers switched (`drugCatalog`, `dea`, `drugNames`, `catalogAge`, `catalogFlags`, store/prescriber/agent catalog); `activateCatalogVersion` (gates, pointer, activation row, `clinic.catalog.activated` in one write) ; refresh on the recovery interval | integration activation test (concurrent activation → one event; injected `beforeCommit` failure leaves the prior version; clinic B refused; database mode throws without a bundle; stale until refresh; rollback); e2e (app serves 2027-01, CLI activates 2027-02, app follows after refresh, rollback) |
| AC8 #102 age, #103 flags, #101 gates read the active database version | `readCatalogManifest()` and `readCatalogFlagsDiff()/readFlagsCatalog()` read the bundle; `app.locals.refreshCatalog` re-runs flags for a new version; `databaseGates()` (large-removal, count-floor) vs the active DB version at activation | integration (age from DB `asOf`, flags diff from the active version, gates trip by default); unit gates; e2e (CLI activation refused by `count-floor` without `--min-drugs`) |

## Three new test levels (constitution III), each RED first

| Level | Test file | RED (`evidence/red.log`) | GREEN |
|---|---|---|---|
| Unit | `test/roster-domain-unit.test.js` (6), `test/catalog-artifacts-unit.test.js` (6) | `does not provide an export named 'ROSTER_FIELDS'`; `Cannot find module lib/rx/catalogArtifacts.js` | 12/12 |
| Integration | `test/roster-catalog-integration.test.js` (13: 5 per adapter + migration + cutover + PG skip guard) | `Cannot find module lib/rosterStore.js` | 13/13 with PostgreSQL |
| End-to-end | `test/roster-catalog-e2e.test.js` (2) | `Cannot find module lib/rosterStore.js` | 2/2 |
| Supplementary | `test/roster-ui.test.js` (3), contract suite (+2 per adapter, inventory) | `Cannot find module public/roster.js`; `declared port inventory must be covered`; `tx.insertVeterinarian is not a function` | all pass |

RED command (before any implementation, PostgreSQL set): `node --test test/roster-domain-unit.test.js
test/catalog-artifacts-unit.test.js test/roster-catalog-integration.test.js test/roster-catalog-e2e.test.js
test/roster-ui.test.js test/storage-contract.test.js test/postgres-authority.test.js` → tests 74, pass 63, fail 11 (the
11 are exactly the new files and the new contract cases).

GREEN focused command (`evidence/green.log`): the same files plus `test/migrate-sqlite-to-pg-unit.test.js
test/migrate-sqlite-to-pg-integration.test.js test/http-audit-unit.test.js` with `VET_PG_TEST_URL` → tests 117, pass
117, fail 0.

## Full suites

| Command | Result |
|---|---|
| `VET_PG_TEST_URL=… npm test -- --test-concurrency=2` (SQLite + PostgreSQL 16) | tests 1239, pass 1238, fail 0, skipped 0, todo 1 (the existing #131 `test.todo`) |
| `npm test -- --test-concurrency=2` (SQLite only) | tests 1185, pass 1173, fail 0, skipped 11 (PostgreSQL-only guards), todo 1 |
| `git diff --check` | clean except the byte-identical batch plan (markdown hard line breaks) |

An earlier PostgreSQL full run had one failure in `test/stale-proposal-integration.test.js` ("the conflict audit carries
no field values"). It is a pre-existing flake unrelated to #138: the assertion `doesNotMatch(/200|300|Veterinarian/)`
runs over an event JSON containing random UUIDs, so it fails whenever one contains "200" or "300". Fixed in the follow-up
commit (see "Follow-up: stale-proposal redaction flake" below). Before the start-path fix, an intermediate
run also showed 4 `node server.js` readiness e2e failures (#21, #23, #25, #36); they drove the non-blocking start-up
design above and pass now.

Manual start-path check: `VET_DATA_DIR=<tmp> HOST=127.0.0.1 PORT=38138 node server.js` → log
`reference data: catalog 2026-12 active (load loaded, activation activated); roster imported`; `/readyz`
`{"status":"ok","catalog":{"version":"2026-12",...}}`; `node scripts/catalog.js status --data-dir <tmp>` → active
2026-12, 589 drugs, one activation by `system:catalog`.

## Edge and security coverage

Tenant isolation (store binding; clinic-B admin and CLI refused, 403 / exit 2) · admin-only at HTTP and store ·
machine clients refused · immutable ids (domain, API, SQL trigger) · no hard delete (route, port, triggers, grants) ·
DEA masked in revisions and admin views, absent from audit, errors and API bodies · duplicate ids and staffIds (import,
create, unique index) · staffId must be in `VET_STAFF_MEMBERS` with a clinic · legacy retry and changed file ·
empty/missing legacy file · unicode NFC and whitespace normalisation · DEA expiry boundary (expiry day valid, next day
expired) · optimistic revision (stale UI 409) · manifest mismatch / missing / unlisted artefact · same-version conflict ·
partial-load rollback · catalog version ordering · missing active pointer · stale active version until refresh ·
concurrent activation · failing activation before commit · gates · rollback survives restart (`previously_activated`) ·
cutover copies and verifies all new tables.

## Changes to existing behaviour (intentional, reviewed)

- `start()` prepares reference data without blocking `listen`; until it succeeds the API and `/readyz` answer 503 and
  the readiness body may carry `catalog: null` (`test/helpers/catalog-contract.js` allows `null` only on
  `status: "unavailable"`). It retries on the recovery interval.
- `createApp` reads the catalog manifest live (`catalogManifest` injection still wins); the default roster is the
  process roster slot (`lib/agentSession.js`), switched to the database roster by `start()`.
- `test/http-audit-unit.test.js`: the disclosure list gains `GET /api/admin/veterinarians`.
- `lib/store.js`: only the import and the module-level catalog memo changed (`currentDrugCatalog()`, two small hunks).

## Open items and integration watchpoints (for Codex)

1. `lib/storage/migrations/pg/004-roster-catalog.sql`: #142 may also add a `004-*` migration. Both apply (sorted by
   name); renumber one before release if a strict sequence is wanted. Checksums are recorded per file.
2. `lib/storage/postgresAuthority.js migratePostgres`: two REVOKE loops added (`CATALOG_IMMUTABLE_TABLES`,
   `NO_DELETE_TABLES`); #142 also edits grants here.
3. `lib/storage/tables.js` (#141 registry): eight new entries; `appendOnly` stays reserved for the #135 logs.
4. `package.json` not edited. Suggested script: `"catalog": "node scripts/catalog.js"`.
5. `lib/store.js` (#131 watchpoint): the two small hunks described above.
6. Not run here: Docker suites (`npm run test:docker`), browser suites (`npm run test:browser`), live FDA refresh.
   `scripts/smoke-prescription.js --config-only` still checks the legacy roster file and the bundled manifest (a
   pre-deploy check, not a runtime read).
7. `git diff --check` flags only the copied batch plan (markdown hard line breaks), kept byte-identical to the source.

## Follow-up: stale-proposal redaction flake (test-only)

`test/stale-proposal-integration.test.js` replaced the whole-JSON `/200|300|Veterinarian/` check with
`assertNoFieldValues()`. That helper checks the following. The envelope keys are allowlisted. `eventId`, `causationId`
and `target.id` must be UUIDs, `requestId` must be `<target.id>.conflict`, and the timestamp must be an ISO instant, so
no value can hide in an identifier. The metadata must be exactly the closed conflict set (`collection`, `reason`,
`source`). No key anywhere names a cost field. No other leaf carries a confidential amount (100, 200 or 300, or their
totals) or the cost item text. A new unit test feeds it a benign event with "200" and "300" inside UUIDs (accepted) and
six leaking variants: a metadata amount, metadata text, a `costs` array, an amount in `requestId`, item text in
`target.id`, and cost fields in metadata. All six are refused. No production code changed.

- RED (`evidence/stale-proposal-flake-red.log`): the old regex rejects the benign event (pass 0, fail 1).
- GREEN (`evidence/stale-proposal-flake-green.log`): the unit test passes. The file passes 30 of 30 repeated runs on
  SQLite and PostgreSQL 16 (17 tests each).
- Repeated full suites: the four full runs recorded overlapped host sleep. Per-test durations were 300,000 to
  1,040,000 ms, against about 55,000 ms for a whole awake run. Their few failures and cancellations are timeouts in
  long-running e2e and contract tests, none of them in the stale-proposal file. Those files rerun alone pass 45 of 45
  (2.4 s). The last clean full run before this follow-up is the one recorded above (1239 tests, 0 fail).

## Follow-up: roster form reset recursion (UI bug found in Codex integration QA)

**Defect:** in `public/roster.js` the form's `reset` listener scheduled `reset()`, and `reset()` called `form.reset()`
again. So Clear, or the reset after a successful save, queued resets forever and erased whatever the admin typed next.

**Fix:** the listener now only leaves edit mode (it clears the hidden id and revision fields and the title). The
native reset empties the visible fields. After a save, `form.reset()` is called exactly once. Fields, labels,
validation attributes and API payloads are unchanged.

**Evidence:**

- RED: `test/browser/roster.browser.test.js` against the pre-fix code fails 0/2 (`evidence/roster-reset-red.log`).
  The name typed after Clear and after a save was `''` 500 ms later.
- GREEN, `evidence/roster-reset-green.log`:
  - The new file passes 2/2. It checks exactly one reset event, that Clear from edit mode clears the id, revision and
    title, the POST payload, and that text typed afterwards is kept after 500 ms.
  - `QA_CHROME=… npm run test:browser`: 41/41.
  - `node --test test/roster-ui.test.js test/roster-catalog-e2e.test.js test/roster-domain-unit.test.js`: 11/11.

## Follow-up: roster page loads every page (UI bug found in Codex integration QA)

**Defect:** `GET /api/admin/veterinarians` is paged by `sendPage` (100 rows, `X-Next-Offset`), but `public/roster.js`
read only the first page. A roster of 105 rendered 100 rows, and vet-104 could not be opened.

**Fix:** the page now loads the list with the shared `collectPages` helper and requests every advertised page. If the
pages cannot all be loaded, the table and the editable rows are cleared and the page shows "The roster could not be
loaded completely; reload to try again." That covers a failing page, a non-array page, an offset that is invalid or
does not advance, and fewer rows than `X-Total-Count`. A refused first page (for example 403 for a non-admin) shows the
server's message and requests nothing more. Server order, edit, deactivate and reactivate are unchanged.
Authorization stays server-side.

**Evidence:**

- RED (`evidence/roster-paging-red.log`): against the pre-fix code, the 105-row test and the four broken-pagination
  tests fail. 100 rows render in each case.
- GREEN (`evidence/roster-paging-green.log`):
  - `test/browser/roster.browser.test.js`: 8/8.
  - `QA_CHROME=… npm run test:browser`: 47/47.
  - Roster, catalog and route-inventory suites on SQLite: 26 pass, 3 PostgreSQL legs skipped.
  - With `VET_PG_TEST_URL` (PostgreSQL 16): roster-catalog integration, roster-catalog e2e and the storage contract, 42/42.
# Combined Codex validation

The final integration includes `7028446` (both independent roster UI findings fixed). See
[the batch validation record](../integration-138-142-131/converge.md) for exact acceptance mappings, historical RED
inspection, final 49/49 browser and 1273/1273 SQLite/PostgreSQL Node results, 384/384 integrated focused checks,
Docker/archive/replay evidence and the diagnosed thermal-sleep interruption. Publication and exact-head CI evidence
are linked from the integration PR and issue #138; no merge or deployment is performed.
