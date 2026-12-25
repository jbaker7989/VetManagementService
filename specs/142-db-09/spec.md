# Spec: DB-09 retention and archive on PostgreSQL (#142)

**Feature:** #133 DB-001 PostgreSQL storage · **Depends on:** DB-02 (#135, closed), DB-07 (#140, closed) ·
**Related:** #53 MA-11 five-year retention (closed) · **Batch plan:** `docs/product/02-planning-and-alignment/plan-issues-138-142-131.md` §5

## User story
As a practice owner, I want the five-year archive of agent-to-agent messages and controlled-substance records to read
PostgreSQL through its own read-only database identity, so a compromised or buggy archiver cannot change or remove
retained records, and so the database itself (not only the application) enforces that nothing retained is ever purged.

## Acceptance criteria (issue #142)
- **AC1 Reader identity.** On PostgreSQL the #53 archive reader (the retained-table source used by `scripts/archive.js`
  `run`, `health` and `reconcile`) connects as the `vetscribe_archive_reader` role, separately from the app role, and
  reads only through the authority port's read API (`authority.read(tx => tx.listAgentMessages / listControlledSubstances
  / getMeta)`). It never uses the app or migrator identity.
- **AC2 Policy unchanged.** `RETAINED_TABLES` (`agent_messages` → `agent-messages`, `controlled_substance_log` →
  `controlled-substances`, `minYears: 5`), `RETAINED_COLUMNS`, `minRetentionDays(5) = 1827` and the five-year COMPLIANCE
  policy checks are byte-for-byte unchanged.
- **AC3 Database-enforced least privilege.** The migration runner (`migratePostgres`) grants the reader `USAGE` on the
  clinic schema and `SELECT` only on the reader allowlist: the two retained tables, `audit_events` (the #53 audit class),
  `meta` (clinic binding) and `schema_migrations` (checksum verification on `ready()`). It revokes everything else on
  every run, so drift is corrected by a replay. The reader has no `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, DDL or
  `SELECT` on other tables (patients, visits, sessions, OIDC state, roster, snapshots, checkpoints, alerts).
- **AC4 Fail closed.** Before reading any row the reader verifies, from the catalog, that its connected role:
  has `SELECT` on every allowlisted table (`ARCHIVE_READER_GRANT_MISSING`), can read nothing else
  (`ARCHIVE_READER_GRANT_DRIFT`), can write or create nothing in the schema and is not a superuser or the schema owner
  (`ARCHIVE_READER_PRIVILEGED`), finds the schema, tables and allowlisted columns it expects
  (`ARCHIVE_READER_SCHEMA_DRIFT`), and reads a clinic binding equal to the configured clinic (`ARCHIVE_CLINIC_MISMATCH`).
  A missing reader URL on PostgreSQL is `ARCHIVE_READER_NOT_CONFIGURED`. Each refusal exits 2 (refused) with only the
  code on stderr; a row query failure is `ARCHIVE_SOURCE_UNAVAILABLE` (exit 4).
- **AC5 Append-only proven for both roles.** Tests connect as the actual app and reader roles: neither can `UPDATE`,
  `DELETE` or `TRUNCATE` a retained or audit row (`42501`), the reader cannot `INSERT`, and the owner hits the
  append-only trigger. Retained rows and chain hashes are unchanged afterwards.
- **AC6 No purge.** No purge, prune or retention job targets a retained table. The #53 grep guard is extended to SQL
  migrations (`lib/storage/migrations/**/*.sql`) and also forbids `TRUNCATE`, `DROP TRIGGER`/`DISABLE TRIGGER` on the
  append-only triggers, and any `GRANT` of `UPDATE`/`DELETE`/`TRUNCATE` on a retained table.
- **AC7 Secrecy and safe errors.** The reader connection string is a secret: never printed, never in error text,
  `JSON.stringify` or `util.inspect`. CLI output carries codes only; no record bodies, DEA numbers or credentials.

## Non-functional and security rules
- Least privilege is database-enforced; application filtering is a second line only.
- Tenant scope: one schema (or database) per clinic. The reader's search path is the configured schema, it has no
  grant on another clinic's schema, and the clinic binding check refuses a reader pointed at the wrong clinic.
- The reader makes no retention or disposition decision and has no write path.
- SQLite behaviour is unchanged (read-only file reader, `openRetainedSource`).

## Out of scope
- Creating roles or credentials (operators create `vetscribe_archive_reader LOGIN` and rotate its password; the runner
  only grants). Provider-side Object Lock configuration and the wider #18 activation remain as before.
- #138 roster/catalog migrations and #131 restore/store code.

## Clarify (recorded decisions)
1. **No new SQL migration file.** Grants are applied by the runner after migrations, like the existing app-role grants
   (`001-authority.sql` header). This keeps the migration number space free for #138 and makes "migration replay"
   re-assert the reader grants. A new file would add nothing: roles are cluster objects and are not created by migrations.
2. **Reader role selection.** `migratePostgres({ archiveReaderRole })` defaults to `vetscribe_archive_reader`. If the
   default role does not exist the grants are skipped (deployments that have not created it yet keep migrating; the
   reader then fails closed with `ARCHIVE_READER_GRANT_MISSING`/connection failure). An explicitly named role that does
   not exist, or one equal to the app role or the migrating role, is an error. `null` disables reader grants.
3. **Reader URL.** `VET_ARCHIVE_READER_DATABASE_URL` (secret), same URL rules and TLS settings (`VET_PG_SSL`) as
   `DATABASE_URL`. Required by `run`, `health` and `reconcile` only when `VET_STORAGE=postgres`.
4. **Audit lane unchanged.** The audit-event lane, checkpoints, lock and alert outbox still use the app authority (they
   write). `audit_events` is in the reader allowlist because the feature design names it ("read-only on the retained
   tables and audit"), so the reader can serve records requests; no reader code path writes it.
5. **Why `meta` and `schema_migrations`.** `ready()` verifies migration checksums (`schema_migrations`); the tenant check
   reads `meta.clinic_id`. Both hold no clinical content.
