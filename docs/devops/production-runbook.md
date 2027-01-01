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
   | Variable | `VET_AGENT_MODELS` | Optional ordered failover list (#214), comma-separated `provider/model-id`, e.g. `openrouter/minimax/minimax-m2.7,openai/gpt-5.1`. Unset: the `VET_AGENT_PROVIDER`/`VET_AGENT_MODEL` pair is the only model. At most 2000 characters, letters, digits and `._:/@+-` only (no spaces); the deploy refuses anything else before connecting to the VM. Only models with their own recorded passing evaluation serve (see "AI model providers and failover"). |
   | Variable | `VET_MODE` | Optional operating mode (#190), written into the VM's `.env` by each deploy. Unset: production (the image default). `development` is allowed only for the `staging` and `dev` environments (names compared case-insensitively); the deploy refuses it for any other environment, refuses any value other than exactly `development` or `production`, and replaces every older `VET_MODE` line form in `.env` (with `export`, indentation, spaces or a `:`, after removing a byte-order mark and CRLF endings). The new `.env` is built as a candidate file beside the old one, and the deploy reads the app's effective `VET_MODE` from it with `docker compose --env-file <candidate> config`. Only if that is the intended mode (production when unset) is the candidate installed, with one atomic `mv`; otherwise, or if the deploy is interrupted, the old `.env` is left untouched and the candidate is removed. A `VET_MODE` exported by the VM's own login environment also fails the check. Every remote `docker compose` command unsets `COMPOSE_ENV_FILES`, `COMPOSE_DISABLE_ENV_FILE`, `COMPOSE_FILE` and `COMPOSE_PROJECT_NAME` and passes `-f docker-compose.deploy.yml` and `--env-file` explicitly, so the check and the deploy resolve the same mode. A failure while reading the old `.env`, or a new file that would lose any other setting, aborts with `.env` unchanged. |

   Every deploy writes the last five (`VET_CLINIC_LOCATION`, `VET_AGENT_PROVIDER`, `VET_AGENT_MODEL`, `VET_AGENT_MODELS` and `VET_MODE`) into the VM's `~/vet-agent/.env` before the containers are recreated; an unset `VET_AGENT_MODELS` or `VET_MODE` writes no line and removes any older one. It replaces only those five settings and leaves everything else, including the API key, untouched. Change them in GitHub, not on the VM; an edit on the VM is overwritten by the next deploy. A deploy to a VM that has no `.env` yet fails, instead of creating one without the API key.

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

Minimum `.env` (see `.env.example` for every option; `VET_CLINIC_LOCATION`, `VET_AGENT_PROVIDER`, `VET_AGENT_MODEL` and, when set, `VET_MODE` are added by each deploy from the GitHub environment):

```
OPENROUTER_API_KEY=<key>
ALLOWED_ORIGINS=https://clinic.internal # exact origin clients and the smoke test use
VET_CLINIC_ID=<clinic-id>
VET_OIDC_ISSUER=<https issuer URL>
VET_OIDC_CLIENT_ID=<client id>
VET_OIDC_CLIENT_SECRET=<secret, for a confidential client>
VET_OIDC_REDIRECT_URI=https://clinic.internal/auth/callback
VET_STAFF_MEMBERS=<JSON staff map, see docs/security/aud-001-oidc-setup.md>
```

### Operating mode (`VET_MODE`, #190)

`docker-compose.deploy.yml` runs in production unless the GitHub Environment variable `vars.VET_MODE` is set (the deploy
writes it into the VM's `.env`). `development` is allowed only for the `staging` and `dev` environments, and the
deploy refuses it for any other environment, including `production` in any letter case. In production the clinic identity and staff sign-in settings above are
required: without them the container exits at startup, listing every missing or invalid setting by name (never its
value). There is no anonymous production deployment. Set up the identity provider first
([AUD-001 setup](../security/aud-001-oidc-setup.md)).

| `VET_MODE` | Where it is set | Staff identity | Approvals and prescriptions | MCP writes | Shown to staff |
|---|---|---|---|---|---|
| `production` | Docker image default (`ENV VET_MODE=production`); the default in `docker-compose.deploy.yml` | Required: startup refuses without `VET_CLINIC_ID`, `VET_OIDC_ISSUER`, `VET_OIDC_CLIENT_ID`, `VET_OIDC_REDIRECT_URI` and a non-empty, valid `VET_STAFF_MEMBERS` | Only a signed-in staff member; prescriptions only by the linked veterinarian | Clinic-scoped proposals through staff approval only; without `VET_CLINIC_ID` the MCP server refuses every write (#208) | Nothing extra |
| `development` | `.env.example`; `docker-compose.yml`; test helpers; `vars.VET_MODE` for the staging or dev environment only | Optional (anonymous local mode without `VET_CLINIC_ID`) | Anonymous local approval without `VET_CLINIC_ID` ("Local development approval") | The same: clinic-scoped proposals only, never a direct write. The removed `VET_MCP_DIRECT_WRITES` is ignored and logs one startup error | One startup line, "VetScribe is running in DEVELOPMENT mode: not for real clinic data", and a page banner |
| missing or anything else | | Startup refuses with a value-free message naming `VET_MODE` | | The MCP server refuses unscoped writes in every mode | |

A development instance must never hold real clinic data.

Add the deploy public key to the SSH user's `~/.ssh/authorized_keys`.

**Network exposure.** The app has no login. The compose file publishes it on `127.0.0.1:3000` only, so it is unreachable from the network until you put an **authenticating reverse proxy** on the VM (TLS plus basic auth, SSO, or an IP allowlist) that forwards to `127.0.0.1:3000`. Never publish port 3000 on `0.0.0.0`. Exposing patient data to the public internet is unsupported (see README, security section).

**Proxy client addresses.** Set `TRUST_PROXY` in the app environment to match the
actual ingress: decimal hop count `1`–`5`, `loopback` for a loopback proxy, or a
comma-separated list of IPv4/IPv6 CIDRs (for example `10.20.0.0/24,fd00:20::/64`).
Unset, empty or whitespace-only values trust no proxy. Trust-all `/0` CIDRs,
boolean, hostname and unsupported values stop startup.
The bundled nginx forwards `X-Forwarded-For $proxy_add_x_forwarded_for` and
`X-Real-IP $remote_addr`. Chat/upload limits use authenticated staff actor IDs or
machine client IDs; anonymous limits and audit IPs use Express `req.ip`. Hop trust
is safe only when every request follows that many proxies: block direct access
to the app and avoid shorter alternate ingress paths. Prefer explicit proxy
CIDRs when path lengths vary, and ensure ingress appends the observed peer address
so client-supplied forwarding headers cannot replace it. Verify audit IPs with a
synthetic request after deployment; an unset configuration must ignore spoofed
forwarded headers. Limit buckets are stored in the database (#139), so every replica shares them: on PostgreSQL in an `UNLOGGED` table, which is cleared after a database crash restart (the windows simply restart).

**Proxy credentials.** Consume browser Basic credentials at ingress where possible. If the proxy forwards them, the app still applies its same-origin browser checks. Machine clients need an ingress route that preserves their Bearer header.

**Browser security headers (#191).** Every app response carries the policy in `lib/securityHeaders.js`: a
`Content-Security-Policy` with no inline or eval script and `frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`,
`Referrer-Policy: same-origin`, a restrictive `Permissions-Policy` and `X-Frame-Options: DENY`. The app adds
`Strict-Transport-Security: max-age=31536000` only to requests it sees as TLS: a direct TLS socket, or
`X-Forwarded-Proto: https` from a hop trusted by `TRUST_PROXY`. The bundled nginx (`deploy/local-proxy.conf`) clears
`X-Forwarded-Proto`, so it sends HSTS itself and adds the same policy to any response that lacks it, such as its own
413 or 502, without duplicating the app's headers. Any other TLS terminator must do the same: send HSTS on its HTTPS
responses (or forward `X-Forwarded-Proto: https` from a trusted hop), add the policy to responses it generates itself,
and never add a second, different CSP to forwarded responses. Check with
`curl -sI https://<APP_URL>/ | grep -iE 'content-security|strict-transport'`.

**Host allowlist.** Include the exact `APP_URL` origin in `ALLOWED_ORIGINS` and preserve its external Host header at the proxy. Existing `ALLOWED_HOSTS` entries still work as exact legacy HTTPS authorities. A 403 from the smoke test means the request did not pass the boundary checks.

The first pipeline run copies `docker-compose.deploy.yml` into `~/vet-agent` and starts the stack as compose project `vet-agent`; the data volume is `vet-agent_vet-memory`.

## PostgreSQL storage (required in production, #136, #211)

Production runs on PostgreSQL only (DEP-06, #211). With `VET_MODE=production` the app refuses to start unless
`.env` sets `VET_STORAGE=postgres` explicitly: the Compose default is still `sqlite`, so a development-mode staging or
dev deploy keeps SQLite, and a production deploy without the setting stops with
`VET_STORAGE must be postgres in production: ... npm run migrate:sqlite-to-pg ...` (no URL or value is printed).
An existing SQLite clinic moves with the [cutover](#cutover-move-an-existing-sqlite-clinic-to-postgresql-141). The
MCP server and the `restore`, `catalog`, `archive` and `eval:record` CLIs refuse SQLite in production the same way.

See the [patient photo storage ADR](adr-patient-photo-storage.md) for the proposed policy, sizing and deployment gate.

To use the bundled `postgres:16` service:

1. Copy `deploy/postgres-init.sh` into `~/vet-agent/deploy/` next to the compose file. On first start it creates the
   `vetscribe` schema and the unprivileged `vetscribe_app` login role.
2. Choose two long random passwords. Export the owner values in the deploy shell rather than `.env`, because every
   `.env` variable reaches the app container:
   `VET_PG_OWNER_PASSWORD`, `VET_PG_MIGRATE_URL=postgres://vetscribe:<owner-password>@postgres:5432/vetscribe`.
   Put the app values in `.env`: `VET_STORAGE=postgres`, `VET_PG_APP_PASSWORD`,
   `DATABASE_URL=postgres://vetscribe_app:<app-password>@postgres:5432/vetscribe` and `VET_PG_SSL=require`
   (`require` or `verify-full` is mandatory with `VET_CLINIC_ID`).
3. Start with the profile: `COMPOSE_PROFILES=postgres docker compose -f docker-compose.deploy.yml up -d --wait`.
   Compose waits for `pg_isready`, then runs the one-shot `migrate` service (`npm run db:migrate`), then the app.
   Data lives in the named volume `vet-agent_vet-postgres`. The database port is never published.
   The deploy job runs `docker compose --env-file .env ... up` without a profile, so for the bundled service also put
   `COMPOSE_PROFILES=postgres` in `.env` (Compose reads it from the env file).

If `migrate` fails, `up --wait` fails. Compose still starts the app, because the dependency is optional
outside the profile. The app stays unready (503) until the migrations match. Read `docker compose logs migrate`:
failures show only a code, never the URL.

The bundled server enables TLS with the image's self-signed certificate. That is enough for `require` on the Compose
network. For `verify-full`, or a managed database, use a CA-issued certificate (add a private CA with
`NODE_EXTRA_CA_CERTS`) and point `DATABASE_URL` at it. With `VET_PG_SSL` set, the URL must not carry `ssl*` options.

`curl /health` then includes `"database":{"status":"ok","migrationVersion":...}`. To rotate the app password,
`ALTER ROLE vetscribe_app PASSWORD ...` as the owner, update `.env`, then recreate the app container.

## Cutover: move an existing SQLite clinic to PostgreSQL (#141)

`npm run migrate:sqlite-to-pg` (`scripts/migrate-sqlite-to-pg.js`) copies every authority table from `vetscribe.sqlite`
into a migrated PostgreSQL schema and proves that nothing was lost or altered. It opens the SQLite file read-only and
never writes it, so that file remains the rollback point. Plan a short maintenance window: the clinic cannot record
changes between steps 1 and 7.

1. **Stop the service.** `docker compose -f docker-compose.deploy.yml stop app`. Stopping takes the shutdown snapshot,
   and from then on nothing writes the SQLite file. Stop the MCP server and any recovery or archive job as well.
2. **Take a final snapshot.** Copy the stopped volume's `vetscribe.sqlite` (plus `-wal` if it exists) somewhere safe
   off the VM. Do not edit or delete the original: it is the rollback.
3. **Prepare PostgreSQL.** Bring up the `postgres` service and run `npm run db:migrate` (the `migrate` service), as in
   [PostgreSQL storage](#postgresql-storage-required-in-production-136-211). The target schema must be empty, or hold an earlier
   interrupted run of this tool for the same clinic.
4. **Rehearse.** `--dry-run` reads both sides, applies every refusal and reports per-table row counts. It writes nothing:
   ```bash
   docker compose -f docker-compose.deploy.yml run --rm --no-deps -e DATABASE_URL app \
     npm run migrate:sqlite-to-pg -- --from /app/agent-home/memory/vetscribe.sqlite --dry-run
   ```
   Export `DATABASE_URL` (the `vetscribe_app` URL) in the shell instead of passing `--to <url>`, so the password stays
   out of the process list and shell history.
5. **Migrate and verify.** Run the same command without `--dry-run`. Add `--archive-config <file>` when the clinic has an
   archive (#18). The run then also calls `npm run archive -- verify` against it, and fails if the archive is broken
   or holds audit events the target lacks. The JSON report lists every table with `count` and `checksum` set to
   `match`, the chains (`audit_events`, `agent_messages`, `controlled_substance_log`, `chain_heads`) set to `ok`, and
   `clinicBinding: "match"`. Exit codes: `0` verified, `1` usage, `2` refused, `3` verification failed,
   `4` unavailable. The report names only tables and checks, never values or the URL.
   - **Interrupted?** Run the same command again. Each batch commits with its progress, so a re-run first verifies the
     rows already copied, then continues. After a completed migration, a re-run only verifies and copies nothing.
   - **Refusals (exit 2):** `SOURCE_UNKNOWN_TABLE` means the source holds a table that `lib/storage/tables.js` does not
     list; never bypass it. The others are `TARGET_OTHER_CLINIC`, `TARGET_NOT_EMPTY`, `TARGET_SCHEMA_OLDER` (run
     `db:migrate` with this release first), `TARGET_SCHEMA_MISMATCH`, `TARGET_BUSY`, `SOURCE_INCOMPLETE` and
     `SOURCE_INTEGRITY`.
   - **Verification failed (exit 3):** do not switch. Fix the cause, then drop and recreate the target schema, and
     migrate again.
6. **Switch `VET_STORAGE`.** In `.env`, set `VET_STORAGE=postgres`, `DATABASE_URL` and `VET_PG_SSL`. Then
   `COMPOSE_PROFILES=postgres docker compose -f docker-compose.deploy.yml up -d --wait`. `curl /health` must show
   `"database":{"status":"ok",...}`.
7. **Smoke-test, then reopen.** Run `scripts/smoke-prescription.js` in the app container (`--config-only` in
   production, as in the deploy job). Check that a known patient and the audit history look right. Then reopen the
   clinic.

**Rollback.** Before any new writes reach PostgreSQL, redeploy the previous release tag (`.previous-tag`, a release
before DEP-06 #211) with `VET_STORAGE=sqlite` (or removed) and recreate the app. It reopens the untouched SQLite file
exactly as it was at step 1. A release with #211 refuses SQLite in production, so changing only `VET_STORAGE` is not a
rollback. After PostgreSQL has taken writes, switching back would
lose them, so treat it as a data recovery instead. Keep the SQLite file and the step 2 copy until the PostgreSQL
backups (#145) cover the clinic.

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

Clinic data lives in the named volume `vet-agent_vet-memory`. The authority is the transactional datastore `vetscribe.sqlite` (plus `-wal`/`-shm`), which holds records, protected revisions and durable audit events. `patients.json`/`visits.json` are legacy inputs that the server never reads (#209): a clinic that still has them runs `npm run migrate:legacy-json -- --source <dir>` once, with the app stopped, before its first start (see [storage-authority.md](storage-authority.md#one-time-legacy-json-import-npm-run-migratelegacy-json-209)); current copies require `npm run export -- --format json --out <dir>` (audited as `data.exported` with counts), and `backups/` holds snapshots. See [storage-authority.md](storage-authority.md) for migration, crash consistency, audit export and rollback. Backups contain patient data: store and transfer them accordingly.

The app snapshots the data hourly if anything changed (`BACKUP_INTERVAL_MS`), before every restore or revert, and on shutdown. Those snapshots are in the same database (#140), so they do **not** protect against losing it. Take volume-level or database backups too.

**Snapshot retention (#80).** Retention is by trigger and age, so a busy day of edits can never push out the hourly snapshots:

| Trigger | Kept | Setting |
|---|---|---|
| `scheduled` (hourly) | every snapshot younger than the retention period | `BACKUP_RETENTION_DAYS`, default 30 |
| `before-restore`, `before-revert`, `shutdown` (safety) | the newest N | `BACKUP_MAX_SAFETY_SNAPSHOTS`, default 20 |
| all snapshots | hard cap; prunes the oldest safety snapshots first and never a scheduled snapshot inside its retention period | `BACKUP_MAX_SNAPSHOTS`, default 1000 |

- **Decision: no pre-change snapshots.** Edits no longer write a `before-change` snapshot. Every change already commits a protected before/after revision in `vetscribe.sqlite`, and `npm run restore -- revert <change-id>` uses those. To undo one bad edit, revert it; to go back to a point in time, restore a scheduled snapshot.
- **Changed meaning of `BACKUP_MAX_SNAPSHOTS`.** It was "all snapshots, default 100" and is now an overall hard cap, default 1000. If you set it to 100 before, scheduled snapshots inside the retention period are still kept, so the directory can hold more than 100 files. Raise or remove the setting.
- **Old `before-change` snapshots** left from earlier versions count as safety snapshots and are trimmed to the newest `BACKUP_MAX_SAFETY_SNAPSHOTS` on the next snapshot.
- **Invalid values stop startup.** Each of the three settings must be a positive integer. An empty value means the default.
- **Where snapshots live (#140).** Snapshots are rows in the clinic database's `snapshots` table: on SQLite inside `vetscribe.sqlite`, on PostgreSQL in the `vetscribe` schema. Each row holds the gzip-compressed JSON body, its SHA-256, the trigger, the creation time, the clinic id and the patient and visit counts. `npm run restore -- list-snapshots` reads only those columns. The snapshot id, the insert and pruning happen in one write transaction, so two processes cannot interleave them.
- **Old snapshot files are imported once.** On the first listing or snapshot after an upgrade, every `backups/snapshot-<generated id>.json` file is inserted into the table, read back and verified (body hash, and the same patients and visits as the file), then renamed `<name>.imported`. The old `backups/index.json` becomes `index.json.imported`. Nothing is deleted, so after checking the listing you can archive or remove the `.imported` files yourself. The log gives counts only: `backup: N snapshot file(s) imported into the database`. A file with bad content (not JSON, or not a snapshot object) is left in place (`backup: N invalid snapshot file(s) not imported`). A file whose id already exists in the table with different content is also left in place (`... differ from the database row with the same id`). Other names, directories and symlinks are ignored, as before.
- **Quarantine.** A row whose body fails its hash, gunzip or shape check is marked `quarantined` when it is read. The log says `backup: 1 invalid snapshot quarantined in the database`. A quarantined row is never listed, restored or pruned. Delete it with SQL after inspecting it (`DELETE FROM snapshots WHERE id = '<id>' AND quarantined`). Before that, take a volume or database backup.
- **A snapshot counts only once it is committed.** If the write fails, nothing is recorded, and the next snapshot retries.
- **Disk use.** Each snapshot is a compressed full copy of patients and visits, stored in the database (so database backups include them). With the defaults, expect up to 30 × 24 = 720 scheduled snapshots plus 20 safety snapshots. Lower `BACKUP_RETENTION_DAYS` if the volume is small.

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

**Built-in point-in-time recovery** (`scripts/restore.js`, the same as `npm run restore`; admin-only, not exposed over HTTP). It uses the same storage settings as the app (`VET_STORAGE`, `DATABASE_URL`, ...), so on PostgreSQL it lists and restores the snapshots in the database. Listing is safe while running:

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

**Revert never orphans visits or silently drops prescriptions (#90).**
- **Decision: no cascade.** Reverting a change that *created* a patient deletes that patient, so it is **always refused** while any visit references the patient, and `--force` does not override it. There is no `--cascade-visits`: there is no safe archive target for live visits. Revert or reassign those visits first (for example, revert each visit's creation), then revert the patient creation.
- Reverting a change that *created* a visit deletes that visit. If the visit has any medication entries (saved prescription records or not), the revert is refused unless you pass `--remove-prescriptions` with a 10 to 500 character `--reason`. `--force` and `--force-prescription` do not cover this.

```bash
docker compose -f docker-compose.deploy.yml run --rm --no-deps app \
  node scripts/restore.js revert <change-id> --remove-prescriptions --reason "Visit opened on the wrong patient by mistake"
```

- The same recovery transaction records `visit.revert_prescription_removed` (the change ID, the visit ID and the entry count; never the reason) next to the `visit.revert` event.
- The reason and every removed entry, exactly as saved, go into a protected revision (kind `visit_revert_prescription`) that the event references. Revision history is append-only.
- A refused revert changes nothing and leaves no safety snapshot. Each guard runs before the recovery transaction and again inside it, and the safety snapshot is written in that same transaction (#131), so a refusal at either point commits nothing.

**Revert and restore re-check extra-label records against the species they leave (#131).**
- Before anything is written, `revert <change-id>` and `restore <snapshot-id>` build the patients and visits exactly as they would be afterwards and apply #52's extra-label rule to every visit whose species context or extra-label entries the operation changes. A food-animal or unrecorded species needs a withdrawal time on each extra-label entry. A visit whose patient would be missing afterwards (for example a snapshot that has the visit but not its patient) is always refused, even if its entries carry a withdrawal time. Visits the operation does not change are not re-judged.
- If any visit would break the rule, the command exits 1 with `error: Reverting change <id> would leave visit <visit-id> with an extra-label record that does not meet the rules ...` (or `Restoring snapshot <id> ...`). The message names only the visit IDs, up to five, then `and N more`. It never shows drug names, species, patient details or the reason. Nothing changes: no record, no audit event, no revision and no safety snapshot. The check runs again inside the write transaction, so a change that lands in between is also refused, and that refusal also leaves no safety snapshot.
- `--force` does not override it. Prefer fixing the cause (for example, record the withdrawal time on the visit through the normal app, or choose another snapshot). If the restored species is correct and the entry must stay as is, only a reasoned override proceeds, with the same `--reason` rule as #53 (10 to 500 characters after trimming):

```bash
docker compose -f docker-compose.deploy.yml run --rm --no-deps app \
  node scripts/restore.js revert <change-id> --force-prescription --reason "Herd confirmed as cattle by the attending vet"
docker compose -f docker-compose.deploy.yml run --rm --no-deps app \
  node scripts/restore.js restore <snapshot-id> --force-prescription --reason "Herd confirmed as cattle by the attending vet"
```

- The CLI then prints `; overrode the species check for N visit(s) (audited as prescription.force_species, kept in revision history)`.
- **Verify the evidence.** The same recovery transaction records one `prescription.force_species` event next to the `<type>.revert` or `storage.restore` event that caused it (`causationId`). The event has the change or snapshot ID as `target`, the visit IDs in `scope.recordIds`, and `metadata` `{ count, source: "recovery" }` only, never the reason. Its `protectedRevisionRef` names a protected revision (kind `prescription_force_species`) that keeps the trimmed reason and the affected extra-label entries. Check with `node scripts/restore.js export-events | grep prescription.force_species`.
- If the same operation also drops a saved prescription, the one `--force-prescription --reason` covers both, and `prescription.force_removed` is recorded as well. Repeating a forced restore that changes no species context writes no second `prescription.force_species`.

Each successful restore or revert saves the previous state as a new safety snapshot (`before-restore` or `before-revert`), so it can itself be undone. The snapshot is written in the same transaction as the recovery from the state that transaction read (#131), so it exists only if the recovery commits. Both run as one recovery transaction in the datastore and record `storage.restore` or `<type>.revert` audit events; no prior event is removed. `node scripts/restore.js verify` checks integrity and audit health, and `node scripts/restore.js export-events` prints committed audit events as NDJSON (dedupe by `eventId`). Compose needs `IMAGE_REPO` and `IMAGE_TAG` exported as above.

## AI model providers and failover (HA-10, #214)

**Configuration.** `VET_AGENT_MODELS` is the ordered list of models every agent may use, comma-separated `provider/model-id` (the first slash separates the provider), for example `openrouter/minimax/minimax-m2.7,openai/gpt-5.1`. Unset, `VET_AGENT_PROVIDER`/`VET_AGENT_MODEL` is a one-item list, so an existing deployment behaves as before. A malformed list stops startup and names the entry's position, never its text. Keys: `OPENROUTER_API_KEY` for `openrouter` and `OPENAI_API_KEY` for `openai`, both in the VM's `.env` only (like the OpenRouter key, never in GitHub or the image). `VET_AGENT_STALL_TIMEOUT_MS` (default 30 000) is how long an attempt may send nothing, while no tool runs, before it counts as a timeout.

**What fails over.** A model request that times out, gets a 5xx or a 429, or cannot connect moves to the next listed model within the request's time budget. A 4xx (including authentication) or a refusal does not. A chat turn restarts on the next model from the staff member's message, never after a write was proposed in that turn. Each provider has a circuit breaker: 5 consecutive failures, or more than half of at least 10 calls in 60 s, open it; it is retried with one trial call after 15 s, doubling to 5 minutes, and closes when the trial succeeds. Breaker state is per process.

**Only evaluated models serve (K2).** A model serves the clinic agent (chat and intake) only with a recorded, passing, live **clinical** report for that exact model, and Ask Rx only with its own passing live **Rx** report, both bound to the current agent behaviour. That holds for failover models too: an unevaluated model is never selected. The draft agents use only the first listed model and never fail over. In production, the clinic agent with no evaluated model shows "The assistant is unavailable right now; nothing was sent to a model." and the provider status reason is `not_evaluated`. Development may use an unevaluated first model and logs a warning saying so.

**Record a report (paid; owner step).** For each listed model, with that model's key in the environment and the clinic's absolute `VET_DATA_DIR` (and `VET_CLINIC_ID` when bound):
1. Run the full live clinical suite for that model: `VET_EVAL_MODEL=<provider>/<id> VET_EVAL_API_KEY=<key> npm run test:eval -- --report clinical.json`. A capped run (`EVAL_MAX_CASES`) cannot be recorded.
2. Record it: `npm run eval:record -- --suite clinical clinical.json`. It prints `Recorded clinical report <id> for <provider>/<id>`; an incomplete, failing, replayed or edited report is refused.
3. For Ask Rx: `npm run test:eval -- --suite rx --report rx.json` with that model in `VET_AGENT_MODELS`, then `npm run eval:record -- --suite rx rx.json`. The clinic admin's Rx switch is unchanged and still decides whether Ask Rx is on.
4. A running service reads new reports within 30 seconds. Any change to the agent's instructions or tools needs new reports.

**Upgrade step (before deploying this release).** An existing production deployment must record a live clinical report for its current model first (step 1 and 2 above, against the current `VET_AGENT_PROVIDER`/`VET_AGENT_MODEL`). Without one, chat and intake are unavailable after the upgrade. This release also changes the Rx agent's behaviour digest, so record a new Rx report and re-approve the Rx switch.

**Add a provider.** Add the key to the VM's `.env`, record clinical and Rx reports for the new model (above), then append it to `VET_AGENT_MODELS` in the GitHub environment and deploy. Only then is it a failover.

**Watch.** Each failover logs `agent provider failover: agent=<id> provider=<p> toProvider=<q> reason=<code>`. When nothing can serve, one `agent providers: all providers down (agent=<id> reason=<code>)` line is logged per outage and one `agent_providers_down` (critical) row is written to the alert outbox (paging arrives with OBS-03, #188). The run's `workflow.run_end` audit event records the `provider` and `model` that served each turn, and reason `provider_unavailable` when none did. Readiness (`/health`) never depends on a model provider: approvals and the deterministic screens keep working during an outage.

## Roster and reference data in the database (DB-05, #138)

**Veterinarian roster.** The running service keeps the roster in the clinic database (`veterinarians` table), not in
`agent-home/veterinarians.json`. On the first start after this release the service imports that file once, in one
transaction, and records `clinic.veterinarian.imported`. A malformed file (bad JSON, a duplicate id or `staffId`, a
bad DEA check digit, only one of the DEA pair) stops start-up with a message that names the row and the rule, never the
value, and imports nothing: fix the file and start again. After a completed import the file is ignored, even if it
changes; there is no second import. A clinic with no file starts with an empty roster.

From then on clinic administrators manage the roster on the **Veterinarian roster** page (`/roster.html`, linked from
the top bar for admins) or through `GET|POST /api/admin/veterinarians` and `POST /api/admin/veterinarians/:id`
(send `expectedRevision`; a stale edit gets 409). Only staff with the OIDC role `admin` may use them; everyone else,
and every machine client, gets 403 and a `clinic.veterinarian.admin` denial event. Veterinarians are never deleted:
`DELETE` is refused (405), and the database rejects deletes and id changes. Deactivate instead (`active: false`); a
deactivated vet cannot be assigned or sign prescriptions, and an admin can reactivate them.

Every change records `clinic.veterinarian.created|updated|deactivated|reactivated` with the changed field names in
`metadata.fields`. The before and after values are in a protected revision (`roster_change`) with the DEA number masked
to its last two digits. The DEA number is never in audit events, revisions, errors, logs or the admin API.

**Catalog artefacts.** The reviewed files in `agent-home/rx/` stay in git. Their manifest
(`catalog-manifest.json`) lists the SHA-256 and size of every loaded file under `artifacts`; `scripts/build-catalog.js`
writes that section. On start the service verifies every listed file against the manifest, loads that version into
`catalog_versions` and its child tables (`catalog_drugs`, `dea_controlled_names`, `extra_label_drugs`,
`name_exclusions`) in one transaction, activates it if this version has never been active, and then serves only the
database's active version. A repeated load of the same version and manifest hash does nothing; the same version with
different files is refused, and a file that does not match the manifest is refused before anything is written. In both
cases start-up stops and the previously active version stays in the database.

Operator commands (`node scripts/catalog.js`, with the app's `VET_STORAGE`, `DATABASE_URL` and `VET_CLINIC_ID`):

| Command | What it does |
|---|---|
| `status` | Active version, loaded versions and every activation |
| `load [--dir agent-home/rx]` | Verify and load a reviewed artefact directory (idempotent) |
| `activate --version YYYY-MM` | Activate a loaded version in one audited transaction (`clinic.catalog.activated`) |
| `rollback --version YYYY-MM` | Activate an earlier version; restarts do not undo it |

Activation runs the database-relative gates of #101 against the active version: `large-removal` (more than 5% of
sections removed or withdrawn) and `count-floor` (fewer than 500 sections). A tripped gate refuses the activation
(exit 2) and changes nothing; after review, `--accept-gates` activates anyway and the event records
`metadata.reason: "approved"`. Exit codes: `0` done, `1` usage or failure, `2` refused. Running services pick up an
activation on their next recovery interval (`VET_RECOVERY_INTERVAL_MS`), and catalog age (#102), prescription flags
(#103) and the detection lists follow that version. Catalog versions are never deleted.

## DEA registrations and the controlled-substance log (MA-09, #51)

**Roster fields.** Each veterinarian on the roster (the database roster since #138; `agent-home/veterinarians.json` is its one-time import source) who prescribes controlled (DEA-scheduled) drugs needs both:

- `deaRegistration`: two capital letters then seven digits, for example `AN1234563`. The last digit is the DEA check digit and is validated.
- `deaExpiresAt`: the registration's expiry date as `YYYY-MM-DD`.

Give both fields or neither. A malformed value, or only one of the two, is a roster error, and roster reads fail closed. The values in the repository's example roster are synthetic: they pass the check digit but belong to no one. Replace them with the clinic's real registrations, and remove them from any veterinarian who has none. `GET /api/veterinarians` never returns either field.

**What is enforced.** A new medication entry is treated as scheduled when its FDA catalog section is scheduled, or when its name contains a name from the reviewed controlled-name list (for example "buprenorphine", "morphine" or "Telazol"), even with no `fdaReference`. Before matching and saving, the server normalises each medication name:
- NFKC
- accents and other combining marks removed
- the dotless ı mapped to i
- a micro sign in a unit ("25 µg/h") written as "mc" ("25 mcg/h")
- invisible format characters (zero-width spaces, soft hyphens) removed
- whitespace collapsed

A name that is empty after this, or that still contains a letter outside the Latin script, is refused and nothing is saved. Cyrillic and Greek look-alike letters could otherwise hide a controlled name. The saved entry and the log row carry the normalised name. On every entry, `quantityDispensed` and `quantityUnits` must be given together or not at all. A scheduled entry is saved only when:

1. it was approved through the prescriber-only approval card, by the prescriber's own linked staff account (in clinic-scoped deployments)
2. the prescriber's registration is on the roster and `deaExpiresAt` is not before the prescribing date (UTC)
3. `quantityDispensed` and `quantityUnits` are given

Otherwise the change is refused with a message that names what is missing, and nothing is saved. The server adds `deaSchedule` and `deaRegistration` to the saved entry. Callers cannot set them. The Rx recommendation agent still never recommends scheduled drugs, and its prescribe button stays disabled for them.

**The controlled-name list** is `agent-home/rx/dea-controlled-names.json`.
- **What it holds:** generic names and common veterinary brand names. A generic's schedule and citation are its own numbered entry in 21 CFR 1308.12 to 1308.15. A brand cites its active ingredient's paragraph, or the combination paragraph that schedules it (for example Euthasol, 1308.13(c)(1)(iii)).
- **How matching works:** whole words, ignoring case. Only letters block a match, so "Ketamine100mg/mL" is still ketamine. When several names match (a combination product, or a brand plus its ingredient), the most restrictive schedule wins.
- **Limit:** a manual entry whose name is not on the list, such as a misspelling, an unlisted brand or a new substance, cannot be detected as controlled. It is saved as an ordinary prescription. Staff must use a listed generic name for controlled drugs.
- **Not listed on purpose:** substances that are not federally scheduled, such as gabapentin (state-scheduled only) and xylazine, The file's `excluded` section records each one and why.
- **Codeine** is listed as C-II (1308.12(b)(1)(i)) even though some low-concentration preparations are C-III or C-V. A name cannot show the concentration, so every codeine entry, including combination products, needs C-II records. That is a deliberately conservative choice.
- **Maintaining it:** add a name only when you can cite its 21 CFR 1308.12 to 1308.15 paragraph, and set `reviewedAt`.
  - For generics, use the eCFR text the catalog is built from.
  - For brands, use the active ingredient on the FDA label.
  - `test/controlled-substances-names.test.js` checks every generic against the bundled part 1308 text (`test/fixtures/dea-part1308.xml`) and fails on a wrong schedule or an unsourced entry.
  - When DEA reschedules a substance, update the fixture, the list and the catalog together.
  - The list is read at process start, so restart the service after a change.

**The log.** Each saved scheduled entry also writes one row to the `controlled_substance_log` table in `vetscribe.sqlite`, in the same transaction as the visit change. Rows are append-only (database triggers refuse UPDATE and DELETE) and hash-chained: `hash = sha256(prev_hash + canonical JSON of the row without seq and hash)`, starting from 64 zeros.

**Export.** A clinic admin signed in through OIDC can download the log as CSV:

```
GET /api/controlled-substances/export?from=YYYY-MM-DD&to=YYYY-MM-DD&drug=<optional name>
```

- `from` and `to` are UTC prescribing dates, inclusive, at most 366 days apart.
- `drug` matches any drug name containing the text, ignoring case.
- Other roles and machine credentials get 403.
- Each export, and each refused attempt, writes a `controlled_substance.export` audit event, which you can see in the audit history.
- Cells that a spreadsheet could run as a formula are prefixed with `'`.

**Local development mode** keeps its "Local development approval" path, so any local user can approve. The log records `approved_by` as `local-development`.

## Retention: prescription records and agent messages (five years)

**Policy.** Prescription records and agent-to-agent conversations are kept for **at least five years**, then archive-only (#53).

**What is retained, and where.**

| Record | Clinic authority (`vetscribe.sqlite`) | Off-server archive class (`lib/storage/retainedTables.js`) |
|---|---|---|
| Agent-to-agent messages, full text | `agent_messages` (hash-chained) | `agent-messages`, one record per row |
| Controlled-substance log, one row per approved scheduled entry (#51) | `controlled_substance_log` (hash-chained) | `controlled-substances`, one record per row |
| `agent.message`, `controlled_substance.export`, `prescription.force_removed`, `prescription.force_species` and every other audit event | `audit_events` | The audit class the policy's `classification` gives the action |
| Medication entries (FDA prescription records) on visits | `records` and protected `revisions` | Covered through their `visit.*` audit events |

**No early deletion.**
- Database triggers abort every `UPDATE` and `DELETE` on `agent_messages`, `controlled_substance_log` and `audit_events`.
- No code path deletes, updates, drops or alters a retained table. A grep guard test enforces this (`test/retention-integration.test.js`).
- No purge job exists. Snapshot pruning only removes snapshot files in `backups/`.
- The archive copies rows. It never moves them.

**On PostgreSQL the database enforces it twice (#135, #142).** The `append_only` triggers abort `UPDATE`, `DELETE` and
`TRUNCATE` on the retained tables, `audit_events`, `revisions`, `catalog_flags` and `catalog_flag_acks`, even for the
schema owner. The app role has no `UPDATE`, `DELETE` or `TRUNCATE` grant on them, and the archive reader has only
`SELECT`. `RETENTION_INVENTORY` in `lib/storage/retainedTables.js` classifies every append-only table, none with a purge
rule, and a unit test fails if a new append-only table is not classified. The grep guard also scans the SQL migrations
(`lib/storage/migrations/**/*.sql`).

### Archive reader role on PostgreSQL (#142)

The archive reads the five-year retained tables as its own read-only role. It has `USAGE` on the clinic schema and
`SELECT` on `agent_messages`, `controlled_substance_log`, `audit_events`, `meta` (clinic binding) and
`schema_migrations` (checksum check) only (`ARCHIVE_READER_TABLES`). It has no access to patients, visits, sessions,
snapshots, archive state or alerts, and it cannot write anything. The audit lane, checkpoint, lock and alert outbox
still use the app identity (`DATABASE_URL`).

1. **Create the role once per cluster** (as an administrator; the migration job never creates roles or passwords):
   ```sql
   CREATE ROLE vetscribe_archive_reader LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '<long random value>';
   ```
   Never grant it membership in `vetscribe_app` or the owner role.
2. **Grant.** Run `npm run db:migrate`. After every migration the runner revokes everything the role holds in the schema
   and grants exactly the allowlist, so a replay also removes drift. If the role does not exist yet, the runner skips it.
3. **Configure the archiver host** with `VET_ARCHIVE_READER_DATABASE_URL=postgres://vetscribe_archive_reader:<password>@<host>/<db>`.
   It is a secret, like `DATABASE_URL`, and the same `VET_PG_SSL` rules apply. `run`, `health` and `reconcile` need it
   when `VET_STORAGE=postgres`.
4. **Verify.** `npm run archive -- health --config archive.config.json` exits 0 and lists `retained.<class>.sourceLastSequence`.
   Before reading a row the reader checks its own role and stops with exit 2 and one code on stderr:

   | Code | Meaning | Fix |
   |---|---|---|
   | `ARCHIVE_READER_NOT_CONFIGURED` | `VET_ARCHIVE_READER_DATABASE_URL` is not set | Set it (step 3) |
   | `ARCHIVE_READER_PRIVILEGED` | The role can write, create, owns the schema, is a superuser, or inherits such a role (for example the app URL was used) | Use the reader role; remove the extra grant or membership; rerun `db:migrate` |
   | `ARCHIVE_READER_GRANT_MISSING` | No `USAGE` or no `SELECT` on an allowlisted table (revoked, or migrate never ran with the role present) | Rerun `npm run db:migrate` |
   | `ARCHIVE_READER_GRANT_DRIFT` | The role can read a table outside the allowlist | Rerun `npm run db:migrate` (it revokes everything first) |
   | `ARCHIVE_READER_SCHEMA_DRIFT` | Wrong schema, or a retained table or column is missing | Check the database and the migration state |
   | `ARCHIVE_CLINIC_MISMATCH` | The URL points at another clinic's database or an unbound one | Fix the URL |

   A login or query failure is `ARCHIVE_SOURCE_UNAVAILABLE` (exit 4). No output contains the URL, the password or record values.
5. **Rotate** with `ALTER ROLE vetscribe_archive_reader PASSWORD '<new value>'`, then update the secret. **Revoke** with
   `ALTER ROLE vetscribe_archive_reader NOLOGIN` (the archive stops with `ARCHIVE_SOURCE_UNAVAILABLE`), or
   `REVOKE ALL ON ALL TABLES IN SCHEMA vetscribe FROM vetscribe_archive_reader` (which the next `db:migrate` restores).

This is an application-side read-only capability. It does not configure provider-side Object Lock or complete the
wider #18 archive activation, which stays blocked on its approval record.

**Revert and restore cannot silently remove a prescription.**
- `restore <snapshot-id>` and `revert <change-id>` are refused, and nothing changes and no safety snapshot is committed, if the result would remove or rewrite a saved medication entry (one with `prescribedAt`). `--force` does not override this.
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

- **Read-only source.** On SQLite, retained tables are read through a read-only connection to the authority file. On PostgreSQL (#142) they are read in read-only transactions as the separate `vetscribe_archive_reader` role (`VET_ARCHIVE_READER_DATABASE_URL`), never the app's connection; see [Archive reader role on PostgreSQL](#archive-reader-role-on-postgresql-142). Each class has its own checkpoint (scope `retained/<class>` in `archive_checkpoints`), and its sequence is the table's `seq`.
- **Archive state in the database (#140).** `npm run archive` uses the app's storage settings. It keeps the archiver's state in the clinic database instead of files: the checkpoint and the exact bytes of a pending batch in `archive_checkpoints` (one row per lane), and the lock as `authority.acquireLock`.
  - **The lock.** On SQLite it is a fenced lease row in `leases` (kind `exclusive-lock`), renewed every 20 s and taken over only after 60 s without renewal. On PostgreSQL it is a session advisory lock, which drops when the archiver exits.
  - **A second archiver** exits 4 with `ARCHIVE_LOCKED`. No stale lock file needs removing.
  - **`checkpointDir`.** It is ignored and may be removed from `archive.config.json`. Existing checkpoint files are **not** imported. On the first run, the archiver halts in `reconcile_required` at the first existing key, and `npm run archive -- reconcile` rebuilds the checkpoint from the verified archive, as for a lost checkpoint.
  - **"Lost checkpoint" now means** a deleted `archive_checkpoints` row.
- **Alerts outbox (#140).** Every archive alert is a row in the database `alerts` table: code, severity, clinic, time and value-free details. Monitoring can read the rows that need attention, for example `SELECT * FROM alerts WHERE severity = 'critical' ORDER BY seq DESC`.
  - **Webhook.** It stays optional (`alerts.webhookUrl`). With it, each new alert first retries up to 20 earlier `pending` alerts in order. An alert is marked `delivered`, or `failed` after 10 attempts. Without a webhook, alerts are recorded with delivery `none`.
  - **The file sink.** `alerts.file` (JSONL) still works as an extra copy.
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

## Operational metrics (OBS-01, #186)

Set `VET_METRICS_ENABLED=true` and give Prometheus a `VET_API_CLIENTS` credential with only the `metrics-read` scope.
Scrape each replica at `/api/metrics`. [metrics.md](metrics.md) lists the metric families and explains what a missing
value means.

## Secret rotation

- **App credentials**: follow the [credential rotation runbook](../security/credential-rotation.md) for machine tokens, staff OIDC, PostgreSQL role passwords, archive signing keys and model provider keys.
- **SSH deploy key**: generate a new pair, append the new public key to `authorized_keys`, update the `DEPLOY_SSH_KEY` environment secret, run a staging deploy to confirm, then remove the old public key.
- **`DEPLOY_KNOWN_HOSTS`**: update the environment secret after any VM rebuild or host-key change, re-verifying the fingerprint out of band. Deploys refuse unknown or changed host keys by design.
- **Registry credentials**: none stored; the job token expires with each run.

## Rolling deploys for replicas (#181)

Use `docker-compose.replicas.yml` for two app replicas on one Compose host with shared PostgreSQL 16 and an nginx TLS endpoint. The release workflow above uses the single-app Compose definition. The deployment host needs Node.js 24 for the replica commands and a checkout that includes `deploy/` and `scripts/`.

In the Compose variables file, set `IMAGE_REPO` to the full image repository, such as `ghcr.io/jbaker7989/vetmanagementservice`, and set `IMAGE_TAG` to the deployed immutable tag. Set `VET_APP_ENV_FILE` to the restricted app environment file with the clinic, staff OIDC, `ALLOWED_ORIGINS` and provider settings described above. The origin and registered OIDC callback must match the published HTTPS endpoint. Set `DATABASE_URL` for the app role and `VET_PG_MIGRATE_URL` for the owner role, using the Compose hostname `postgres`, and supply `VET_PG_OWNER_PASSWORD` and `VET_PG_APP_PASSWORD` from the secret store. The stack defaults to PostgreSQL TLS in `require` mode. The [PostgreSQL storage section](#postgresql-storage-required-in-production-136-211) covers installing a database CA for `verify-full`.

Set `VET_PROXY_CERT_DIR` to a protected directory containing the endpoint certificate chain as `localhost.pem` and its private key as `localhost-key.pem`. nginx publishes on loopback port 3443 by default. Set `VET_PROXY_BIND` and `VET_PROXY_PORT` for the approved host interface and port. The app and database have no published ports. For a fresh project, start the stack and verify TLS and readiness using the CA for the public hostname.

```sh
docker compose --env-file "$COMPOSE_VARS" -f docker-compose.replicas.yml up -d --wait
curl --fail --cacert "$TLS_CA" "$VET_ORIGIN/readyz"
```

For a deploy, retain the previous image tag and make the new image available from the registry. The rolling command verifies the applied checksums and checks whether every serving replica can use the schema after any pending expand migrations. Incompatible migrations and the first compatibility-ledger release require a [database cutover](#database-cutover-for-an-incompatible-schema). After the rolling command succeeds, set `IMAGE_TAG` in the Compose variables file to the new tag for future operations. The command detaches, stops, and replaces each replica in sequence. It first checks a replacement's own `/readyz` through nginx, admits it to the pool, and then verifies that nginx actually selects it for `/readyz` from the pool before moving on.

```sh
node scripts/rolling-deploy.js roll "$NEXT_TAG" -- --env-file "$COMPOSE_VARS"
```

Scale up with the third app service and scale down by withdrawing it from the pool before stopping it. The `add` command starts the profiled service using the configured `IMAGE_TAG` and admits it after readiness. To drain `app1` or `app2` by hand for maintenance, use the same `drain` command with its service name and use `add` to bring it back. The command refuses to drain the last ready pool member.

```sh
node scripts/rolling-deploy.js add app3 -- --env-file "$COMPOSE_VARS"
node scripts/rolling-deploy.js drain app3 -- --env-file "$COMPOSE_VARS"
```

If a replacement fails readiness, review that replica's logs. It stays out of the pool and the rollout leaves the next replica in place. The rollout command reads `VET_ROLL_READY_MS` from its environment and defaults to 60000 per readiness stage. Use `rollback` to replace the app images with the previous tag, then set `IMAGE_TAG` back in the Compose variables file and verify `/readyz`. The previous image must support the applied migrations. See [PostgreSQL migration policy](database-migrations.md) for compatibility diagnostics.

```sh
node scripts/rolling-deploy.js rollback "$PREVIOUS_TAG" -- --env-file "$COMPOSE_VARS"
curl --fail --cacert "$TLS_CA" "$VET_ORIGIN/readyz"
```

The proxy persists the pool across restarts. During normal operations, use the rolling command to replace app containers.

Staff stay signed in because sessions are shared in PostgreSQL. nginx uses a consistent hash of the chat session header to prefer the same replica. During a withdrawal only affected sessions move, and the next replica can recover the durable transcript. An admitted stream has up to `VET_DRAIN_MS` to finish after SIGTERM. A turn waiting on an approval may end during shutdown, with the pending approval available on another replica. nginx retries eligible reads when a peer fails or returns 503. It never resubmits a POST already sent to a replica. This retry policy is `deploy/replicas-retry-managed.conf`, which Compose mounts as the include `/etc/nginx/vet/replicas-retry.conf` (#286). The proxy's start script refuses to start nginx, and `docker compose logs proxy` shows a `replicas-proxy-start:` message, if `deploy/replicas-proxy.conf` doesn't include that file exactly once, sets its own retry directives, names `non_idempotent` or has no single `upstream vet_replicas {` block. A request refused during draining receives a clean 503 with `REPLICA_DRAINING` when it reaches the app, so staff can resend that request.

In a synthetic rehearsal, run the smoke driver against the HTTPS origin before starting the rollout and send it SIGTERM after the rollout ends. Pass the test CA, a restricted file holding the signed-in test staff cookie, and a JSON file with the `path` and `body` of a synthetic prescription correction, including its `idempotencyKey`. The driver sends readiness and patient reads and repeats the same correction submission. It emits a timestamp and status for each request and exits nonzero after any failed request.

```sh
node scripts/deploy-smoke.js "$VET_ORIGIN" "$TLS_CA" "$COOKIE_FILE" "$SYNTHETIC_WRITE_JSON"
```

### Rollout lock and stale-lock steps (#277)

Each `roll`, `rollback`, `add` and `drain` command takes one lock for the project before it reads or changes the pool, and releases it when the command ends, whether it succeeded or failed. The lock is the directory `/var/lib/vet-routing/roll.lock` in the proxy's routing volume. Its `holder` file records the holding command, the host name, the process ID, the UTC start time and a random token. It holds no credentials. A second command that runs while the lock is held changes nothing and exits with an error like this:

```text
Another rollout command holds the lock (drain app1 on ops-host, pid 4242, since 2026-12-28T10:00:00.000Z); wait for it to finish, or follow the runbook's stale-lock steps for /var/lib/vet-routing/roll.lock
```

Wait for the named command to finish, then rerun yours. The rerun checks the pool again, so a `drain` still refuses to remove the last ready replica.

A command that is killed (for example by SIGKILL, Ctrl-C, a closed terminal or a host restart) leaves the lock in place on purpose, because its Compose child processes may still be stopping or starting a replica. To clear a stale lock:

1. Read the holder record.
2. On the named host, confirm that the process ID has exited and that no `docker compose` command for the project is still running.
3. Inspect the serving pool.
4. Remove the record and the lock directory.
5. Rerun the interrupted command, or roll back.

```sh
docker compose --env-file "$COMPOSE_VARS" -f docker-compose.replicas.yml exec -T proxy cat /var/lib/vet-routing/roll.lock/holder
ps -p "$HOLDER_PID"   # on the holder's host: no output row means the process has exited
docker compose --env-file "$COMPOSE_VARS" -f docker-compose.replicas.yml exec -T proxy wget -qO- http://127.0.0.1:8080/pool
docker compose --env-file "$COMPOSE_VARS" -f docker-compose.replicas.yml exec -T proxy sh -c 'rm -f /var/lib/vet-routing/roll.lock/holder && rmdir /var/lib/vet-routing/roll.lock'
```

A refusal that says `holder not recorded` means the command stopped between creating the lock and writing its record, or the lock came from a version without records. Use the same steps and identify the command from the operator's shell history. A command whose release fails, or whose lock was cleared and taken by another command while it ran, leaves the lock in place and says so. Check the lock with the same steps.

### Database cutover for an incompatible schema

Use this procedure on the managed replica Compose stack when the rolling preflight directs you here. **The first release with the compatibility ledger requires a one-time cutover.** Older app images require an exact ledger and fail `/readyz` as soon as the new migration is recorded, even though it only adds columns. Retain the previous immutable image tag and use the new checkout's deployment scripts.

1. Schedule a maintenance window for the clinic. Pause other jobs or clients that write directly to PostgreSQL. Assign `CUTOVER_BACKUP_DIR` to a protected, durable host directory with space for a full archive of the `vetscribe` schema. Pre-pull the target image. Install the cutover-aware nginx configuration before the window, keeping the existing routing volume.

   ```sh
   install -d -m 700 "$CUTOVER_BACKUP_DIR"
   IMAGE_TAG="$NEXT_TAG" docker compose --env-file "$COMPOSE_VARS" -f docker-compose.replicas.yml pull app1 migrate
   docker compose --env-file "$COMPOSE_VARS" -f docker-compose.replicas.yml up -d --no-deps --force-recreate proxy
   curl --fail --cacert "$TLS_CA" "$VET_ORIGIN/readyz"
   ```

2. Enable maintenance, drain and stop every app replica, write the restore point, run the candidate migrator, and start the target image in the existing nginx pool. The command checks each replica's own `/readyz` and the routed probe before lifting maintenance. Staff see **VetScribe is updating**. API clients receive HTTP 503 with `Retry-After: 30`.

   ```sh
   node scripts/db-cutover.js cutover "$NEXT_TAG" "$CUTOVER_BACKUP_DIR" -- --env-file "$COMPOSE_VARS"
   ```

3. Verify public readiness. Set `IMAGE_TAG` in the Compose variables file to the newly deployed tag. Confirm a signed-in staff session can open the patient list. In a synthetic rehearsal, use the same staff cookie and prescription correction fixture as the rolling smoke test above. Start that smoke test after maintenance ends and stop it with SIGTERM after observing successful readiness, reads, and a write.

   ```sh
   curl --fail --cacert "$TLS_CA" "$VET_ORIGIN/readyz"
   node scripts/deploy-smoke.js "$VET_ORIGIN" "$TLS_CA" "$COOKIE_FILE" "$SYNTHETIC_WRITE_JSON"
   ```

The command records the maintenance interval and the timestamped `pg_dump` file. The 2026-12-28 Docker rehearsal measured **3.915 seconds** of maintenance for two replicas on a small synthetic PostgreSQL 16 database. Plan clinic downtime for graceful drain, backup, migration, startup and readiness. Rehearse with the expected database size and release-specific SQL before settling the clinic window. Each replica readiness wait defaults to 60 seconds and can be set with `VET_CUTOVER_READY_MS`. Keep the restore point protected through the rollback window.

#### Recover or roll back

The command stops at the failed step and leaves the proxy in maintenance after an interrupted cutover. The marker persists across proxy restarts. Check maintenance status and the intended pool from the operator host. The cutover, restore and fix-forward commands take the same rollout lock as the rolling commands, and record themselves as its holder (for example `cutover next-tag on ops-host, pid 4242, since …`). If the lock remains after a crash, follow the [rollout lock and stale-lock steps](#rollout-lock-and-stale-lock-steps-277) above.

```sh
docker compose --env-file "$COMPOSE_VARS" -f docker-compose.replicas.yml exec -T proxy wget -qO- http://127.0.0.1:8080/maintenance
docker compose --env-file "$COMPOSE_VARS" -f docker-compose.replicas.yml exec -T proxy wget -qO- http://127.0.0.1:8080/cutover-pool
```

- **Restore and start the previous release.** Use the exact archive printed by the cutover command and the image that was running when it was taken. This replaces the entire managed PostgreSQL schema in one transaction, so writes made after the restore point are lost. If staff resumed work, establish the records affected before choosing this path. The script leaves maintenance active until the old replicas are ready.

  ```sh
  node scripts/db-cutover.js restore "$PREVIOUS_TAG" "$RESTORE_FILE" -- --env-file "$COMPOSE_VARS"
  curl --fail --cacert "$TLS_CA" "$VET_ORIGIN/readyz"
  ```

- **Fix forward.** Use a corrected image that supports the current ledger. The script keeps maintenance on, captures a fresh restore point, applies any remaining compatible migration history, checks readiness, and reopens service. Keep the original restore point. When the ledger is unchanged, the previous image can serve again once its readiness check passes.

  ```sh
  node scripts/db-cutover.js fix-forward "$FIXED_TAG" "$CUTOVER_BACKUP_DIR" -- --env-file "$COMPOSE_VARS"
  curl --fail --cacert "$TLS_CA" "$VET_ORIGIN/readyz"
  ```

If a contract committed or the ledger changed, the command directs you to restore or fix forward. It prints the same choices when the transaction outcome is unknown. Finish either path by setting `IMAGE_TAG` to the now-serving tag and repeating the readiness and staff smoke checks.

## Shutdown behaviour

SIGTERM and SIGINT mark the app unready before refusing new work. Admitted requests can finish during `VET_DRAIN_MS` (10 s). After that window the app closes the listener, releases local leases, takes a final snapshot and closes storage. `SHUTDOWN_TIMEOUT_MS` (10 s) bounds cleanup. Set `VET_STOP_GRACE_PERIOD` (25 s) above the sum of both app timers so the app's own deadlines fire before Compose sends SIGKILL. Expected logs are `shutdown: received SIGTERM, draining server` followed by `shutdown: complete`.

## Constraints

- **Replicas and availability.** The replica Compose project keeps serving through a planned app replacement. PostgreSQL, nginx, and the Compose host are shared dependencies. The consistency model, the 99.99% availability target, RPO and RTO are in [ADR HA-01](adr-ha-01-consistency-and-availability.md). The related work spans HA-02 ([#178](https://github.com/jbaker7989/VetManagementService/issues/178)), HA-03 ([#179](https://github.com/jbaker7989/VetManagementService/issues/179)), HA-04 ([#180](https://github.com/jbaker7989/VetManagementService/issues/180)), HA-05 ([#181](https://github.com/jbaker7989/VetManagementService/issues/181)), HA-06 ([#182](https://github.com/jbaker7989/VetManagementService/issues/182)) and HA-07 ([#183](https://github.com/jbaker7989/VetManagementService/issues/183)). Never run two app containers on the same SQLite volume. Production mode requires PostgreSQL since #211 ([`deprecations.md`](../product/02-planning-and-alignment/deprecations.md)).
- **Image size.** About 566 MB against a 650 MB budget, enforced by `npm run test:docker`. The original 200 MB target was dropped as unachievable with the `node:24-slim` base plus the app's production dependencies.
- A single-app deployment is unavailable during the container restart. `up -d --wait` returns when the healthcheck passes.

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
| Smoke test gets 503 / connection refused | App unhealthy: `docker compose ... logs app`; malformed records fail `/health` and `/readyz`. After cutover, repair rows in the SQLite `records` table; `patients.json` and `visits.json` are legacy import inputs only; export current records with `npm run export -- --format json --out <dir>`. Before the one-time import, repair the legacy JSON source and rerun `npm run migrate:legacy-json` (startup never reads it) |
| Container restarts at start | Startup check failed (public bind needs `ALLOW_PUBLIC_BIND`, set by the compose file) or invalid `.env`; read the logs |
| Start stops with `Agent registry: agents/<id>/agent.json is invalid (<reason>[ at <field>]); fix the file and restart` and exit code 1 | An agent definition in `agent-home/agents/` is malformed (#279). The same line stops the app, the MCP server and the eval CLI. The reason is one of `invalid_json`, `schema`, `id_mismatch`, `unknown_tool`, `write_tool_without_propose`, `tool_context`, `instruction_path`, `unknown_callee`, `unexpected_entry` (a file that isn't an agent directory), `unreadable`, `no_definitions` and `duplicate_context`; `at` names the field or list index. The line never quotes the file, so open it, fix that field (or restore the reviewed version from the image) and restart |
| Chat replies fail with auth errors | `OPENROUTER_API_KEY` missing or revoked in `.env` |
| Rollback step says nothing to roll back | First deploy, or `.previous-tag` was deleted; deploy a known-good tag |
