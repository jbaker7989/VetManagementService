# Production Runbook

How the vet agent is built, deployed, verified, rolled back, backed up and kept secure. Pipeline files: `.github/workflows/{ci,cd,deploy,production}.yml`; VM stack: `docker-compose.deploy.yml`.

## How it fits together

| Event | Workflow | Result |
|---|---|---|
| Pull request to `main` | `ci.yml` | `test` (unit tests) and `docker` (`npm run test:docker`, builds the image and runs it) |
| Push to `main` | `cd.yml` | CI, then publish `ghcr.io/<owner>/<repo>` tagged `sha-<short>` and `latest`, then deploy that `sha-` tag to **staging** |
| Push of a `v*` tag | `cd.yml` | CI, then publish `1.2.3` and `1.2` tags. No deploy. |
| Manual run | `production.yml` | Deploy a chosen, already-published tag to **production**, after reviewer approval |

Publishing authenticates with the built-in `GITHUB_TOKEN` (`packages: write` on the publish job only). There is no registry secret to create or rotate. The image name is derived from the repository and lower-cased automatically.

Staging and production run the identical `deploy.yml`. Until `DEPLOY_HOST` is set on an environment, its deploy job logs a notice (“Deploy skipped”) and succeeds, so CD stays green before infrastructure exists.

## One-time repository setup

1. **Environments** (Settings → Environments): create `staging` and `production`. On `production`, enable **Required reviewers** (and optionally restrict deployment branches).
2. **Per environment**, set exactly these (values differ between staging and production):

   | Kind | Name | Value |
   |---|---|---|
   | Secret | `DEPLOY_SSH_KEY` | Private key of a dedicated deploy key pair (e.g. `ssh-keygen -t ed25519 -f deploy_key -N ''`) |
   | Secret | `DEPLOY_KNOWN_HOSTS` | The VM's pinned host key line(s): `ssh-keyscan -t ed25519 <host>` run from a trusted network, checked against the fingerprint printed on the VM (`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`) |
   | Variable | `DEPLOY_HOST` | VM hostname or IP. Leave unset to keep the environment a no-op. |
   | Variable | `DEPLOY_USER` | SSH user on the VM (must be able to run `docker`) |
   | Variable | `APP_URL` | URL the smoke test calls, e.g. `https://clinic.internal` (no trailing slash) |
   | Variable | `VET_CLINIC_LOCATION` | Clinic name and address printed on every prescription record, e.g. `Main Street Vet, 12 Main St, Springfield, IL`. Required: a deploy fails without it. At most 300 characters; no `$`, `"`, backslashes or line breaks. |
   | Variable | `VET_AGENT_PROVIDER` | Model provider for both agents, e.g. `openrouter`. Required. |
   | Variable | `VET_AGENT_MODEL` | Model ID for both agents, e.g. `minimax/minimax-m2.7`. Required. |

   Every deploy writes the last three into the VM's `~/vet-agent/.env` before the containers are recreated. It replaces only those three lines and leaves everything else, including the API key, untouched. Change them in GitHub, not on the VM; an edit on the VM is overwritten by the next deploy. A deploy to a VM that has no `.env` yet fails, instead of creating one without the API key.

   `OPENROUTER_API_KEY` is **not** a GitHub secret. It lives only in the VM's `.env` (below) and is never baked into the image.
3. **Packages**: the image is private by default. Deploys work as-is: the deploy job logs the VM in to ghcr.io with its short-lived job token for the pull, then logs out. If the package is linked to a different repository, grant this repository read access under the package's settings.
   Clinical eval uses separate **repository** configuration (see [eval suite](eval-suite.md)):

   | Kind | Name | Value |
   |---|---|---|
   | Secret | `VET_EVAL_API_KEY` | Optional model-provider key for capped live eval; replay always runs without it. |
   | Variable | `VET_AGENT_PROVIDER` | Explicit provider ID for live eval. |
   | Variable | `VET_AGENT_MODEL` | Explicit model ID for live eval. |
   | Variable | `VET_EVAL_MODEL` | Optional `provider/model-id` override for both values. |

4. **Branch protection** on `main` (Settings → Branches): require status checks to pass, selecting **`test`**, **`docker`**, **`eval`** and **`audit`** (these are the job names as GitHub displays them for PRs; they only appear in the picker after CI has run once). Require branches to be up to date and block direct pushes. The audit check also holds catalog refresh PRs when a new high or critical dependency advisory appears; see [dependency audit triage](dependency-audit.md).

## VM bootstrap (once per environment)

Requirements: Linux, Docker Engine with the Compose plugin v2, and an SSH user in the `docker` group.

```bash
mkdir -p ~/vet-agent && cd ~/vet-agent
install -m 600 /dev/null .env
$EDITOR .env
```

Minimum `.env` (see `.env.example` for every option; `VET_CLINIC_LOCATION`, `VET_AGENT_PROVIDER` and `VET_AGENT_MODEL` are added by each deploy from the GitHub environment):

```
OPENROUTER_API_KEY=<key>
ALLOWED_ORIGINS=https://clinic.internal # exact origin clients and the smoke test use
```

Add the deploy public key to the SSH user's `~/.ssh/authorized_keys`.

**Network exposure.** The app has no login. The compose file publishes it on `127.0.0.1:3000` only, so it is unreachable from the network until you put an **authenticating reverse proxy** on the VM (TLS plus basic auth, SSO, or an IP allowlist) that forwards to `127.0.0.1:3000`. Never publish port 3000 on `0.0.0.0`. Exposing patient data to the public internet is unsupported (see README, security section).

**Proxy credentials.** Consume browser Basic credentials at ingress where possible. If the proxy forwards them, the app still applies its same-origin browser checks. Machine clients need an ingress route that preserves their Bearer header.

**Host allowlist.** Include the exact `APP_URL` origin in `ALLOWED_ORIGINS` and preserve its external Host header at the proxy. Existing `ALLOWED_HOSTS` entries still work as exact legacy HTTPS authorities. A 403 from the smoke test means the request did not pass the boundary checks.

The first pipeline run copies `docker-compose.deploy.yml` into `~/vet-agent` and starts the stack as compose project `vet-agent`; the data volume is `vet-agent_vet-memory`.

## Deploy to production

1. Pick the image: a `sha-<short>` tag already running on staging, or a release tag's semver image. Release `v1.2.3` is published as `1.2.3` (and `1.2`); the `v` is dropped.
2. Actions → **Deploy production** → **Run workflow** → enter the tag.
3. A required reviewer approves the `production` deployment.
4. The job checks the tag exists in ghcr.io, pulls it on the VM, records the running tag in `~/vet-agent/.previous-tag`, runs `docker compose up -d --wait`, then smoke-tests `$APP_URL/health` (5 retries, 5 s apart).
   It then runs the prescription smoke test inside the app container (`scripts/smoke-prescription.js`):
   - **Staging:** records one synthetic medication on a dedicated patient named `ZZ Deploy Smoke Test` (owner `Deploy Smoke Owner`, created on the first run and reused afterwards). It checks the saved entry carries the prescribing vet, the owner name, the date and time, and `VET_CLINIC_LOCATION`. The entries are labelled synthetic, never dispensed, and attributed to the `deploy-smoke` system principal in the audit log. Ignore that patient in staging data.
   - **Production and any other environment:** runs `--config-only`, which checks the location, the veterinarian roster and the store, and writes nothing.
5. If the switch, the health smoke test or the prescription smoke test fails, the job restores the tag in `.previous-tag`, fails the run, and opens a GitHub issue titled “Deploy failed: <env> <tag>” with the run link and rollback outcome. With no recorded previous tag (first ever deploy) there is nothing to restore; the failed container stays up and the issue says so.

Deploys to one environment never overlap; a second queues behind the first.

## Verify

```bash
curl -fsS https://<APP_URL host>/health            # {"status":"ok"}
cd ~/vet-agent
docker compose -f docker-compose.deploy.yml ps     # app: running (healthy)
docker inspect --format '{{.Config.Image}}' $(docker compose -f docker-compose.deploy.yml ps -q app)
docker compose -f docker-compose.deploy.yml logs --tail 50 app
```

Expected startup log line (ISO-timestamped): `Vet clinic agent front end running at http://0.0.0.0:3000`. Logs go to stdout/stderr (`docker logs`).

## Roll back

**Via the pipeline (preferred):** run **Deploy production** again with an older published tag. This reuses the same checks and audit trail.

**Manually on the VM** (the previous image is still cached there):

```bash
cd ~/vet-agent
cat .previous-tag
export IMAGE_REPO=<owner>/<repo>               # lower-case
IMAGE_TAG=$(cat .previous-tag) docker compose -f docker-compose.deploy.yml up -d --wait
```

If the image was pruned, log in with `docker login ghcr.io` (a PAT with `read:packages`) first. Rolling back does not undo data changes; use the data recovery steps below if records were affected.

## Backup and restore of `agent-home/memory`

Clinic data lives in the named volume `vet-agent_vet-memory`. The authority is the transactional datastore `vetscribe.sqlite` (plus `-wal`/`-shm`), which holds records, protected revisions and durable audit events. `patients.json`/`visits.json` are compatibility projections, and `backups/` holds snapshots. See [storage-authority.md](storage-authority.md) for migration, crash consistency, audit export and rollback. Backups contain patient data: store and transfer them accordingly.

The app already snapshots the data on every change and hourly (`BACKUP_INTERVAL_MS`), keeps the newest `BACKUP_MAX_SNAPSHOTS` (100), and takes a final snapshot on shutdown. Those snapshots are inside the same volume, so they do **not** protect against losing the volume. Take volume-level copies too.

**Volume backup** (safe while running; for a guaranteed-consistent copy stop the app first):

```bash
docker run --rm -v vet-agent_vet-memory:/data:ro -v "$PWD":/backup alpine \
  tar czf /backup/vet-memory-$(date +%F).tgz -C /data .
```

**Volume restore** (replaces current contents):

```bash
cd ~/vet-agent
export IMAGE_REPO=<owner>/<repo> IMAGE_TAG=<current tag>
docker compose -f docker-compose.deploy.yml stop app
docker run --rm -v vet-agent_vet-memory:/data -v "$PWD":/backup alpine \
  sh -c 'rm -rf /data/* /data/.[!.]* 2>/dev/null; tar xzf /backup/vet-memory-<date>.tgz -C /data && chown -R 1000:1000 /data'
docker compose -f docker-compose.deploy.yml up -d --wait
```

(1000 is the image's `node` user.)

**Built-in point-in-time recovery** (`scripts/restore.js`, the same as `npm run restore`; admin-only, not exposed over HTTP). Listing is read-only and safe while running:

```bash
docker compose -f docker-compose.deploy.yml exec app node scripts/restore.js list-snapshots
docker compose -f docker-compose.deploy.yml exec app node scripts/restore.js list-changes
```

Restoring or reverting changes data, so **stop the app first** and run in a one-off container against the same volume:

```bash
docker compose -f docker-compose.deploy.yml stop app
docker compose -f docker-compose.deploy.yml run --rm --no-deps app node scripts/restore.js restore <snapshot-id>
docker compose -f docker-compose.deploy.yml run --rm --no-deps app node scripts/restore.js revert <change-id>   # add --force to override the changed-since check
docker compose -f docker-compose.deploy.yml up -d --wait
```

Each restore or revert saves the previous state as a new snapshot first, so it can itself be undone. Both run as one recovery transaction in the datastore and record `storage.restore` or `<type>.revert` audit events; no prior event is removed. `node scripts/restore.js verify` checks integrity and audit health, and `node scripts/restore.js export-events` prints committed audit events as NDJSON (dedupe by `eventId`). Compose needs `IMAGE_REPO` and `IMAGE_TAG` exported as above.

## Retention: prescription records and agent messages (five years)

**Policy.** Prescription records and agent-to-agent conversations are kept for **at least five years**, then archive-only (#53).

**What is retained, and where.**

| Record | Clinic authority (`vetscribe.sqlite`) | Off-server archive class (`lib/storage/retainedTables.js`) |
|---|---|---|
| Agent-to-agent messages, full text | `agent_messages` (hash-chained) | `agent-messages`, one record per row |
| Controlled-substance log, one row per approved scheduled entry (#51) | `controlled_substance_log` (hash-chained) | `controlled-substances`, one record per row |
| `agent.message`, `controlled_substance.export`, `prescription.force_removed` and every other audit event | `audit_events` | The audit class the policy's `classification` gives the action |
| Medication entries (FDA prescription records) on visits | `records` and protected `revisions` | Covered through their `visit.*` audit events |

**No early deletion.**
- Database triggers abort every `UPDATE` and `DELETE` on `agent_messages`, `controlled_substance_log` and `audit_events`.
- No code path deletes, updates, drops or alters a retained table. A grep guard test enforces this (`test/retention-integration.test.js`).
- No purge job exists. Snapshot pruning only removes snapshot files in `backups/`.
- The archive copies rows. It never moves them.

**Revert and restore cannot silently remove a prescription.**
- `restore <snapshot-id>` and `revert <change-id>` are refused, and nothing changes and no snapshot is taken, if the result would remove or rewrite a saved medication entry (one with `prescribedAt`). `--force` does not override this.
- Only a reasoned override proceeds:

```bash
docker compose -f docker-compose.deploy.yml run --rm --no-deps app \
  node scripts/restore.js revert <change-id> --force-prescription --reason "Entered on the wrong patient by mistake"
```

- The reason must be 10 to 500 characters.
- The same recovery transaction records `prescription.force_removed`, with the change or snapshot ID, the affected entry count and the visit IDs.
- The reason and every removed entry, exactly as saved, go into a protected revision (kind `prescription_force`), which the event references. The entry's original `change` revision also stays. Revision history is append-only.

**Archive export.** The archive uses the same operator CLI, signing and Object Lock as the audit archive ([archive-runbook.md](archive-runbook.md)).
- **Policy.** The approved policy must declare `agent-messages` and `controlled-substances` classes in `COMPLIANCE` mode with `days` of at least **1827** (five years, including leap days).
- **Buckets.** Each class needs its own Object Lock bucket with a default retention at least that long.
- **Refusals.** `validatePolicy` refuses a weaker retained class, or a classification rule that targets one.
- **Missing class.** `run` refuses (exit 2, `POLICY_RETENTION_REQUIRED`, alert `archive_policy_refused`) when a retained table has rows but the policy has no class for it. Nothing is sent for that table.
- **Absent table.** A table that does not exist yet (for example before #51) has no rows and is skipped.
- **agent.message.** Make sure `classification` also covers `agent.*` and `prescription.*`. Otherwise the audit lane halts with `archive_unclassified`.

```bash
npm run archive -- policy-check --config archive.config.json   # lists retainedClasses
npm run archive -- run --config archive.config.json            # audit events, then each retained table ("retained" in the JSON line)
npm run archive -- health --config archive.config.json         # retained.<class>.pendingRows
npm run archive -- verify --config archive.config.json         # signatures, hashes, chains, per-class coverage, source row chain
npm run archive -- reconcile --config archive.config.json      # operator identity; also rebuilds a lost retained checkpoint
```

- **Read-only source.** Retained tables are read through a read-only connection to the authority file. Each class has its own checkpoint under `<checkpointDir>/retained/<class>/`, and its sequence is the table's `seq`.
- **Verify.** `verify` reports `retained.<class>.rowCount`, the first and last sequence, and any gaps. It also re-checks each archived row's `prev_hash` → `hash` link, and for agent messages the message hash itself. Any problem means `ok: false` and exit 3.

**Answering a records request.**
1. **Live data, by date range and drug (controlled substances).** Use the #51 admin export: `GET /api/controlled-substances/export?from=YYYY-MM-DD&to=YYYY-MM-DD&drug=<name>`. It is a CSV for clinic admins only. Each export is audited as `controlled_substance.export`.
2. **Live data, by patient.**
   - Filter that CSV by its patient column.
   - The patient's visits carry every medication entry with `prescribedBy`, `ownerName`, `prescribedAt` and `location`.
   - `node scripts/restore.js list-changes` shows each change to those visits.
   - Agent conversations: `GET /api/audit/agent-messages?conversationId=<id>` (clinic admin, or a machine client with `audit-read`). Find the conversation through the visit's workflow run in the audit history.
3. **Archived data, or the source is gone.** Restore into an isolated, empty directory, never into the clinic volume:

   ```bash
   npm run archive -- verify  --config archive.config.json
   npm run archive -- restore --config archive.config.json --to /secure/records-request-<case>
   ```

   The restore verifies everything first. It writes `restored-audit.sqlite`, with audit events in `archived_events` and retained rows in `archived_retained_rows (archive_class, table_name, sequence, record_id, …, record)`, and writes `restore-report.json`. To query it:

   ```bash
   sqlite3 /secure/records-request-<case>/restored-audit.sqlite \
     "SELECT record FROM archived_retained_rows WHERE archive_class = 'controlled-substances'
        AND json_extract(record, '$.row.patient_id') = '<patient id>'
        AND json_extract(record, '$.row.prescribed_at') BETWEEN '2026-01-01' AND '2026-12-31T23:59:59Z' ORDER BY sequence"
   sqlite3 /secure/records-request-<case>/restored-audit.sqlite \
     "SELECT record FROM archived_retained_rows WHERE archive_class = 'agent-messages'
        AND json_extract(record, '$.row.created_at') BETWEEN '<from>' AND '<to>' ORDER BY sequence"
   ```

   Agent messages have no patient column. Select them by conversation ID (`$.row.conversation_id`) or by date range.
4. **Handling the output.** Treat the output as patient data. Record the request, the commands run and who received the output.

Legal holds use the existing archive hold procedure. Disposition after five years needs the approved disposition manifest. Nothing in the clinic authority is ever deleted.

## Secret rotation

- **`OPENROUTER_API_KEY`**: edit `~/vet-agent/.env` on the VM, then `docker compose -f docker-compose.deploy.yml up -d --force-recreate` (with `IMAGE_REPO` and `IMAGE_TAG` set; `.env` is only read at container creation). Revoke the old key at the provider. No GitHub change is needed.
- **SSH deploy key**: generate a new pair, append the new public key to `authorized_keys`, update the `DEPLOY_SSH_KEY` environment secret, run a staging deploy to confirm, then remove the old public key.
- **`DEPLOY_KNOWN_HOSTS`**: update the environment secret after any VM rebuild or host-key change, re-verifying the fingerprint out of band. Deploys refuse unknown or changed host keys by design.
- **Registry credentials**: none stored; the job token expires with each run.

## Shutdown behaviour

On SIGTERM the app stops accepting connections, lets in-flight requests finish, takes a final snapshot and exits. `SHUTDOWN_TIMEOUT_MS` (10 s) forces exit if that stalls; Compose waits `stop_grace_period` (15 s) before SIGKILL, so the app's own limit always fires first. Expected logs: `shutdown: received SIGTERM, closing server` then `shutdown: complete`.

## Constraints

- **Single replica.** State is one SQLite datastore on one named volume. Processes sharing the volume serialize writes with `BEGIN IMMEDIATE`, but never run two app containers on the same volume or scale the service.
- **Image size.** About 566 MB against a 650 MB budget, enforced by `npm run test:docker`. The original 200 MB target was dropped as unachievable with the `node:24-slim` base plus the app's production dependencies.
- Downtime during a deploy is the container restart (a few seconds); `up -d --wait` returns once the healthcheck passes.

## Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| Deploy job succeeds but logs “Deploy skipped” | `DEPLOY_HOST` is unset on that environment |
| `Host key verification failed` | `DEPLOY_KNOWN_HOSTS` missing, wrong, or the VM's host key changed; re-pin it |
| `Permission denied (publickey)` | `DEPLOY_SSH_KEY` does not match `authorized_keys` for `DEPLOY_USER` |
| “Verify image exists” fails | Tag mistyped or not published; check the package page. Release `v1.2.3` is tag `1.2.3` |
| `pull access denied` / `unauthorized` on the VM | Package access not granted to this repository (see setup step 3) |
| Compose: `env file .../.env not found` | `.env` not created on the VM |
| Smoke test gets 403 | `APP_URL` origin missing from `ALLOWED_ORIGINS` in the VM's `.env` |
| Prescription smoke test fails | The step log prints one JSON line plus a `FAIL <check>` line per failed check. `clinic location configured`: set `VET_CLINIC_LOCATION` on the GitHub environment. `veterinarian roster readable`: fix `agent-home/veterinarians.json`. `store ready` or `smoke write`: `docker compose ... logs app` and `npm run restore -- verify` |
| Smoke test gets 503 / connection refused | App unhealthy: `docker compose ... logs app`; malformed records fail `/health` and `/readyz`. After cutover, repair rows in the SQLite `records` table; `patients.json` and `visits.json` are compatibility copies only. Before cutover, repair the legacy JSON source |
| Container restarts at start | Startup check failed (public bind needs `ALLOW_PUBLIC_BIND`, set by the compose file) or invalid `.env`; read the logs |
| Chat replies fail with auth errors | `OPENROUTER_API_KEY` missing or revoked in `.env` |
| Rollback step says nothing to roll back | First deploy, or `.previous-tag` was deleted; deploy a known-good tag |
