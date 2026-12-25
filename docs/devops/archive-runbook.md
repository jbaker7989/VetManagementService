# Audit archive operator runbook (#18) — software ready, production activation BLOCKED

Status: the archive software, adapter and tests exist; **production use is not approved.** The target, accounts,
identities, retention schedule, hold and disposition policy in
[aud-018-archive-retention-proposal.md](../product/02-planning-and-alignment/aud-018-archive-retention-proposal.md) are a
DRAFT. The CLI refuses a `draft` policy everywhere and refuses synthetic `test` policies when `NODE_ENV=production`.
The server does not start or call the archiver. Do not create cloud resources, long-lived compliance locks or costs
until the approval record in the proposal is complete. Issue #18 stays open.

## What exists

| Piece | Location |
|---|---|
| Policy schema (no defaults, draft refusal) | `lib/archive/policy.js` |
| Allowlisted event projection | `lib/archive/canonical.js` |
| Batches, manifests, chain, coverage | `lib/archive/batch.js`, signatures `lib/archive/signing.js` |
| Delivery, retries, backlog health | `lib/archive/delivery.js`, checkpoint journal `lib/archive/checkpoint.js` |
| Transport contract / S3 adapter | `lib/archive/port.js`, `lib/archive/s3Transport.js` |
| Verification / isolated restore | `lib/archive/verify.js`, `lib/archive/restore.js` |
| Holds and disposition | `lib/archive/holds.js` |
| Alerts (JSONL file, webhook) | `lib/archive/alerts.js` |
| Operator CLI | `scripts/archive.js` (`npm run archive -- <command> --config <file>`) |
| Real provider test runner | `scripts/test-archive.js` (`npm run test:archive`), fixture `test/archive/fixture/Dockerfile` |

## Configuration

`archive.config.json` (paths relative to the file). It contains **names of environment variables**, never secrets:

```json
{
  "configFormat": 1,
  "clinicId": "<bound clinic id>",
  "dataDir": "<clinic authority volume, read-only use>",
  "checkpointDir": "<archiver-owned directory, NOT inside dataDir>",
  "policyFile": "<approved policy JSON>",
  "signing": { "keyId": "<id>", "privateKeyFile": "<runtime only>", "publicKeyFile": "<verifiers>" },
  "identities": {
    "writer":   { "accessKeyIdEnv": "ARCHIVE_WRITER_KEY_ID",   "secretAccessKeyEnv": "ARCHIVE_WRITER_SECRET",   "sessionTokenEnv": "ARCHIVE_WRITER_TOKEN" },
    "operator": { "accessKeyIdEnv": "ARCHIVE_OPERATOR_KEY_ID", "secretAccessKeyEnv": "ARCHIVE_OPERATOR_SECRET" },
    "hold":     { "accessKeyIdEnv": "...", "secretAccessKeyEnv": "..." },
    "disposer": { "accessKeyIdEnv": "...", "secretAccessKeyEnv": "..." }
  },
  "requestTimeoutMs": 10000,
  "alerts": { "file": "<operator alert JSONL>", "webhookUrl": "https://<approved receiver>" }
}
```

Only the runtime host gets the writer identity and the private signing key. Verifier/restore, hold and disposition
identities belong to different people/hosts. Prefer short-lived credentials (session token) in production.

On PostgreSQL (`VET_STORAGE=postgres`) the archiver also needs the app's `DATABASE_URL` (audit lane, checkpoint, lock and
alert outbox) and `VET_ARCHIVE_READER_DATABASE_URL`, the read-only `vetscribe_archive_reader` role that reads the
five-year retained tables (#142). Setup, verification and refusal codes:
[production-runbook.md](production-runbook.md#archive-reader-role-on-postgresql-142).

## Required identity permissions (portable contract)

| Identity | Allowed | Must be denied (tested against the real fixture) |
|---|---|---|
| writer | `PutObject` with `If-None-Match: *` only | any read (latest or exact version), list, delete, version delete, retention, legal hold, lock config, bucket policy |
| operator (verify/restore/reconcile) | `GetObject`, `GetObjectVersion`, `GetObjectRetention`, `GetObjectLegalHold`, `ListBucket`, `ListBucketVersions`, `GetBucketObjectLockConfiguration`, `GetBucketVersioning` | any put/delete |
| hold | `PutObjectLegalHold`, `GetObjectLegalHold` | writes, deletes, retention changes |
| disposer | `DeleteObjectVersion` (provider lock still decides; never `BypassGovernanceRetention`) | writes, holds, retention changes |

The writer never reads the archive. When its conditional create finds an existing key (HTTP 412), or a send timed out or
crashed after the provider may have accepted it, the runtime does not guess: it stops in `reconcile_required` and alerts.
Only the operator `reconcile` command decides, with the read-only identity.

Buckets: one per retention class, Object Lock enabled, versioning enabled, default retention in **COMPLIANCE** mode
equal to the approved duration (production policies refuse GOVERNANCE). Unconditional puts still create *new*
versions and anyone with delete rights can add delete markers: `verify` reports both (`extra_version`,
`delete_marker`) and always validates the original version.

## Commands and exit codes

| Command | Identity | Result |
|---|---|---|
| `policy-check` | none | prints status/environment/version/classes; exit 2 if not activatable here |
| `run` | writer + signing key | one bounded cycle; JSON summary; alerts on failure |
| `health` | none (reads source + checkpoint) | `ok`, `lagging`, `reconcile_required`, `quarantined`, `source_unavailable` |
| `reconcile` | operator only + source read | verifies the archive, the pending intent and archived events against the source; advances the checkpoint, allows a resend, or quarantines |
| `verify` | operator | version-aware integrity report; alert `archive_verify_failed` on problems |
| `restore --to <empty dir>` | operator only | verifies first; writes `restored-audit.sqlite` + `restore-report.json` |
| `hold apply|release --case <file>` | hold | exact versions; approved case with distinct approvers; every key must be a batch key of the configured clinic, prefix and declared class |
| `dispose --manifest <file>` | operator + disposer | deletes only expired, unheld versions of the configured clinic's own batch keys; prints a certificate |

Exit codes: 0 ok · 1 usage/unexpected · 2 refused (policy, clinic, destination, disposition refusals) · 3 integrity
(quarantine, verification failure) · 4 target unavailable or backlog. stderr carries only `archive: <CODE>`.

## Scheduling and monitoring (after approval)

Run `run` on a schedule shorter than the approved alert threshold (proposal: every minute, alert after 5 minutes),
at most one archiver per clinic at a time. Since #140, archive state lives in the clinic database, not in files:
- **Checkpoint and pending body:** stored in the `archive_checkpoints` table.
- **Single-archiver lock:** taken with the storage authority's `acquireLock`. A concurrent archiver is refused.
  - **SQLite:** a fenced lease row with a heartbeat. A crashed archiver's lease expires and can then be taken over.
  - **PostgreSQL:** a session advisory lock, released when the process ends or calls `release()`.
- **Upgrading from file-based state:** old checkpoint files are not imported. The first run on the database reports `reconcile_required`, and `reconcile` rebuilds the checkpoint from the archive.

Run `health` from monitoring and page on exit codes 3/4. Run `verify` daily and a
restore drill monthly into a fresh directory on an isolated host.

Alerts go to the `alerts` outbox table in the clinic database. Webhook delivery is optional. Each alert carries (`alert`, `severity`, `clinicId`, `at`, `details` codes/counts only):
`archive_backlog`, `archive_append_failed`, `archive_unclassified`, `archive_integrity_conflict`,
`archive_clinic_mismatch`, `archive_policy_refused`, `archive_verify_failed`, `archive_source_gap`.
**Owners are not yet assigned** (proposal: named archive operator monitors backlog/capture; restore operator restores;
clinic compliance owner approves policy, holds and disposition). Unknown owners remain a release blocker.

## Incident procedures

- **Backlog / outage (`lagging`, exit 4):** the clinic keeps working; nothing is lost from the source. Restore target
  connectivity and re-run `run`; it resumes from the checkpoint.
- **Quarantine (`archive_integrity_conflict`, exit 3):** a different object already exists at the next deterministic key.
  Do not delete or overwrite. Run `verify` with the operator identity, preserve the inventory, and open a security
  incident; delivery stays halted at that sequence until resolved by an approved procedure.
- **Unclassified action:** add an approved classification rule (policy version bump); never map it to the shortest class.
- **Clinic mismatch:** the configured clinic, the bound volume or an event row disagree. Stop and investigate; never edit
  the config to "make it pass".
- **Reconcile required (`archive_reconcile_required`, exit 3):** the PutObject-only runtime found an existing key or an
  uncertain outcome (timeout during a send, crash after the provider acknowledged). Run `reconcile` with the operator
  identity (writer credentials are not needed and should not be present). It verifies every original version (signature,
  batch hash, chain, coverage), compares the exact object at the pending key with the persisted intent (sha256 + batch
  hash) and every newly archived event with the source. Outcomes: `reconciled` (checkpoint advanced, receipt recorded),
  `retry` (key absent; the next `run` resends the SAME bytes), `unchanged`, or `quarantined` (exit 3, see below).
- **Crash or kill during `run`:** the next `run` resends the persisted intent verbatim (same key, same events), even if
  new events were committed meanwhile; it never re-plans that range.
- **Lost checkpoint:** the next `run` halts in `reconcile_required` at the first existing key; `reconcile` rebuilds the
  checkpoint from the verified archive head after matching every archived event to the source.
- **Host loss:** on a new host with the operator identity and public key, `restore --to <new empty dir>`; check
  `restore-report.json` counts/IDs/sequence range against the last known `health`. The searchable history projection is
  not rebuilt by this tool.

## Trust model and limitations

- Event hashes, per-class chains and the global sequence check detect gaps, duplicates, reordering and alteration.
  Authenticity rests on the Ed25519 signing key: whoever holds it (the runtime) could sign *new* batches, but cannot
  replace provider-locked versions. Store the public key with verifiers, separately from the runtime.
- Only allowlisted metadata is archived (`hasProtectedRevision` replaces the protected revision reference). Clinical
  values, contacts, prompts, notes and revisions never leave the clinic authority. #21 imported events keep their closed
  `provenance` block (source hashes/rows/import time); original event time stays the event `timestamp`.
- Events committed before the volume was bound (the binding guard creates the authority, and its first `storage.migrate`,
  before `bindClinic`) are archived and restored with `clinicId: null` and `clinicProvenance: "unbound_legacy"`; the
  manifest names the bound clinic of the source volume. No clinic is inferred for them; any other clinic is refused.
- The local Versity Object Lock fixture proves adapter behaviour, real lock enforcement and identity separation **on this
  developer host only**. It is not independent of host loss and does not prove production immutability, KMS, replication,
  CloudTrail or the approved account's permissions — those require the approved target and the same tests rerun there.
- No retention durations are enabled; the proposal's 7 y / 7 y / 1 y / 90 d values exist only as draft text and in a
  test fixture that must be refused.
