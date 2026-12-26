# Converge: #190 SEC-03a production mode refuses to start without staff identity

Base `origin/main` 650b194 · branch `r10/190-sec03a-production-mode` · Node v24.20.0 · PostgreSQL `postgres:16`
(throwaway container `vet-pg-r10-190`, generated password, removed afterwards) · Docker 29.10.2 · Chrome (local).

| AC | Result | Tests |
|---|---|---|
| AC1 explicit mode | Met. `operatingMode(env)` in `lib/startupChecks.js` is the only parser. `lib/startupGuard.js` (imported first by `server.js`) refuses a missing or unknown `VET_MODE` before any other module loads; `start()` repeats the check. The message names `VET_MODE` and never the value. `Dockerfile` sets `ENV VET_MODE=production`, `docker-compose.yml` sets `development`, `docker-compose.deploy.yml` pins `production`, and `.env.example` documents it as required. | unit "operatingMode returns the two modes", "a fallback applies only to a missing value"; e2e AC1; Docker "image runs in production by default" (image Env, unknown mode), "local Compose … deploy pins production" |
| AC2 production startup gate | Met. `productionProblems()` checks `VET_CLINIC_ID` (present and valid), `VET_OIDC_ISSUER`, `VET_OIDC_CLIENT_ID`, `VET_OIDC_REDIRECT_URI`, a non-empty valid `VET_STAFF_MEMBERS`, and that `VET_MCP_DIRECT_WRITES` is not enabled. All problems go into one exposed error that names variables only. | unit AC2 ×3; e2e AC2 (one line, secret not printed); Docker (container exits non-zero naming every variable, secret not printed) |
| AC3 no anonymous approval | Met. In production `createApp` runs the same gate and requires staff OIDC. The approve and reject routes refuse a non-staff actor (403, durable denial), and `approvalGate.approve()` refuses any non-staff reviewer (`STAFF_REQUIRED`). | integration "approval gate refuses a reviewer who is not verified staff", "app built in production mode without staff OIDC refuses to build", "production requires a verified staff session" (real OIDC flow) |
| AC4 no unscoped MCP writes | Met. `agent-home/mcp/server.js` falls back to production when `VET_MODE` is missing. Direct writes need development mode plus the existing opt-in; otherwise the tool returns an error and nothing is written. | integration AC4 ×2 (real stdio MCP process); development regression |
| AC5 no local prescriber skipping | Met. `localApprovalAllowed(env)` in `lib/prescriberGate.js` is true only in development without a clinic. In production without a clinic, medication and visit-summary approvals are refused for everyone, a veterinarian included. | unit AC5; integration AC5 + development regression |
| AC6 development is loud | Met. `start()` logs `VetScribe is running in DEVELOPMENT mode: not for real clinic data` once. `GET /api/config` returns `{ mode }` (`no-store`, new `ROUTE_INVENTORY` row). `public/index.html` and `public/app.js` show a persistent `role="status"` banner only when the mode is development. | e2e AC6; integration `/api/config` ×2; browser ×4; Docker (dev container log line) |

## Decisions and deviations
- **Library fallback (clarify 2).** `createApp()` and the approval gate use `operatingMode(env, { fallback: "development" })`, so the ~65 test files that build the app in-process keep working unchanged. Every real process goes through the strict guard, and the image defaults to production, so the fallback is never used in a deployment. Reviewers should confirm they accept this.
- **MCP fallback is production (clarify 3).** Unlike `createApp`, the MCP process is started by MCP clients outside `server.js`, so it fails closed.
- **Client secret (clarify 1).** `VET_OIDC_CLIENT_SECRET` is not required, because public PKCE clients are supported and no setting marks a client as confidential. This is documented in the runbook and the AUD-001 setup.
- **Entry guard.** I added a new file, `lib/startupGuard.js`, because `lib/agentSession.js` validates `VET_STAFF_MEMBERS` at import time. Without the guard, a bad staff map would crash before `start()` and hide the other problems.
- **Banner style.** The banner reuses the existing `.rx-catalog-warning` class, so `public/styles.css` (not on the file list) is unchanged.
- **Test env.** New `test/helpers/serverEnv.js` `devServerEnv()` wraps the environment of every spawned `node server.js`: 13 files, plus the `run()` helpers in `strict-env`, `backup-retention` and `storage-postgres-e2e`. `startTestApp` defaults to development. `test/mcp-approval.test.js` sets `VET_MODE=development` on its two direct-write cases. In the Docker tests, `labeledRunArgs`, the runtime env file and the deploy rehearsal override set development; the deploy config test asserts `production`.
- **Shared-file edits.** `server.js`: guard import, the `start()` check and warning, the createApp mode lines, the OIDC requirement, `/api/config`, and the approval-route check plus `STAFF_REQUIRED` mapping. `lib/approvalGate.js`: two imports, both local-approval branches, and the `approve()` staff check. `lib/httpAudit.js`: one `ROUTE_INVENTORY` row (pre-authorised).

## Test results
RED (`evidence/red.log`, before implementation):
- unit: the module fails to load (`localApprovalAllowed` export missing).
- integration: 7/10 fail. The 3 that pass are the deliberate development regressions.
- e2e: 3/3 fail.
- browser: 4/4 fail.
- Docker: 2/2 fail (image Env has no `VET_MODE`; Compose has no `VET_MODE`).

GREEN (`evidence/green.log`):
| Command | Result |
|---|---|
| `npm test` with `VET_PG_TEST_URL` (PostgreSQL 16), `--test-concurrency=3` | 1354 tests: 1353 pass, 1 fail |
| `node --test test/open-race.test.js` (the one failure), 5 runs | 5/5 runs, 5/5 tests each |
| `npm run test:eval -- --replay` | PASS: capture 100%, safety 100%, 36 cases |
| `npm run test:eval -- --suite rx --replay` | PASS: Rx 24 cases |
| `npm run test:browser` (local Chrome) | 53/53 |
| `npm run test:docker` (with `VET_PG_TEST_URL`) | 27/27 |
| #190 files: unit, integration, e2e / browser / Docker | 20/20 / 4/4 / 2/2 |

The one full-suite failure was `open-race` #36. Under load, its lock-holder child process exited 1 (`release()` returned 1, expected 0). That happens before any #190 logic runs, and the test passes on every isolated run. It was also in the first targeted run of all spawn-site files (108/108). `git diff --check` is clean.

## Codex round 10 findings (F1, F4)
- **F1 (blocker), fixed.** `bulk_intake` in `agent-home/mcp/server.js` refuses an unscoped write (no `VET_CLINIC_ID`)
  unless the MCP process is in development mode, the same rule the upsert tools follow. A missing `VET_MODE` counts as
  production. The other MCP write entry points are `upsert_patient` and `upsert_visit`, which both go through
  `proposed()` and were already guarded. Clinic-scoped intake keeps its existing `safeIntakeRows` path.
  Tests: integration, using the real stdio MCP client, ×3: production; production plus `VET_MCP_DIRECT_WRITES=true`; no
  mode. The patient list is unchanged in each. A development regression test checks that dev intake still works.
- **F4 (nit), fixed.** New `embeddedMode(env, runner = process.env)` in `lib/startupChecks.js`: a missing `VET_MODE`
  is development only when `NODE_TEST_CONTEXT` is set (the Node test runner). Otherwise it is production. `createApp`
  (`server.js`), `localApprovalAllowed` (`lib/prescriberGate.js`) and the `approve()` staff check
  (`lib/approvalGate.js`) all use it. Outside tests, `createApp({ env: {} })` now refuses to build and lists the
  production problems, and the gate refuses anonymous approval.
  Tests: unit `embeddedMode`; integration, where `test/helpers/embedded-launcher.js` runs as a separate process with
  `NODE_TEST_CONTEXT` and `VET_*` removed. In that process the app is refused, the approval gets `STAFF_REQUIRED`, and
  nothing is saved.
- **Approved outside-list edit.** `lib/eval/runner.js` sets `VET_MODE: 'development'` on the forked eval worker's env,
  with a comment (the cases are synthetic and the data directory is temporary). Replay and live clinical cases both fork
  through that single env object. The Rx suite (`lib/eval/rx.js`) runs in-process and uses neither the gate nor the app.
- RED: `evidence/red-validation.log` (4 integration failures, unit module missing `embeddedMode`). GREEN:
  `evidence/green-validation.log`.

## Deploy: `vars.VET_MODE` (product owner: staging is development)
- `.github/workflows/deploy.yml` (cleared for this change only) passes `VET_MODE: ${{ vars.VET_MODE }}`. The target step
  validates it before any SSH: an unset value is skipped; anything other than `development` or `production` fails
  ("VET_MODE must be development or production"); and `development` fails when `inputs.environment` is `production`.
  The settings step sends it base64-encoded as a fourth argument. The `grep -v` filter now includes `VET_MODE`, and the
  step writes a `VET_MODE=` line only when the value is set. An unset value therefore removes any old line, and the
  image default (production) applies.
- `docker-compose.deploy.yml` changed from the pinned `VET_MODE: production` to `VET_MODE: "${VET_MODE:-production}"`
  (coordinator option A), so the VM `.env` written by the deploy takes effect. The Docker test now asserts: unset gives
  production, a `.env` set to development gives development, and a `.env` set to production gives production. An
  unknown value reaches the app, which refuses to start (the image test).
- Test: `test/workflows.test.js` "#190 deploy passes, validates and writes vars.VET_MODE". RED against 9a3b79e is in
  `evidence/red-deploy-mode.log`. Docs: a runbook Environment variable row, the `.env` note, the mode section and
  table, the AUD-001 table, and `.env.example`.

## Codex pass 3 (N3, N4, N5)
- **N3 (important), fixed.** The target step trims and lowercases `inputs.environment` (whitespace removed; `tr`, so
  Bash 3 works). It allows `VET_MODE=development` only for the explicit allowlist `staging` and `dev`. The message is
  "VET_MODE=development is allowed only for the staging or dev environment". `VET_MODE` itself must be exactly
  `development` or `production`; odd case and whitespace are refused, not normalised. Test: the
  `test/workflows.test.js` N3 matrix, 14 environment names (including `Production`, `PRODUCTION`, padded and
  tab-suffixed names, `prod`, `qa` and empty) × 9 mode values (including unset, mixed case, padded and tab-suffixed).
- **N4 (important), fixed.** The settings step removes every assignment form Compose reads for the four managed keys:
  optional `export`, indentation, spaces around `=` or a YAML `:`. Values are covered whether quoted or followed by a
  trailing comment, and comments themselves are kept. It then reads the result back the way Compose does (last
  assignment wins; quotes and trailing comments dropped), and if the effective `VET_MODE` is not the intended value
  (production when unset) it exits without installing the file. Tests: the `test/workflows.test.js` N4 case runs 10
  line forms × unset/production/development. The Docker case `#190 Docker: after the deploy settings step, Compose
  resolves …` runs the real settings step and then real `docker compose config` on the deploy file, for 8 forms × 3
  modes. The read-back check is defence in depth: with the broader filter in place, no test input reaches it.
- **N5 (nit), fixed.** I stripped trailing whitespace from this item's evidence logs (whitespace only; `git diff -w`
  shows no change). `git diff --check origin/main...HEAD` is clean on this branch. The #177 file Codex also named is
  not on this branch.
- RED: `evidence/red-deploy-n3-n4.log`. GREEN: `evidence/green-deploy-n3-n4.log`.

## Codex pass 4 (N6)
- **N6 (important), fixed.** Before filtering, the settings step strips a leading UTF-8 BOM and CR line endings
  (portable `LC_ALL=C sed` with literal bytes). It no longer uses the hand-written read-back. Instead it copies
  `docker-compose.deploy.yml` to the VM, installs the new `.env` (keeping a backup), and reads the app service's
  effective `VET_MODE` from `docker compose -f docker-compose.deploy.yml config --format json app`, using the same
  `.env` and VM environment that `up` uses. If the result is not exactly the intended mode (production when unset), it
  restores the backup and fails. The only output is `VET_MODE: expected X, got Y`, where Y is lowercase letters only,
  or `unreadable`. `.env` and the config output are never printed.
- **Latent bug found and fixed.** `ssh` joins its arguments with spaces, so the empty base64 argument for an unset
  `VET_MODE` vanished on the VM, and `$4` was then unbound under `set -u`. That would have failed every deploy with
  `vars.VET_MODE` unset. Every value now carries a `v` prefix. The tests' fake `ssh` now runs the joined command in a
  fresh environment, like a real login, and a fake `scp` copies into the VM home.
- **Tests.** `test/workflows.test.js` N6 covers 7 forms (BOM, BOM + export, BOM + spacing, CRLF, CRLF + export,
  CRLF + spacing, BOM + CRLF), each with the mode unset, production and development, checked with real
  `docker compose config`. It also covers a VM login environment that exports `VET_MODE`, which no `.env` filter can
  fix: the deploy fails, prints only the two modes, restores `.env` byte for byte and leaves no backup. The Docker
  suite's real-Compose test adds the BOM and CRLF forms. Mutation check: with the read-back skipped (`if false`), the
  N6 test fails (`evidence/mutation-deploy-readback.log`). The settings tests need a Docker daemon (the CI test job is
  `ubuntu-latest`); without one they are skipped with a reason.
- RED: `evidence/red-deploy-n6.log`. GREEN: `evidence/green-deploy-n6.log`.

## Codex pass 5 (N7)
- **N7 (important), fixed by removing the restore path.** The settings step writes the new `.env` to
  `.env.candidate.XXXXXX` (`mktemp`, mode 600) in the same directory. It gets the effective mode from the candidate
  without touching `.env`, using `docker compose --env-file "$candidate" -f docker-compose.deploy.yml config --format
  json app`. Only if that mode is exactly the intended one (production when unset) does it run one atomic
  `mv "$candidate" .env`. The EXIT trap only removes the candidate. The HUP, INT and TERM traps exit with 129, 130 and
  143, which runs the EXIT trap. Nothing touches `.env` except that `mv`, and no backup file exists. After any
  interruption or failure, `.env` is either the old file untouched or the new, verified one.
- **`--env-file` semantics (Compose 5.8.1, checked).** `--env-file` replaces only the interpolation source. The app's
  `VET_MODE` comes from `environment: "${VET_MODE:-production}"`, which overrides `env_file: .env`. With the old
  `.env` installed and the candidate as `--env-file`, `config` shows the candidate's mode. After the `mv`, plain
  `config` (what `up` uses) shows the same mode, and a `VET_MODE` from the VM shell wins in both cases. During the
  check the app's other values still come from the installed `.env`, but only `VET_MODE` is compared.
- **Tests.** The `test/workflows.test.js` N7 case reruns Codex's interruption cases through the fake VM. A fake
  `docker` sends HUP, TERM or INT to the remote shell while verification is pending, a failing `docker` and a
  disagreeing VM login `VET_MODE` cover failed verification, and a fake `mv` fails the install. In each case the step
  fails, `.env` is byte for byte the old file and still 0600, no candidate or other file is left, and nothing from
  `.env` or the config is printed. On success the verified new file is installed. The test also asserts the step
  verifies via `--env-file "$candidate"`, installs with `mv "$candidate" .env`, and has no backup or previous path. The
  BOM, CRLF and N4 tests are unchanged and pass. Mutation check: skipping the verification (`if false`) fails both N6
  and N7 (`evidence/mutation-deploy-readback-n7.log`).
- RED: `evidence/red-deploy-n7.log` (HUP leaves the unchecked new `.env`). GREEN: `evidence/green-deploy-n7.log`.

## Codex pass 6 (N8, N9)
- **N8 (important), fixed.** The remote scripts for settings, pull, switch, the prescription smoke test and rollback
  each unset `COMPOSE_ENV_FILES`, `COMPOSE_DISABLE_ENV_FILE`, `COMPOSE_FILE` and `COMPOSE_PROJECT_NAME`. Every
  `docker compose` call passes `-f docker-compose.deploy.yml` and an explicit `--env-file`: the candidate for the check,
  `.env` for `pull`, `up`, `exec` and the rollback `up`. Checked in Compose 5.8.1: a login `COMPOSE_ENV_FILES` pointing
  at a development file switches a plain `-f` invocation to development, and `COMPOSE_DISABLE_ENV_FILE=1` drops `.env`;
  an explicit `--env-file` resolves correctly in both cases. A VM login `VET_MODE` still fails the check.
- **N9 (important), fixed.** The broad `|| true` is gone. The normalisation pipeline's `PIPESTATUS` must be 0 for `sed`,
  and 0 or 1 ("no lines selected") for `grep`; anything else aborts with "could not read vet-agent/.env; .env was not
  changed". The step then compares the sorted names of every non-managed key in the old `.env` and in the candidate,
  using the same assignment forms as the filter. Names are compared but never printed. Any difference aborts with
  "settings other than the managed keys would be lost", and a failed key read also aborts. The two guards are
  independent: with the status check disabled, the key check alone catches the injected exit 74.
- **Tests.** The `test/workflows.test.js` N8/N9 case uses fakes for a VM login with
  `COMPOSE_ENV_FILES=dev.env` (production unset and explicit) and with `COMPOSE_DISABLE_ENV_FILE=1` (development). It runs
  the settings step and then the real switch-step script, where a recording fake `docker` resolves the exact `up`
  invocation with real `docker compose config`, and the final `up` must resolve the verified mode. An injected `sed`
  exit 74 on `.env` and a `grep` that drops every preserved line both abort, with `.env` byte for byte unchanged, no
  candidate left and no key names or values printed. The happy path keeps `export`, indented and spaced keys. The smoke
  test's expected command now includes `--env-file .env`. Mutations (`evidence/mutation-deploy-n8-n9.log`): undoing
  the switch-step fix fails the test, and so does disabling the status check before the key check was hardened.
- RED: `evidence/red-deploy-n8-n9.log`. The test fails on N8 first; the probe shows N9's exit 0 with the keys dropped.
  GREEN: `evidence/green-deploy-n8-n9.log`.
