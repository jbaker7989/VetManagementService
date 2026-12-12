# Clarify #18

Resolved for this lane (from the dispatch, cycle3 plan and draft proposal; no new approvals invented):

1. **Approvals.** None exist. The proposal's 7y/7y/1y/90d values appear only in the proposal and in a test fixture
   (`test/fixtures/archive/draft-policy.json`) whose `status` is `draft` and which the validator must refuse. They are
   never code defaults.
2. **Provider.** MinIO images are no longer published on Docker Hub/Quay anonymously (checked 2026-12-12: `docker pull
   minio/minio` -> repository does not exist). The fixture uses Versity S3 Gateway `versity/versitygw:v1.12.0` pinned
   to `sha256:6c597c8e9f7aa4ea25ebc1c414349949d1b385a08eac84705e1ec2a876bb8158` (posix backend, versioning dir,
   internal IAM). A probe confirmed real Object Lock COMPLIANCE default retention, `If-None-Match` 412, versions/delete
   markers, and 403 denials for writer/verifier users via bucket policy, including root denied deleting a locked version.
3. **Writer read-back — SUPERSEDED (follow-up, coordinator task_ccf88c98dd1d).** The writer is now PutObject-only, as the
   append-only AC and the draft require; no approval for a weaker contract is requested. A 412 halts delivery in
   `reconcile_required`; the operator `reconcile` command (read-only identity) decides. Original text kept for history:
   Idempotent compare after a 412 needs the existing bytes. The writer is granted `s3:GetObject`
   only (no list, no version read, no delete/retention/hold/policy). This deviates from the draft proposal table
   ("excluded: read/export") and is recorded as an approval question; the alternative is to escalate every 412 to the
   verifier. The writer already holds the source events, so read-back discloses nothing new.
4. **Protected revision reference.** Not archived; replaced by boolean `hasProtectedRevision`.
4a. **Unbound legacy (follow-up).** The #25 binding guard opens the store before `bindClinic`, so the first
   `storage.migrate` legitimately has `clinicId: null`. It is archived as `clinicId: null`, `clinicProvenance:
   "unbound_legacy"` (same vocabulary as the #19 history projection); any other non-null clinic is still refused.
4b. **#21 provenance (follow-up).** Imported events keep `provenance` (re-validated with `validateImportProvenance`);
   original event time stays `timestamp`, import time stays `provenance.importedAt`. Manifest formatVersion is 2.
4c. **Pending intent (follow-up).** Exact intent + bytes are persisted before send and resent verbatim after a crash;
   rebuilding from current source after an ACK could change composition/key and duplicate events across objects.
5. **Classification.** Policy maps exact actions or `prefix.` patterns to classes. Unclassified actions halt delivery at
   that sequence (backlog + `archive_unclassified` alert).
6. **Chains.** Per-class batch chain (batches live in per-class buckets so a class can later be disposed separately) plus
   global sequence contiguity over the union of classes.
7. **Authenticity.** Ed25519 signature over the batch hash. Limitation: a party holding the writer signing key and the
   source can forge *new* batches, but cannot replace locked versions; hash-only evidence is not claimed against an actor
   who can rewrite both source and manifest.
8. **Restore output.** Isolated `node:sqlite` file + JSON report, never the clinic authority directory.
9. **Test retention.** Synthetic TEST policy uses 1 day COMPLIANCE inside a disposable container; disposition tests use
   a separate synthetic bucket without default retention and per-object retain-until a few seconds ahead.
10. **Server hook.** None (policy unapproved).
