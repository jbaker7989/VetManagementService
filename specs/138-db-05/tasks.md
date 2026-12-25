# Tasks and acceptance mapping (#138)

## Phase 0: clarify, checklist, analyze (before code)

- [x] Read `AGENTS.md`, the constitution, the batch plan §4, issue #138, parent #133 and the DB-001 design document.
- [x] Inspect current mainline (1b0ab46): `lib/veterinarians.js` and its 9 consumers, the authority port and both
  adapters, `tables.js` (#141 registry), `004`-free migrations directory, catalog readers (`drugCatalog`, `dea`,
  `drugNames`, `catalogAge`, `catalogFlags`, `catalogGates`, `catalogDiff`), `server.js` wiring and `start()`.
- [x] Clarify: 15 decisions recorded in `spec.md` (tenancy, admin role, identity, no-delete, active-only consumers,
  audit content, concurrency, staff links, import, deploy meaning, manifest hash, runtime reads, gates, immutability,
  source applicability).

### Checklist (requirements quality)

- [x] Every AC has an implementation location (plan) and at least one automated test (table below).
- [x] Actors: admin (mutates), veterinarian/staff/machine/anonymous (refused), system `catalog` principal (deploy),
  operator CLI (`cli` source). The clinic is server-derived on every path.
- [x] Rollback semantics: catalog load and activation are single transactions; failure leaves the pointer and every
  prior row intact; rollback = activation of a previous version; no row is ever deleted.
- [x] Error contract written (spec) with value-free messages; DEA never in audit, logs, errors or list responses.
- [x] Edge cases enumerated: empty roster, legacy retry, duplicate ids, unicode/trimmed names, DEA expiry boundary,
  version ordering, missing vs stale active pointer, concurrent activation, stale UI revision.
- [x] No new FDA/DEA/Canadian data; manifest source statuses unchanged.

### Analyze (consistency)

- Conflict found: AC3 "before and after field names … DEA masked in audit metadata" vs the closed audit metadata
  allowlist (no values). Resolved: metadata carries field names only; values (DEA masked) go to a protected
  revision. Both readings are satisfied.
- Conflict found: AC7 "runtime reads only from the database" vs synchronous module-level catalog readers. Resolved:
  an immutable bundle read from the database, installed before listening, refreshed from the active pointer; file
  fallback disabled in database mode.
- Conflict found: AC8 #101 gates vs build-time importer data unavailable at deploy. Resolved: database-relative gates
  only at activation (clarification 13).
- Gap found: `migrate:sqlite-to-pg` refuses unknown SQLite tables, so new tables must be registered in `tables.js`.
- Gap found: the contract suite's port-inventory test must list every new operation.
- No duplicated rule: the #51 roster schema and DEA check digit are reused, not re-implemented.

## Phase 1: RED (tests first)

- [x] T1 Unit `test/roster-domain-unit.test.js` and `test/catalog-artifacts-unit.test.js`.
- [x] T2 Integration `test/roster-catalog-integration.test.js` (SQLite + PostgreSQL 16).
- [x] T3 End-to-end `test/roster-catalog-e2e.test.js` (+ `test/roster-ui.test.js` UI contract).
- [x] T4 Contract inventory: new operations in `test/storage-contract/authority.test.js`.
- [x] Run all; record failures in `evidence/red.log`.

## Phase 2: GREEN

- [x] T5 Domain (`lib/veterinarians.js`).
- [x] T6 Port + SQLite + PostgreSQL `004-roster-catalog.sql` + `tables.js` (AC1, AC5, no-delete).
- [x] T7 `lib/rosterStore.js` with audited create/update/deactivate and one-time import (AC2, AC3, AC4).
- [x] T8 `lib/rx/catalogArtifacts.js`, `lib/rx/catalogStore.js`, manifest `artifacts`, builder (AC5, AC6, AC7).
- [x] T9 `lib/rx/activeCatalog.js` and consumer wiring (AC7, AC8).
- [x] T10 `server.js` routes, `lib/httpAudit.js`, `public/roster.*`, `lib/referenceData.js`, async `start()` (AC2, AC7).
- [x] T11 `scripts/catalog.js` CLI (AC5, AC6, AC7, AC8).
- [x] T12 Runbook.

## Phase 3: converge

- [x] Focused suites, full `npm test` on SQLite and with `VET_PG_TEST_URL`, `git diff --check`; `converge.md`.

## Follow-up: roster form reset recursion (Codex integration QA)

- [x] T13 RED: `test/browser/roster.browser.test.js` (headless Chrome): Clear from edit mode and a successful save
  each reset the form exactly once, leave edit mode, and text typed afterwards is still there after 500 ms
  (`evidence/roster-reset-red.log`: 0/2, the typed name was erased).
- [x] T14 GREEN: `public/roster.js` reset listener only leaves edit mode; it no longer calls `form.reset()` again
  (`evidence/roster-reset-green.log`).

## Follow-up: roster page loads every page (Codex integration QA)

- [x] T15 RED: `test/browser/roster.browser.test.js` with the API's paging (100 rows, `X-Next-Offset`, `X-Total-Count`):
  105 rows must all render and vet-104 must be editable and deactivatable. A failing second page, a non-array page, a
  bad offset or a short total must show no rows and a failure message (`evidence/roster-paging-red.log`: 100 rows
  rendered in every case).
- [x] T16 GREEN: `public/roster.js` loads the list with `collectPages` (`public/paging.js`). A refused first page keeps the
  server's message (403 test). Any incomplete pagination clears the table and the editable rows
  (`evidence/roster-paging-green.log`).

## Test map

| Level | Test | Acceptance |
|---|---|---|
| Unit | `test/roster-domain-unit.test.js` | AC1, AC2, AC3, AC4 |
| Unit | `test/catalog-artifacts-unit.test.js` | AC5, AC6, AC8 |
| Integration | `test/roster-catalog-integration.test.js` (SQLite, PostgreSQL) | AC1–AC8 |
| Contract | `test/storage-contract/authority.test.js` port inventory | AC1, AC5 |
| End-to-end | `test/roster-catalog-e2e.test.js` | AC2, AC3, AC5, AC6, AC7, AC8 |
| UI contract | `test/roster-ui.test.js` | AC2 |
| Browser | `test/browser/roster.browser.test.js` (QA_CHROME) | AC2 |
