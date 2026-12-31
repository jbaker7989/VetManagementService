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

## Agent-hop reader activation (#342)

Migration 010 adds the nullable hop columns. Migration 011 starts with the
1.0.0 reader floor and a closed write gate. A 1.1.0 bridge reads both forms.
During overlap, legacy-form messages remain writable, the agent worker leaves
queued drafts unclaimed, and hop writes and hop-bearing SQLite imports return
`AGENT_HOP_ROLLOUT_PENDING`. A ready bridge can serve legacy conversations.
Pause for automatic drafts becomes available after activation (#343). Keep
agent administration on the gated application during legacy overlap. A Pause
request during overlap returns `AGENT_PAUSE_ROLLOUT_PENDING` without changing
the switch or its queue.
For a new database, provision the bridge identities, apply the migrations and
run the same activation checks before enabling hop-dependent work.

1. Record the immutable previous image and the reader-capable bridge image.
   Verify the legacy chain before the rollout and retain the prior image for
   the overlap period. If a previously deployed candidate has already written
   hop rows, keep the legacy image out of that authority and use a maintenance
   cutover with the bridge. Keep the original hop rows and their hashes.
2. Provision a fresh login beginning with `vetscribe_hop_` for each bridge
   app or archive identity on the dedicated authority database. Grant each
   login membership in only its corresponding existing grants role. For
   example, grant `vetscribe_app` to `vetscribe_hop_app` and
   `vetscribe_archive_reader` to `vetscribe_hop_archive_reader`. Use the
   existing secret-management process to set credentials. Deliver them solely
   to bridge-capable images. Set `DATABASE_URL` for app replicas and
   `VET_ARCHIVE_READER_DATABASE_URL` for archive readers. Keep administrative
   authority connections in the migration service.
3. Roll the bridge using the [managed rollout](production-runbook.md#rolling-deploys-for-replicas-181)
   and apply migrations through 011 with `scripts/db-migrate.js`. Verify direct
   and routed readiness and legacy chain verification. The managed preflight
   rejects legacy images configured with a bridge login.
4. Stop the remaining legacy replicas, background verifiers and archive
   readers. Remove database `CONNECT` from `PUBLIC` and other client
   identities, then grant it to the bridge logins. Convert the old login roles
   to `NOLOGIN` while preserving their grants for the new member roles.
   Inspect `pg_stat_activity` for the authority database using the migration
   administrator and terminate residual legacy backends after drain. Keep
   the login and connection boundary in place for as long as hop rows exist.
   The database owner and superusers are reserved for administrative use.
5. Take a protected, verifiable custom-format `pg_dump` of the authority
   schema before enabling writes. Record the time and retain the exact
   PostgreSQL and archive recovery boundary. Confirm an open reader session
   for every provisioned bridge login. App readiness establishes an app
   session. For a scheduled archive job, leave a one-off readiness probe
   running under the bridge image and archive configuration while activating.

   ```sh
   node --input-type=module -e '
     import { setTimeout } from "node:timers/promises";
     import { openArchiveReaderSource, readArchiveReaderConfig } from "./lib/archive/archiveReader.js";
     const source = openArchiveReaderSource({
       config: readArchiveReaderConfig(), clinicId: process.env.VET_CLINIC_ID,
     });
     try {
       await source.preflight();
       console.log("Archive reader ready");
       for (let attempt = 0; attempt < 30; attempt++) {
         await setTimeout(2000);
         await source.listRows("agent_messages", { limit: 1 });
       }
     } finally { await source.close(); }
   '
   ```

6. In the same deployment window, run the activation image with the migration
   service and list the bridge login names. Omit the archive login argument
   for a database with no archive reader role in service.

   ```sh
   IMAGE_TAG="$ACTIVATION_TAG" docker compose --env-file "$COMPOSE_VARS" \
     -f docker-compose.replicas.yml run --rm --no-deps migrate \
     node scripts/activate-agent-hops.js vetscribe_hop_app vetscribe_hop_archive_reader
   ```

   Activation checks the ledger, permitted logins and the protocol of every
   established client session. It refuses an incomplete drain and leaves
   the floor unchanged. Retry after resolving the named condition. Success
   advances the floor to 1.1.0 under the PostgreSQL migration and writer
   locks. Verify the floor with `scripts/migration-status.js`, then confirm
   a new hop through the admin chain endpoint and the archive reader.

Before activation, a legacy image can serve the expanded database with its
legacy login as long as the legacy connection boundary is reopened while the
write gate remains closed. Use the managed `rollback` command for that
previous tag, which starts replicas against the applied ledger.

After activation, use the bridge credentials and roll back to the immutable
bridge image.

```sh
node scripts/rolling-deploy.js rollback "$BRIDGE_TAG" -- --env-file "$COMPOSE_VARS"
```

To return to pre-bridge code after activation, enter maintenance, stop every
writer and reader, and use the
[database restore procedure](production-runbook.md#database-cutover-for-an-incompatible-schema)
with the pre-activation restore point and prior image. Account for every
database and archive write made since that point before restoring legacy
credentials or resuming traffic. Keep the activated authority recoverable.
