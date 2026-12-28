# PostgreSQL migrations for rolling deployments

Keep migrations append-only. Expand in an additive release before changing what an
existing replica reads or writes. Add new tables, nullable columns, indexes, and
views with new names. For a rename, add the new field and continue to serve the
old field while both releases overlap. Move readers and writers to the new field,
then remove the old field in a later release once every remaining image supports
its removal. Apply the same sequence for drops, incompatible type changes, and
changes to constraints. Run data backfills separately in bounded, idempotent
batches and record progress so they can restart.

Each new numbered SQL file starts with `-- min-app-version: MAJOR.MINOR.PATCH`.
Use the SemVer in the image's `package.json`. Advance that version when a new
release raises the compatibility floor. Leave applied filenames, contents, and
checksums alone. Migrations 001–007 predate the declarations and are
grandfathered. When the compatibility ledger is installed, those rows receive
the historical 1.0.0 floor. The applying version stays unknown for rows recorded
by the old runner. Subsequent rows record the version of the applying image.

For a reviewed contract, add `-- contract: <release> <reason>` beside the
compatibility declaration. Use the same already-released version in both fields.
It identifies the release which stopped depending on the old structure. Apply
the contract in a later release after the overlap window. The preflight sends
contract migrations to the cutover procedure. Prefer `CREATE INDEX CONCURRENTLY`
on large live tables through a separately reviewed, restartable operator step
outside a transaction. Verify the index is valid before recording or relying
on it. Use the transactional runner for small index builds and keep the lock
interval within the deployment window.

CI checks the new SQL against the previous ref and runs that checkout's storage
contract and PostgreSQL end-to-end tests. The gate also starts the previous
server against a disposable database migrated by the candidate and checks
`/readyz`. Run `bash scripts/compat-previous-release.sh [PREVIOUS_REF]` with
`VET_PG_TEST_URL` set to a disposable PostgreSQL 16 administrator connection.
For pull requests the default is the merge base with `origin/main`. Release CI
uses the prior release tag or the previous main commit.

The first compatibility release needs the [database cutover](production-runbook.md#database-cutover-for-an-incompatible-schema).
Pre-bridge apps reject any extra ledger row. The gate proves that exact refusal
before allowing the one checksum-verified bootstrap row in the previous app's
temporary CI worktree. The previous release still exercises the expanded
database. Once the previous release reports the bridge protocol, the exception
is disabled.

Use `node scripts/migration-status.js` in a deployed app container for the
applied migration, applying app version, running app version and minimum
supported app version. The output contains no connection details. A running
version below the reported bound fails with `SCHEMA_APP_VERSION_UNSUPPORTED`.
