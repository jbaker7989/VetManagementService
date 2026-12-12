# #18 Independently recoverable immutable archive — software/portable adapter lane

Issue: https://github.com/jbaker7989/VetManagementService/issues/18
Normative plan: docs/product/02-planning-and-alignment/cycle-3-audit-development-plan.md
Draft (unapproved) target/retention proposal: docs/product/02-planning-and-alignment/aud-018-archive-retention-proposal.md

## Status

**#18 stays OPEN and INCOMPLETE for production acceptance.** No archive target, account, credentials, retention schedule,
hold or disposition policy has been approved. This lane delivers only the independently implementable software:
the portable archive port, an S3-compatible adapter, policy validation that refuses drafts, verification, isolated
restore, hold/disposition guards, operator CLI, alerting and tests against a real local S3-compatible Object Lock
provider configured with an explicitly synthetic TEST policy. A local provider container is not host-loss-independent
and is never evidence of production immutability.

## Issue acceptance criteria (unchanged, not weakened)

- **18-A / AC1:** runtime has only permitted append capability on an independently recoverable immutable target;
  committed events survive container/host replacement.
- **18-B / AC2:** sequence, eventId and integrity verification detect gaps/duplication/alteration; missed delivery or
  backlog produces an observable alert with operational ownership.
- **18-C / AC3:** an approved policy defines retention per event class, holds and authorized redaction/disposition;
  ordinary rotation cannot delete history. No defaults are invented.

## Lane software requirements (SW) derived from the dispatch

| ID | Requirement | Issue AC |
|---|---|---|
| SW-1 | Only committed events, projected through an explicit allowlist (versioned envelope + re-validated metadata, plus the closed re-validated #21 `provenance` block for imported history), are archived. Protected revisions, `protectedRevisionRef`, clinical values, contacts, prompts and note bodies are never copied. | AC1, AC3 |
| SW-2 | Batches are bounded (events/bytes) and class-homogeneous; each batch manifest is canonical, per-event hashed and chained (per-class previous-batch hash and per-event chain hash), and authenticated with an Ed25519 signature whose private key the verifier never needs. | AC2 |
| SW-3 | Verification checks schema, signature, batch hash, per-event hash, chain, eventId uniqueness, global sequence contiguity, counts and clinic; it detects gaps, duplicates, alteration, extra object versions and delete markers (version-aware). | AC2 |
| SW-4 | Append-if-absent (`If-None-Match: *`) with deterministic keys and a PutObject-only writer. An existing key (412) is never trusted or read by the runtime: delivery stops in `reconcile_required` and alerts. A separate operator `reconcile` (read-only identity) compares the exact original version/sha256/batch hash/signature and every archived event with the source, then advances the checkpoint, allows a resend of the same intent, or quarantines; nothing is overwritten. | AC1, AC2 |
| SW-5 | Before any send the exact batch intent (key, class, index, previous hash, batch hash, sha256, sequence range) is committed to the checkpoint and the exact bytes to a sidecar. The checkpoint advances only after the target durably acknowledges (version id). A restart resends the persisted intent verbatim regardless of new source events; an uncertain ACK resolves through operator reconcile. A lost checkpoint is rebuilt by reconcile from the verified archive. One archiver per journal (exclusive lock). | AC1, AC2 |
| SW-6 | Events whose non-null `clinicId` differs from the configured/bound clinic (or whose actor/initiator/reviewer names another clinic), or a store bound to another clinic, are refused with a generic error and an alert; nothing is archived past them. Events committed before the volume was bound (`clinicId: null`, e.g. the #25 guard's first `storage.migrate`) are archived with `clinicId: null` and `clinicProvenance: "unbound_legacy"`; no clinic is inferred. The manifest names the bound volume clinic. | AC1, AC2 |
| SW-7 | Errors surfaced to CLI/logs/alerts are generic codes; no credentials, payloads or provider messages. | AC2 |
| SW-8 | Finite retries with backoff, bounded batches per run, backlog health (acknowledged sequence/count, pending events, oldest pending age) and alerts delivered to a real observable sink (JSONL file and/or HTTP webhook). Outage preserves source authority. | AC2 |
| SW-9 | Writer identity can only `PutObject`; it is denied read (latest and exact version), list, delete, version delete, retention, legal hold, lock configuration and bucket policy changes — proven with real provider credentials. Verifier/restore/reconcile identity is read-only. | AC1 |
| SW-10 | Isolated restore runs from the target with the separate operator identity after the source data directory is removed, verifies before writing, refuses to write into an existing/non-empty destination or a clinic data directory, and reports counts, eventIds and integrity. | AC1, AC2 |
| SW-11 | Policy schema: `draft` status is rejected for every activation; `test` policies must be `synthetic: true`, environment `test`, and are refused when `NODE_ENV=production`; `production` requires `approved` status with approver/date/version and an explicit retention per class. No retention, hold or disposition value has a default. Unclassified actions block (backlog + alert), never get a shortest-retention class. | AC3 |
| SW-12 | Hold and disposition tools require an explicitly enabled policy section and an approved case/manifest with two distinct approvers; disposition only targets exact versions whose retention expired and that have no hold; the provider itself enforces locks. Tests use only synthetic policies and short synthetic test retention. | AC3 |
| SW-13 | No server hook: production activation stays disabled while the policy is draft. Portable contracts and an operator runbook are documented. | AC1–AC3 |

## Out of scope / explicitly not claimed

- An approved independent target (account/region/buckets), production identities, KMS, replication, CloudTrail.
- Host-loss independence: the Docker fixture lives on the developer host.
- Rebuilding the searchable history projection from a restore (restore writes an isolated verified store only).
- Any AWS resource, cost, long-lived compliance lock, or real retention duration.
