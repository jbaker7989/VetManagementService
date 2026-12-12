# Converge #18 (software lane) — lane software GREEN; issue #18 remains OPEN / INCOMPLETE

## Verdict

- Lane software requirements SW-1..SW-13 (spec.md) are implemented and covered by 16 new tests (6 unit, 7 real-provider
  integration, 3 CLI E2E), all passing against a real local S3-compatible Object Lock provider and the real
  node:sqlite clinic authority.
- **Issue ACs are NOT satisfied for production**:
  - AC1 requires an *actual independent* immutable target. None is approved or provisioned; the Docker fixture shares
    this host and cannot survive host loss.
  - AC3 requires an *approved* retention/hold/disposition policy. Only the draft proposal exists and the software refuses
    it. No retention duration is enabled anywhere.
  - AC2 software behaviour is complete, but alert routing has no named operational owner yet.
- No server hook was added; production activation remains disabled.

## Environment and exact commands

Node v24.20.0, npm 12.1.0, Docker server 29.10.1 (macOS host), `@aws-sdk/client-s3` 3.1189.0 (exact pin),
provider `versity/versitygw:v1.12.0@sha256:6c597c8e9f7aa4ea25ebc1c414349949d1b385a08eac84705e1ec2a876bb8158`
(MinIO images are no longer anonymously pullable from Docker Hub/Quay as of 2026-12-12, so MinIO was not used).

| Command | Result | Log |
|---|---|---|
| `node --test test/archive-unit.test.js` (before code) | RED: 1 file fail, `ERR_MODULE_NOT_FOUND lib/archive/*` | evidence/red.log |
| `npm run test:archive` (before code) | RED: fixture started, 2 files fail `ERR_MODULE_NOT_FOUND`, container removed | evidence/red.log |
| `node --test test/archive-unit.test.js` | 6 tests, 6 pass, 0 fail, 0 skipped | evidence/green-archive.log |
| `npm run test:archive` | 10 tests, 10 pass, 0 fail, 0 skipped; container removed, 0 fixture containers left | evidence/green-archive.log |
| `npm test` (full Node suite, includes archive unit) | 252 tests, 252 pass, 0 fail, 0 skipped | evidence/full-node-suite.log |
| `DOCKER_HOST=unix:///nonexistent.sock npm run test:archive` | exit 1, `BLOCKER: Docker daemon unavailable ... NOT skipped` | evidence/no-skip-blocker.log |
| provider tests without runner | 7 fail with "fixture not running (no skip fallback)", 0 skipped | evidence/no-skip-blocker.log |

`npm run test:archive` is self-contained: it builds `test/archive/fixture/Dockerfile`, starts one container with random
synthetic root credentials on a random loopback port, creates four separate users (writer, verifier, hold, disposer),
runs `node --test --test-concurrency=1 --test-timeout=300000 test/archive/*.archive.test.js`, then `docker rm -f -v`.
The images `versity/versitygw:v1.12.0` and `vetscribe-archive-fixture:test` remain cached locally for reruns.

## AC map (named tests)

| Test | Level | SW | Issue AC |
|---|---|---|---|
| archive-unit: draft, unapproved, test-in-production and default-less policies are refused | unit | 11 | AC3 (software) |
| archive-unit: projection keeps only allowlisted metadata and never copies protected revisions or values | unit | 1, 6 | AC1, AC3 |
| archive-unit: batches are bounded, class-homogeneous and stop at unclassified actions | unit | 2, 11 | AC2, AC3 |
| archive-unit: manifests are deterministic, chained and signed; tampering, reordering, gaps and wrong keys are detected | unit | 2, 3 | AC2 |
| archive-unit: hold and disposition cases require an enabled policy, two distinct approvers and exact versions | unit | 12 | AC3 (software) |
| archive-unit: retry backoff is finite and bounded | unit | 8 | AC2 |
| archive-provider: writer and verifier identities are denied every mutation outside their role and compliance locks deny root deletes | integration (real provider, 13 real 403s) | 9 | AC1 (adapter) |
| archive-provider: append-if-absent replays identical batches and quarantines a conflicting object without overwrite | integration (provider + SQLite + webhook) | 4, 5, 8 | AC1, AC2 |
| archive-provider: a crash after provider ACK and before checkpoint replays without duplicate versions | integration (SIGKILLed child process) | 5 | AC1, AC2 |
| archive-provider: an outage keeps source authority, reports backlog age and delivers an alert, then catches up | integration (`docker pause`, real webhook) | 7, 8 | AC2 |
| archive-provider: a store bound to another clinic or a copied foreign-clinic event is refused generically | integration (SQLite) | 6, 7 | AC1, AC2 |
| archive-provider: version-aware verification flags new versions and delete markers and still reads the original | integration (provider) | 3 | AC2 |
| archive-provider: legal holds and disposition follow approved synthetic cases and provider locks | integration (provider) | 12 | AC3 (software) |
| archive-cli: operator archives, verifies and restores into isolated storage after the source is removed | E2E (CLI) | 1-5, 10 | AC1, AC2 |
| archive-cli: draft and test-in-production policies are refused before any object is written | E2E (CLI) | 11, 13 | AC3 |
| archive-cli: an unreachable target exits with backlog status and writes an operator alert without secrets | E2E (CLI) | 7, 8 | AC2 |

## Changes to tests after RED (before GREEN), recorded honestly

1. Unit: the synthetic approved-production case got an explicit target without an `http://` endpoint, because the
   validator (correctly) refuses plaintext endpoints for production; the assertion intent is unchanged.
2. Helpers: synthetic patient seeding used `id` fields, which the store treats as update-only (`No patient with id`);
   creates now omit `id`.
3. CLI E2E: the "no stack trace" regex `/stack/i` matched `lastAcknowledgedSequence`; replaced with a stack-frame
   pattern plus an endpoint check. No production behaviour was relaxed for any of these.

## Limitations

- Fixture is on the developer host: not host-loss-independent, not AWS S3, no KMS/replication/CloudTrail. AWS-specific
  behaviours (e.g. `s3:if-none-match` policy condition keys, IAM session policies) are untested.
- Writer read-back permission is a deviation from the draft proposal pending approval (clarify.md item 3).
- Unconditional puts by any identity holding `PutObject` can add new versions; Object Lock cannot prevent that.
  Verification detects it (`extra_version`).
- Restore produces an isolated verified store; rebuilding the searchable history projection is not implemented.
- `npm run test:archive` is not wired into CI (needs Docker); Codex should run it independently.
- The production Docker image now contains `@aws-sdk/client-s3` and the CLI; nothing runs it.

## Remaining gates

1. Owner approval record (target/account/region/buckets, identities, retention schedule/classification, hold/disposition
   roles, key lifecycle, alert owner, budget, sandbox) — then rerun these tests against the approved sandbox target.
2. Codex independent focused / full Node / Docker / browser / provider-fixture execution.
3. Independent Claude review/fix gate. Issue #18 Done only after 1-3.
