# Plan #18 (software lane)

Prerequisites confirmed: constitution read; cycle2 tree `be1e3b3` with persisted leases/fenced writes; cycle3 plan and
draft proposal read. Ownership: new files under `lib/archive/`, `scripts/archive.js`, `scripts/archive-fixture.js`,
`test/archive/**`, `test/fixtures/archive/**`, `docs/devops/archive-runbook.md`, this spec folder, and
`package.json`/`package-lock.json` (one exact-pinned dependency `@aws-sdk/client-s3@3.1189.0`, one script
`test:archive`). **No edits** to `lib/store.js`, `lib/storage/*`, `lib/auditEvents.js`, `lib/storedRecords.js`,
`lib/auditHistory.js` or `server.js`.

## Portable contracts

### Source port (read-only, existing public store API)
`store.listAuditEvents({afterSequence, limit})`, `store.getAuditHealth()`, `store.getClinicBinding()`. The archiver opens
the clinic store with `createStore` and never writes to it.

### Archive transport port (`lib/archive/port.js`)
Writer capability (runtime, PutObject only): `appendIfAbsent({ archiveClass, key, body, sha256 }) -> { status: "created", versionId }`
or throws `ArchiveError` (`ARCHIVE_EXISTS` on 412 — never read or trusted, `ARCHIVE_UNAVAILABLE` (outcome may be uncertain), `ARCHIVE_DENIED`).
Reconcile (operator, read-only): `reconcileArchive({ operator, store, policy, publicKeyPem, clinicId, checkpointDir, alerts })` ->
`{ status: "reconciled"|"retry"|"unchanged"|"quarantined"|"refused" }`; pure decision `planReconcile({ state, report, sourceHash })`.
Operator capability (verifier/restore): `listInventory(archiveClass) -> { versions:[{key,versionId,isLatest,size}], deleteMarkers:[{key,versionId}] }`,
`readVersion({archiveClass,key,versionId}) -> { body, retention:{mode,retainUntil}|null, legalHold:"ON"|"OFF"|null }`,
`verifyLock(archiveClass) -> { enabled, mode, days, versioning }`.
Hold capability: `setLegalHold({archiveClass,key,versionId,status})`. Disposition capability: `deleteVersion({archiveClass,key,versionId})`.
Each capability is a separate factory taking a separate credential set; a transport object exposes only its role's methods.
S3 implementation: `lib/archive/s3Transport.js` (AWS SDK v3, path-style optional, `maxAttempts: 1` — retries are owned by the archiver so they are finite and observable).

### Object key layout
`<prefix>/clinics/<clinicId>/<class>/batches/<batchIndex:12>-<firstSeq:15>-<lastSeq:15>.json` (deterministic).

### Batch manifest (`vetscribe.audit-archive.batch`, formatVersion 2) — canonical JSON (sorted keys)
`{ format, formatVersion, clinicId, archiveClass, policyVersion, batchIndex, previousBatchHash, firstSequence, lastSequence,
eventCount, events:[{ sequence, eventId, eventHash, chainHash, record }], batchHash, signature:{ alg:"ed25519", keyId, value } }`.
`record` = allowlisted projection (`schemaVersion,eventId,sequence,timestamp,clinicId,clinicProvenance,actor,action,target,scope,outcome,requestId,causationId,runId,initiator,reviewer,metadata,hasProtectedRevision,provenance?`).
`clinicProvenance` is `bound` (record clinicId = manifest clinicId) or `unbound_legacy` (record clinicId = null, committed before binding).
`eventHash = sha256(canonical(record))`; `chainHash_i = sha256(chainHash_{i-1} + ":" + eventHash_i)`, seeded by `previousBatchHash`
(`"genesis"` for batch 0 of a class); `batchHash = sha256(canonical(manifest without batchHash/signature))`;
`signature = Ed25519(batchHash)`. No wall-clock field, so replay is byte-identical.

### Checkpoint journal (`lib/archive/checkpoint.js`)
One JSON file per clinic in a dedicated directory, atomically replaced (tmp + fsync + rename + dir fsync), plus an exclusive
`archiver.lock` (O_EXCL, stale lock reclaimed only if its pid is dead). Fields: `format, clinicId, policyVersion, lastSequence,
eventCount, classes{cls:{nextBatchIndex,lastBatchHash}}, recent[]` (last 200 acknowledged batches with key/versionId/batchHash),
`quarantine[]`, `failures{consecutive,lastCode,lastAt}`, `pending{state:prepared|reconcile_required,key,archiveClass,batchIndex,previousBatchHash,batchHash,sha256,firstSequence,lastSequence,eventCount}|null`,
`receipts[]` (operator reconcile receipts). Exact pending bytes live in `<clinic>.pending-batch.json` (fsynced before the intent commit);
if missing, the intent is rebuilt from its exact source range and accepted only if its sha256 matches.

### Policy (`lib/archive/policy.js`)
`{ policyFormat:1, policyVersion, status: draft|test|approved, environment: test|production, synthetic?, approval?{approvedBy,approvedAt,reference},
target{ provider:"s3", region, endpoint?, forcePathStyle?, prefix }, classes{ <cls>:{ bucket, retention:{ mode: COMPLIANCE|GOVERNANCE, days } } },
classification[{ match: "<action>"|"<prefix>.*", class }], batching{ maxEvents, maxBytes }, delivery{ maxAttempts, baseDelayMs, maxBatchesPerRun, alertAfterMs },
holds{ enabled, requiredApprovals }, disposition{ enabled, requiredApprovals } }`. Every field required; nothing defaulted.
`assertActivatable(policy, { nodeEnv })` throws `POLICY_DRAFT`, `POLICY_NOT_APPROVED`, `POLICY_TEST_IN_PRODUCTION`, `POLICY_INVALID`.
Production additionally requires `GOVERNANCE` never be used and `approval` present.

### Alerts (`lib/archive/alerts.js`)
Sinks: `file` (JSONL append, fsync) and `webhook` (POST JSON, 5 s timeout, no retries beyond one). Payload:
`{ alert, severity, clinicId, at, details:{ codes and counts only } }`. Codes: `archive_backlog`, `archive_append_failed`,
`archive_integrity_conflict`, `archive_unclassified`, `archive_clinic_mismatch`, `archive_policy_refused`, `archive_verify_failed`.

### CLI (`scripts/archive.js`)
`node scripts/archive.js <policy-check|run|health|verify|restore|hold|dispose> --config <file>`; credentials only from env vars
named in the config; exit codes 0 ok, 2 refused (policy/clinic), 3 integrity failure, 4 target unavailable/backlog, 1 usage/other.

## Tests FIRST (see tasks.md for AC map); `npm run test:archive` starts and removes the provider container itself.

## Rollback
Purely additive files; removing `lib/archive`, the script and dependency restores prior behaviour. The checkpoint journal is
outside the authority volume; deleting it makes the next run halt in `reconcile_required`; operator `reconcile` rebuilds it from the verified archive.
