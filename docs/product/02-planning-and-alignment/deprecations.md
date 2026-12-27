# Deprecations

Functionality listed here still works today but is **deprecated**: don't build on it.

Each item has a replacement, a reason and a removal story under DEP-001 ([#175](https://github.com/jbaker7989/VetManagementService/issues/175)). Where a deprecated path runs at startup or on use, its story adds a warning for one release before removal.

Nothing here deletes clinical data. Records, protected revisions, audit events and archived batches stay in the database and the archive.

**Status values:**
- **Deprecated:** documented, still works.
- **Warning:** logs a deprecation warning.
- **Removed:** gone, with the release noted.

| # | Item | Status | Replacement | Removal story |
|---|---|---|---|---|
| 1 | `backups/changes.jsonl` revision projection | Deprecated 2026-12-25 | Protected revisions in the database; `npm run export` | DEP-01 [#206](https://github.com/jbaker7989/VetManagementService/issues/206) |
| 2 | `agent-home/skills/send-email` and `web-fetch` | **Removed** in round 12 (the release is the round 12 merge commit) | Code-driven delivery outbox (MA-34, #165) | DEP-02 [#207](https://github.com/jbaker7989/VetManagementService/issues/207) |
| 3 | `VET_MCP_DIRECT_WRITES` (local unscoped MCP writes) | **Removed** in round 11 (the release is the round 11 merge commit) | Clinic-scoped MCP proposals through the approval gate (#78) | DEP-03 [#208](https://github.com/jbaker7989/VetManagementService/issues/208) |
| 4 | Legacy JSON storage read at startup (`patients.json`, `visits.json`, `.clinic-id`) | **Removed** in round 16 (the release is the round 16 merge commit) | One-time `npm run migrate:legacy-json`; clinic binding in database meta | DEP-04 [#209](https://github.com/jbaker7989/VetManagementService/issues/209) |
| 5 | `agent-home/veterinarians.json` as a roster source | Deprecated 2026-12-25 | Database roster and the admin roster screen (#138) | DEP-05 [#210](https://github.com/jbaker7989/VetManagementService/issues/210) |
| 6 | SQLite for production deployments | Refused in production mode (#211) | PostgreSQL (`VET_STORAGE=postgres`, #133); SQLite stays for development, tests and evaluation | DEP-06 [#211](https://github.com/jbaker7989/VetManagementService/issues/211) |
| 7 | Legacy `backups/snapshot-*` file listing and quarantine | Deprecated 2026-12-25 | Snapshots in the database (#140) | DEP-07 [#212](https://github.com/jbaker7989/VetManagementService/issues/212) |

## Reasoning

### 1. `backups/changes.jsonl`

`lib/store.js` appends each committed revision to a local file after commit, as a compatibility projection.

- **Why deprecate it:**
  - It duplicates the authoritative, protected revisions that are already in the database.
  - With more than one replica, each host gets a different, partial file, because the projection cursor is shared but the files aren't.
  - It's the kind of write outside the database that the storage completeness guard (#144) exists to stop.
- **Replacement:** `npm run export` produces explicit exports from the database.

### 2. Unwired `send-email` and `web-fetch` skills

The runtime strips both skills (`skillsOverride` in `lib/agentSession.js`), so the agent can't use them.

- **Why deprecate them:**
  - The security review notes that a prompt-injected model may claim it sent an email or fetched a URL.
  - If the override ever broke, the agent would gain outbound capabilities that were never designed through the approval gate.
- **Replacement:** owner messages are sent only by code, after staff approval, through the delivery outbox (MA-34).
- **Removing them changes `agent-home`,** so the clinical eval replay must still pass.
- **Removed in round 12 (#207):**
  - Both skill directories are deleted, so `agent-home/skills/` no longer exists in the repository or the image.
  - The README line, the runtime comment and the outbox provider reasons no longer mention them.
  - Every agent loader keeps `skillsOverride` returning no skills, so a skill file added under `agent-home` later still
    never reaches a session.
  - The clinic (chat and intake), Rx and specialist agents have no email or fetch tool. Owner delivery stays a
    code-side outbox operation with its existing approval requirements; #165 tracks approved-reminder delivery.

### 3. `VET_MCP_DIRECT_WRITES`

This mode lets a local MCP client upsert records without a clinic identity and without the approval gate.

- **Why deprecate it:** it contradicts the rule every agent workflow follows: agents propose, and people decide.
- **Replacement:** clinic-scoped proposals through the approval gate (#78) work for development as well, with a local machine credential.
- **Removed in round 11 (#208):**
  - Without a clinic identity, every MCP write (`upsert_patient`, `upsert_visit`, `bulk_intake`) is refused in every mode, and nothing is saved.
  - If the variable is set, the MCP server logs one startup error naming the replacement and ignores it.
  - The web server's production check for the variable is gone, because nothing reads it any more.
  - Local setup steps: `agent-home/mcp/SKILL.md`, "Local development".

### 4. Legacy JSON storage at startup

The store still checks for `patients.json`, `visits.json` and a `.clinic-id` marker at startup, so it can import or migrate them.

- **Why deprecate it:**
  - Startup should read only the database. Otherwise a replica's behaviour depends on files in its working directory.
  - Clinic data files under `agent-home/memory/` don't belong in the repository. `patients.json` and `visits.json` were untracked and added to `.gitignore` on 2026-12-26. Earlier commits still contain them.
- **Replacement:** the same import, with its retained-source copies and audit events, runs as an explicit one-time command. Test data moves to `test/fixtures`.
- **Removed in round 16 (#209):**
  - Web and MCP startup (and every store opening) no longer read `patients.json`, `visits.json`, the change logs or `.clinic-id`. A data directory with no database starts empty, and the clinic binding is database meta only.
  - `npm run migrate:legacy-json -- --source <dir>` imports a legacy directory once into the configured destination, with the same ledger, retained copies (now the exact validated bytes) and `storage.migrate` event. Reruns, a different source, a nonempty destination and clinic mismatches each have a closed outcome and exit code (`docs/devops/storage-authority.md`).
  - Synthetic example input is in `test/fixtures/legacy-json/`; tests that relied on startup seeding import explicitly.

### 5. Roster file

Since #138 the roster lives in the database, and the file is imported once.

- **Why deprecate it:** keeping the file as a second source lets deployments and replicas drift.
- **Replacement:** the admin roster screen, with an audit trail.

### 6. SQLite in production

SQLite is one file on one volume.

- **Why deprecate it:** it can't meet the high-availability design (HA-001, #170): no second replica, no failover, no point-in-time recovery off the host.
- **What stays:** SQLite remains the default for development, tests and evaluation runs, because it needs no server.
- **What changed (#211):** in production mode (SEC-03a, #190) startup refuses SQLite, explicit or the unset default, before any
  SQLite file is opened, and points to `npm run migrate:sqlite-to-pg` (#141). The web server, the MCP server and the CLIs that
  share the storage selection (`restore`, `catalog`, `archive`, `eval:record`) all refuse it. The development Compose file and
  the deploy Compose file keep `sqlite` as their default for development-mode deploys; production sets `VET_STORAGE=postgres`.

### 7. Legacy snapshot files

Since #140 snapshots are stored in the database. The code that lists and quarantines old snapshot files only serves volumes from before that change.

- **Why deprecate it:** after one release it's dead code.
- **Replacement:** the runbook will say how to archive any leftover files.

## Process for future deprecations

1. **Add a row here** with the replacement, the reason and a removal story under DEP-001.
2. **Warn for one release** where the deprecated path runs, naming the replacement.
3. **Remove it** in a later release, update this row to **Removed** with the release, and update the README and runbooks.
4. **Changes to `agent-home` or agent tools** must pass the evaluation gates.
5. **Never delete retained data** as part of a deprecation.
