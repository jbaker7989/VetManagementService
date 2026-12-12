# Converge #18 (software lane) — lane software GREEN; issue #18 remains OPEN / INCOMPLETE

## Verdict

- Lane software requirements SW-1..SW-13 (spec.md) are implemented and covered by 20 tests (8 unit, 8 real-provider
  integration, 4 CLI E2E), all passing against a real local S3-compatible Object Lock provider and the real
  node:sqlite clinic authority, on the integrated tree (base dedb80b: #24 + #18 + #21).
- Follow-up (coordinator task_ccf88c98dd1d) fixed three defects, tests first: (1) the runtime writer had `s3:GetObject`
  read-back, which weakened the append-only contract. It is now PutObject-only, and an existing key or uncertain outcome
  goes through operator `reconcile`. (2) After a crash, an unacknowledged batch was rebuilt from current source and could
  change composition/key, duplicating events across objects. The exact intent and bytes are now persisted before send and
  resent verbatim. (3) The real #25 startup order commits a null-clinic `storage.migrate` that halted every real clinic
  archive. Such events are now archived as `unbound_legacy` with `clinicId: null`, and #21 provenance is kept.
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
| FOLLOW-UP RED (base dedb80b + new tests): `node --test test/archive-unit.test.js` | 8 tests: 6 pass, 2 fail (`ARCHIVE_CLINIC_MISMATCH` on null-clinic migrate; `reconcile.js` missing) | evidence/red-followup.log |
| FOLLOW-UP RED: `npm run test:archive` | 12 tests: 7 pass, 5 fail (null-clinic halt; writer 412 -> `failed` not `reconcile_required`; no persisted intent; no before-send window; outage resend after uncertain landing -> `failed`) | evidence/red-followup.log |
| FOLLOW-UP RED issue 2 against pre-fix lib (detached dedb80b worktree + new test) | fail: restart after SIGKILL-after-ACK + 3 new events returned `ok` (rebuilt batch 1..4 over acknowledged events) instead of `reconcile_required` | evidence/red-issue2-prefix-reproduction.log |
| FOLLOW-UP GREEN `node --test test/archive-unit.test.js` | 8 tests, 8 pass, 0 fail, 0 skipped | evidence/green-followup.log |
| FOLLOW-UP GREEN `npm run test:archive` | 12 tests, 12 pass, 0 fail, 0 skipped; 0 fixture containers left; outage took the uncertain-outcome -> reconcile path | evidence/green-followup.log |
| FOLLOW-UP `npm test` (integrated full Node suite) | 278 tests, 278 pass, 0 fail, 0 skipped | evidence/full-node-suite-followup.log |
| `DOCKER_HOST=unix:///nonexistent.sock npm run test:archive` | exit 1, `BLOCKER: Docker daemon unavailable ... NOT skipped` | evidence/no-skip-blocker.log |
| provider tests without runner | 8 fail with "fixture not running (no skip fallback)", 0 skipped | evidence/no-skip-blocker.log |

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
| archive-unit: pre-binding events keep an explicit unbound-legacy null clinic, #21 provenance is kept, other clinics stay refused | unit | 1, 6 | AC1, AC2 |
| archive-unit: a pending batch intent is persisted before send and operator reconciliation fails safe | unit | 4, 5 | AC1, AC2 |
| archive-provider: writer and verifier identities are denied every mutation outside their role and compliance locks deny root deletes | integration (real provider, 13 real 403s) | 9 | AC1 (adapter) |
| archive-provider: an existing key halts the PutObject-only writer for operator reconciliation, which acknowledges identical evidence and quarantines a conflicting object | integration (provider + SQLite + webhook) | 4, 5, 8, 9 | AC1, AC2 |
| archive-provider: a crash after provider ACK and before checkpoint needs operator reconciliation and creates no duplicate versions | integration (SIGKILLed child process) | 5 | AC1, AC2 |
| archive-provider: a persisted batch intent is replayed verbatim after SIGKILL even when new same-class source events arrive | integration (2x SIGKILL + new source events) | 5 | AC1, AC2 |
| archive-provider: an outage keeps source authority, reports backlog age and delivers an alert, then catches up | integration (`docker pause`, real webhook) | 7, 8 | AC2 |
| archive-provider: a store bound to another clinic or a copied foreign-clinic event is refused generically | integration (SQLite) | 6, 7 | AC1, AC2 |
| archive-provider: version-aware verification flags new versions and delete markers and still reads the original | integration (provider) | 3 | AC2 |
| archive-provider: legal holds and disposition follow approved synthetic cases and provider locks | integration (provider) | 12 | AC3 (software) |
| archive-cli: operator archives, verifies and restores into isolated storage after the source is removed | E2E (CLI) | 1-5, 10 | AC1, AC2 |
| archive-cli: draft and test-in-production policies are refused before any object is written | E2E (CLI) | 11, 13 | AC3 |
| archive-cli: an unreachable target exits with backlog status and writes an operator alert without secrets | E2E (CLI) | 7, 8 | AC2 |
| archive-cli: a clinic migrated before binding with #21 imported history archives, reconciles, verifies and restores with explicit unbound-legacy provenance | E2E (store guard order, #21 import CLI, archive CLI incl. `reconcile` without writer credentials) | 1, 4, 6, 10 | AC1, AC2 |

## Changes to tests after RED (before GREEN), recorded honestly

1. Unit: the synthetic approved-production case got an explicit target without an `http://` endpoint, because the
   validator (correctly) refuses plaintext endpoints for production; the assertion intent is unchanged.
2. Helpers: synthetic patient seeding used `id` fields, which the store treats as update-only (`No patient with id`);
   creates now omit `id`.
3. CLI E2E: the "no stack trace" regex `/stack/i` matched `lastAcknowledgedSequence`; replaced with a stack-frame
   pattern plus an endpoint check. No production behaviour was relaxed for any of these.
4. Follow-up: the outage test now accepts the uncertain-outcome path (`reconcile_required` -> operator reconcile -> ok).
   The first follow-up RED run showed a send that timed out during `docker pause` landing after unpause. That is
   a genuine uncertain ACK, so the test was corrected to the safe contract and now also asserts one version per key.
   The test reports which path ran (GREEN: reconcile path). The issue-2 regression was reordered (after-ACK phase
   first) so the defect could be reproduced against the pre-fix library.

## Limitations

- Fixture is on the developer host: not host-loss-independent, not AWS S3, no KMS/replication/CloudTrail. AWS-specific
  behaviours (e.g. `s3:if-none-match` policy condition keys, IAM session policies) are untested.
- Writer is PutObject-only. An existing key, a timeout during send or a crash after ACK therefore needs an operator
  `reconcile` run with the separate identity before the runtime continues. This is deliberate fail-safe behaviour.
- The reconcile receipt is recorded in the runtime-host checkpoint and is not separately signed. The archive itself stays
  the authority, and `verify` re-checks it independently.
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

## Cycle 3 independent Claude review (reopen mapping)

Review: docs/product/02-planning-and-alignment/cycle-3-claude-review.md (base db6a1f8). Three software contracts were
reopened, reproduced RED with new tests, fixed and re-verified GREEN. #18 itself stays OPEN (approval/target blockers).

| Reopened | Requirement | RED test (now GREEN) | Fix |
|---|---|---|---|
| R18-1 | SW-5 one archiver per journal | `C3R #18 integration (real processes): a stale lock left by a dead archiver ...` (pre-fix: 2+ holders, 18/30 probe trials) | `lib/archive/checkpoint.js` reclaim serialized by `.lock.reclaim` and holder re-read |
| R18-2 | SW-12 holds/disposition on exact approved versions | `C3R #18 unit: hold cases and disposition manifests ...` and real provider `C3R archive-cli: a hold case cannot place or release a legal hold on another clinic's ...` (pre-fix: north operator set legal hold ON on south's version) | `lib/archive/holds.js` binds every object to the configured clinic, policy prefix and declared class via `KEY_PATTERN`; CLI passes `config.clinicId` |
| R18-3 | SW-3/SW-10 finite IO, bounds before allocation | `C3R #18 integration (real HTTP + AWS SDK): an oversized archive object ...` and real provider `C3R archive-provider: an oversized object planted ...` (pre-fix: whole 128 MiB body buffered, `object_unreadable`) | `lib/archive/s3Transport.js` refuses declared length over cap and streams with a running cap; `lib/archive/verify.js` checks inventory size first (`object_too_large`); cap in `lib/archive/port.js` |
| R18-4 | SW-10 never restore into clinic state | `C3R #18 integration (real filesystem): a restore destination that resolves into the clinic data directory through a symlink ...` (pre-fix: accepted and went on to read the archive) | `lib/archive/restore.js` compares physical (realpath) locations as well as lexical ones |

Existing expectation changes (justified by R18-2): `test/archive-unit.test.js` hold/disposition cases now name a
clinic batch key and pass `{ clinicId: "north" }`; `test/archive/archive-provider.archive.test.js` passes
`clinicId: "north"` and its synthetic expiring object uses a clinic batch key. No assertion was weakened.
GREEN: focused 41/41, `npm test` 287/287, `npm run test:archive` 14/14, zero skips.
