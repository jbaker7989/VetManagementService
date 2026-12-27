# DB-001: PostgreSQL storage, with every piece of data in a database

**Status:** Prioritised: NOW, top priority from 2026-12-25 (round 8 onward is DB-first) · **Feature issue:** #133 · **Owner:** Product + Engineering · **Total:** 63 points (P0 29, P1 29, P2 5) · about 5 sprints at 10 to 16 points
**Related:** #81 (performance: whole-table rewrites), multi-tenant epic MT-001 (draft), #53 (retention), #80 (backups)

## Problem and goal

Clinical records already live in a transactional SQLite authority (`lib/storage/sqliteAuthority.js`), reached only through the authority port (`lib/storage/authorityPort.js`). But a lot of data still lives **outside any database**.

**JSON and other files on disk:**
- `agent-home/memory/patients.json` and `visits.json`: full copies of the database records, rewritten on **every** write (`lib/store.js:305-306`)
- backup snapshots and their index (`<data>/backups/*.json`)
- the veterinarian roster (`agent-home/veterinarians.json`), edited by hand
- the reference data: FDA catalog, DEA names, extra-label list and name exclusions (`agent-home/rx/*.json`)
- the archive checkpoint, pending body and lock files (`lib/archive/checkpoint.js`)
- the alert log (`lib/archive/alerts.js`)
- the clinic marker file (`lib/store.js:393`)

**Process memory, lost on restart:**
- OIDC states and sessions (`lib/staffOidc.js`)
- chat sessions (`lib/sessionRegistry.js`)
- pending uploads (`lib/pendingStore.js`)
- pending approvals (`lib/approvalGate.js`)
- integration-proposal outcomes (`lib/integrationProposals.js`)
- rate-limit windows (`lib/rateLimiter.js`)

As a result:
- A restart loses sign-ins and pending work.
- Only one web replica can run.
- Every write rewrites whole files.
- Roster edits are unaudited.
- Backups and recovery state are split between the database and the file system.

SQLite also ties the service to one host and one volume.

**Goal:**
- Move durable storage to **PostgreSQL**.
- Bring **every piece of clinical, operational and reference data** into the database, with transactions, roles, append-only guarantees and audit.
- Keep SQLite as the adapter for local development and tests.

**Done when:**
- No clinical or operational state is written to the file system or held only in memory. A CI guard enforces this (DB-11).
- Existing deployments migrate with verified record and audit counts and intact hash chains.

## Scope

**In the database after this feature:** patients, visits and all record data; revisions; audit events; agent messages; the controlled-substance log; catalog flags and acknowledgements; leases and request idempotency; the legacy-import ledger; snapshots; the archive checkpoint and lock; alerts; clinic binding; the roster; versioned reference data (FDA catalog, DEA names, extra-label list, exclusions); OIDC states and sessions; chat sessions; pending uploads; pending approvals; integration-proposal outcomes; rate-limit windows.

**Out of scope, by design:**

| Data | Why it stays where it is |
|---|---|
| Source code, agent prompts, skills, `agent-home/settings.json` | Code and configuration, versioned and reviewed in git |
| Secrets (`.env`, the secret manager) | Secrets never go in the application database |
| Eval cases, recordings and reports | Developer test artefacts, versioned in git |
| Catalog build inputs (`agent-home/rx/*.json`) | Stay as **reviewed release artefacts** from the refresh PR (#100, #101). The service **loads** them into versioned reference tables (DB-05) and serves only from the database |
| stdout logs | Collected by the platform's log pipeline |
| Chat transcripts | Not kept, deliberately (privacy). Agent-to-agent messages already are. #180 HA-04 keeps only a typed, short-lived handover (counts, outcomes, tool names; no text): [chat-transcripts.md](../../devops/chat-transcripts.md) |

## Design decisions

1. **The authority port stays the only seam.**
   - The PostgreSQL adapter implements the same port.
   - Domain code (`lib/store.js`) does not learn SQL dialects.
   - The SQLite adapter stays for local development and the test suite, which keeps tests fast.
2. **The port becomes async inside transactions (DB-01).** node:sqlite transactions are synchronous, so today `work(tx)` callbacks are synchronous; `pg` needs every `tx` operation to be awaited. This is the largest single change, about 30 call sites in `lib/store.js` and `lib/clinicBindingGuard.js`, and it lands first, against SQLite alone.
3. **A real relational schema, not one document table.**
   - Patients and visits get typed key columns (`id`, `patient_id`, `status`, `assigned_veterinarian`, `created_at`, `updated_at`) and indexes, plus a `data JSONB` column for the full record.
   - Single-record reads and writes replace whole-collection rewrites, which also fixes #81.
   - Medications stay inside `data`; a read-only view exposes them for reporting.
4. **Transactions and concurrency:**
   - Every write runs at `SERIALIZABLE`, with a bounded automatic retry on `40001` and `40P01`.
   - Hash-chained logs serialise on a chain-head row locked with `SELECT … FOR UPDATE`.
   - Leases use the existing `leases` table with fencing. Advisory locks are used only for migrations and the archive lock.
5. **Append-only is enforced twice:**
   - Database triggers, ported from SQLite.
   - Role privileges: the application role has **no** `UPDATE` or `DELETE` on `audit_events`, `agent_messages`, `controlled_substance_log`, `catalog_flags`, `catalog_flag_acks` or `revisions`.
6. **Separate database roles:**
   - `vetscribe_migrator`: owns the schema, used only by migrations.
   - `vetscribe_app`: read and write data, with no DDL.
   - `vetscribe_archive_reader`: read-only on the retained tables and audit (#53).
   - `vetscribe_readonly`: reporting.
7. **Migrations** are versioned, forward-only SQL files, applied under an advisory lock at deploy (not by every replica on start). They record their versions, and their checksums are checked at startup.
8. **Configuration:**
   - `DATABASE_URL` as a secret reference; TLS is required outside local development.
   - A bounded connection pool, with statement and idle timeouts.
   - `VET_STORAGE=postgres|sqlite`, default `sqlite` until cutover.
9. **Backups:**
   - Platform-level backups come from PostgreSQL point-in-time recovery (base backups plus WAL archiving).
   - App-level snapshots (#80 semantics, used by `npm run restore`) move to a `snapshots` table, compressed JSONB, with the same trigger-and-age retention.
10. **Multi-tenant fit (MT-001):** one database, or one schema, per tenant on a shared cluster. That preserves MT-001's isolation model (option B) without SQLite files.

## Target picture

```mermaid
flowchart LR
  app["VetScribe replicas (N)"]
  subgraph pg["PostgreSQL"]
    core[("patients · visits<br/>revisions · requests · leases")]
    log[("audit_events · agent_messages<br/>controlled_substance_log · catalog_flags<br/>append-only: triggers + no UPDATE/DELETE grant")]
    ref[("roster · reference data<br/>catalog_versions · dea_names · extra_label")]
    ops[("sessions · oidc_states · pending_intakes<br/>pending_approvals · proposal_outcomes · rate_windows")]
    bk[("snapshots · archive_checkpoint · alerts<br/>clinic_binding · schema_migrations")]
  end
  artefacts["Reviewed catalog artefacts<br/>(git, refresh PR)"]
  pitr[("Base backups + WAL<br/>(PITR)")]
  archive[("S3 Object Lock archive")]
  app <--> pg
  artefacts -- "loaded at deploy (DB-05)" --> ref
  pg --> pitr
  log -- "read-only role (DB-09)" --> archive
```

## Stories

| ID | Story | Pri | Pts | Depends on |
|---|---|---|---|---|
| DB-01 (#134) | Make the authority port async inside transactions; shared adapter contract suite | P0 | 8 | none |
| DB-02 (#135) | PostgreSQL adapter: schema, migrations, serializable writes with retry, append-only triggers and roles | P0 | 8 | DB-01 |
| DB-03 (#136) | Connection, configuration and deployment: `DATABASE_URL`, pool, TLS, readiness, Compose, CI service | P0 | 5 | DB-02 |
| DB-04 (#137) | Stop the JSON copies and marker files; clinic binding in the database; one-time legacy import kept | P0 | 3 | DB-02 |
| DB-08 (#141) | SQLite-to-PostgreSQL migration tool and cutover, with verification and rollback | P0 | 5 | DB-02, DB-04 |
| DB-05 (#138) | Roster and reference data in the database: audited roster admin; versioned catalog loaded at deploy | P1 | 8 | DB-02 |
| DB-06 (#139) | Durable session and workflow state: OIDC, chat sessions, pending uploads and approvals, proposal outcomes, rate limits | P1 | 8 | DB-02 |
| DB-07 (#140) | Snapshots, archive checkpoint and lock, and alerts in the database; restore CLI against the database | P1 | 5 | DB-02 |
| DB-09 (#142) | Retention and archive on PostgreSQL: read-only archive role, retained tables, no-delete grants verified | P1 | 3 | DB-02, DB-07 |
| DB-11 (#144) | Storage completeness guard in CI: fail on clinical or operational writes outside the database | P1 | 2 | DB-04 to DB-07 |
| DB-12 (#145) | Operations: PITR backups, monitoring, the runbook and a restore drill | P1 | 3 | DB-03, DB-08 |
| DB-10 (#143) | Performance: row-level reads and writes, indexes and a load test (supersedes #81) | P2 | 5 | DB-02 |

## Story details

### DB-01 (#134): Async authority port and shared contract suite (P0, 8)
As a developer, I want every storage operation awaited through one port, so a networked database can replace SQLite without touching domain code.

- [ ] `tx` operations return promises, and `read(work)` and `write(work)` accept async `work`. Every caller in `lib/store.js` and `lib/clinicBindingGuard.js` awaits them. No storage call happens outside the port.
- [ ] The SQLite adapter implements the async port. Behaviour is unchanged: `BEGIN IMMEDIATE`, crash hooks and fault seams.
- [ ] `test/storage-contract/*.test.js` is a new adapter contract suite, run against every adapter. It covers atomicity, rollback on throw, append-only rejection, idempotent requests, event ordering and paging (#37), leases and fencing, hash-chain heads, and crash hooks.
- [ ] `npm test`, the replays, browser, archive and Docker suites all stay green on SQLite.

### DB-02 (#135): PostgreSQL adapter (P0, 8)
As an operator, I want a PostgreSQL adapter that passes the same contract suite as SQLite.

- [ ] `lib/storage/postgresAuthority.js` uses `pg`. Versioned SQL migrations live under `lib/storage/migrations/pg/` and create every table listed in Scope, with typed key columns and `data JSONB`.
- [ ] Writes run at `SERIALIZABLE` with bounded retry. Hash-chained logs serialise through a locked chain-head row. Committed sequences keep strict ordering.
- [ ] Append-only is enforced by plpgsql triggers **and** grants: the app role cannot `UPDATE` or `DELETE` append-only tables. Tests run as the app role and prove both.
- [ ] The contract suite passes against PostgreSQL 16 in CI, on a service container. The `test` job gains a Postgres matrix leg.

### DB-03 (#136): Connection, configuration and deployment (P0, 5)
- [ ] `VET_STORAGE`, `DATABASE_URL` (a secret reference) and pool, timeout and TLS settings are validated at startup. An invalid value stops startup (#86 style), and `.env.example` documents them. TLS is required when `VET_CLINIC_ID` is set.
- [ ] `/readyz` checks database connectivity and the migration version without exposing details. `/livez` stays independent of the database.
- [ ] `docker-compose.yml` and the deploy compose add a `postgres` service with a named volume and a healthcheck. Migrations run as a one-shot job before the app starts. The Docker tests cover this.
- [ ] Shutdown drains the pool after in-flight requests.

### DB-04 (#137): No more JSON copies or marker files (P0, 3)
- [ ] `patients.json` and `visits.json` are no longer written on writes. `npm run export -- --format json` produces them on demand, audited.
- [ ] Clinic binding moves from the marker file to a `clinic_binding` row, set once and immutable by trigger. Readiness fails on a mismatch, as today.
- [ ] The one-time legacy JSON import (`lib/storage/legacyImport.js`) stays for first start, with its ledger.

### DB-05 (#138): Roster and reference data in the database (P1, 8)
As a clinic admin, I want the veterinarian roster managed in the app, with an audit trail, instead of editing a JSON file.

- [ ] A `veterinarians` table holds id, name, specialty, `staffId`, and the DEA registration and expiry from #51.
  - Admin-only API and UI to add, edit and deactivate entries. Hard deletes are not allowed.
  - Every change is audited with before and after field names; DEA numbers are masked in audit metadata.
  - A one-time import from `agent-home/veterinarians.json`.
- [ ] `catalog_versions` and its child tables (`catalog_drugs`, `dea_controlled_names`, `extra_label_drugs`, `name_exclusions`) are loaded from the reviewed artefacts at deploy.
  - Each load is idempotent by `catalogVersion` and manifest hash, and is refused if the hash doesn't match the manifest.
  - Runtime reads come only from the database. Activating a version is one transaction and audited.
  - Catalog age (#102), flags (#103) and the gates (#101) read the active version from the database.

### DB-06 (#139): Durable session and workflow state (P1, 8)
As an operator, I want restarts and extra replicas not to lose sign-ins or pending work.

- [ ] These move to tables with expiry columns and a sweep job:
  - OIDC states, single use; their nonce and PKCE verifier are stored hashed or encrypted
  - staff sessions
  - the chat session registry
  - pending uploads, single use
  - pending approvals: the approval gate's `actions` map becomes durable, and approvals survive a restart instead of being cancelled
  - integration-proposal outcomes
  - rate-limit windows, as an `UNLOGGED` table with atomic upserts
- [ ] Sessions survive a restart. Two replicas share sessions and limits, proven by an e2e test with two app processes on one database.
- [ ] The "one web replica" limitation is removed from the AUD-001 guide.

### DB-07 (#140): Snapshots, archive state and alerts in the database (P1, 5)
- [ ] The `snapshots` table stores compressed JSONB with trigger, created time and counts. The #80 retention rules carry over: scheduled snapshots by age, safety snapshots by count, and an overall cap. `npm run restore -- list|restore|revert` works against the database, with the #53 prescription guard.
- [ ] The archive checkpoint, pending body and lock move to `archive_checkpoints` and an advisory lock, with no files.
- [ ] Alerts go to an `alerts` outbox table. Delivery to a webhook stays optional.

### DB-08 (#141): Migration tool and cutover (P0, 5)
As an operator, I want to move an existing SQLite deployment to PostgreSQL with proof that nothing was lost or altered.

- [ ] `npm run migrate:sqlite-to-pg -- --from <sqlite file> --to $DATABASE_URL [--dry-run]` copies every table. It preserves ids, sequences, timestamps, revision history and hash-chain values exactly, and is resumable and idempotent.
- [ ] **Verification**, which fails the migration on any mismatch:
  - per-table row counts
  - per-table checksums of canonical rows
  - full verification of the audit, agent-message and controlled-substance hash chains on the target
  - an archive `verify` against the existing archive
- [ ] **Cutover runbook:** stop the service, take a final snapshot, migrate, verify, switch `VET_STORAGE`, run the smoke test (`scripts/smoke-prescription.js`), and reopen.
  - **Rollback** means switching back to the untouched SQLite file before any new writes.

### DB-09 (#142): Retention and archive on PostgreSQL (P1, 3)
- [ ] The archive reader (#53) uses the `vetscribe_archive_reader` role through the port's read API. The retained tables (`RETAINED_TABLES`) and the 5-year policy are unchanged.
- [ ] Tests prove the app role cannot delete retained or audit rows, and that no purge job exists. The #53 grep guard is extended to SQL migrations.

### DB-10 (#143): Performance (P2, 5) (supersedes #81)
- [ ] Single-record reads and writes everywhere, with no whole-collection rewrites, and indexes on the hot paths: visits by patient and status, events by request, and flags by visit.
- [ ] A load test at a target of 50 concurrent staff and 10 writes per second, with p95 latency under 200 ms per write on reference hardware. The results are recorded in the PR.

### DB-11 (#144): Storage completeness guard (P1, 2)
- [ ] A CI test runs the full suite and a scripted e2e session with file-system writes recorded. It fails if anything is written outside an allowlist: the OS temp directory for tests, eval artefacts, and the catalog build outputs from the refresh job.
- [ ] A test asserts that the in-memory stores listed in Scope are gone or backed by the database.

### DB-12 (#145): Operations (P1, 3)
- [ ] PITR set up and documented (base backup schedule, WAL archiving, retention), plus monitoring for connections, replication lag (if any), slow queries, serialization retries and disk.
- [ ] A restore drill: restore to a point in time in staging, then run readiness, smoke and archive verify. It is recorded in the runbook with the date and results.

## Sprint plan (indicative)

| Sprint | Stories | Points |
|---|---|---|
| 1 | DB-01, DB-04 (on SQLite) | 11 |
| 2 | DB-02, DB-03 | 13 |
| 3 | DB-08, DB-07, DB-09 | 13 |
| 4 | DB-05, DB-06 | 16 |
| 5 | DB-11, DB-12, DB-10 | 10 |

## Risks

- **The async port refactor (DB-01) touches every storage path.** Mitigation: land it first on SQLite alone, behind the existing tests and the new contract suite, before any PostgreSQL code.
- **Serializable retries change timing.** Mitigations: bounded retries with jitter, every write path idempotent through `requests`, and tests that force `40001`.
- **Migration data loss.** Mitigations: checksums, hash-chain verification and archive verification gate the cutover, and the SQLite source stays untouched for rollback.
- **Reference data drift.** Catalog artefacts stay reviewed in git, and the database copy is loaded only by manifest hash. A mismatch refuses activation.
- **Operational load.** PostgreSQL adds a service to run. Recommend a managed PostgreSQL with PITR for hosted deployments, and the Compose service for self-hosted ones.

## Open questions

- **[OPEN]** Managed provider (RDS, Cloud SQL, Azure or self-hosted) and target PostgreSQL version. The draft assumes 16 or later.
- **[DECIDED, #180]** Chat text stays unpersisted. Replica recovery uses a typed, bounded, owner-scoped handover with a retention window and an audited read ([chat-transcripts.md](../../devops/chat-transcripts.md)); a full conversation history would need its own decision.
- **[OPEN]** Should the SQLite adapter stay supported for small single-clinic installs after cutover, or only for development and tests?
- **[OPEN]** Multi-tenant (MT-001): database per tenant or schema per tenant on PostgreSQL? This decides DB-02's migration runner and DB-08's tool.
