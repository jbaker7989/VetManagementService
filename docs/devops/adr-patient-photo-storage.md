# ADR IMG-01 · Patient photo storage and protection

**Status** — Proposed for review under [#221](https://github.com/jbaker7989/VetManagementService/issues/221). Engineering can use these values in synthetic tests. The deployment gate applies to real clinic photos.

## AC1 · Storage decision

Store normalized photo bytes and thumbnails in **PostgreSQL `bytea` in production** and **SQLite BLOB in development and tests**. PostgreSQL is already mandatory in production. The HA design uses stateless app replicas and one PostgreSQL primary. The app's local filesystem is ruled out for photos, including as a recovery fallback. App-local bytes can disappear with a replica, and a shared filesystem would still sit outside the database transaction and backup point. The [production runbook](production-runbook.md#postgresql-storage-required-in-production-136-211), [HA decision](adr-ha-01-consistency-and-availability.md) and [storage guard #144](https://github.com/jbaker7989/VetManagementService/issues/144) establish these constraints.

| Concern | PostgreSQL `bytea` and SQLite BLOB | S3-compatible objects and database references |
| --- | --- | --- |
| Transaction and retries | The immutable bytes, scoped attachment and attributable audit event commit together. A failed database write leaves neither an attachment nor a visible blob. Removal and its event commit together, with retained bytes still available. Serializable retries and concurrent deduplication stay within one authority. | There is no shared S3/database commit. An upload-first flow needs immutable conditional writes, exact object versions, retries, orphan reconciliation and deletion safeguards. A database-first flow needs a pending state/outbox and must hide incomplete attachments. The design needs to recover from a crash or timeout between services. |
| Clinic isolation | Scope every lookup, attachment, hash, and delete decision to the authenticated clinic. Deduplicate only within that clinic. The database can enforce clinic-scoped relationships between blobs and attachments. | Both the database reference and private object access must enforce clinic scope. Keys or presigned links alone cannot establish authorization. A separate object identity and permissions boundary increase the checks needed for every read, retry and restore. |
| Replicas and outages | Every app replica can use the same database. PostgreSQL loss follows the existing clinical storage outage contract. SQLite stays single-node for local workflows. | All replicas can use one bucket. The app still needs PostgreSQL and introduces a second live failure domain for image reads/writes, with independent authentication, latency and retry budgets. |
| Backup, archive and restore | Database backup/PITR can bring bytes, references and audit events to the same recovery point. Database and WAL volume grow, including on standbys. Clinical archiving still needs an approved visit policy and a verifiable export of the referenced content. | A database backup is smaller, but it must be paired with retained object versions and manifests for every eligible recovery point. Object lock/lifecycle, cross-region replication, permissions, and reconciliation all need separate monitoring and restore drills. A database PITR cannot restore a missing object version. |
| Operating cost | Use the existing backup, encryption, access controls and monitoring for clinical records. Budget for database disk, storage replicas, I/O and WAL shipping, plus image reads through the app. | Object capacity may cost less per GiB and can serve large binary workloads independently. Budget for versioned replicas, PUT/GET/list, retrieval/egress, key management, and ownership of reconciliation and coordinated recovery. The existing S3 adapter is for off-server audit/retained-table exports. |

For [#222](https://github.com/jbaker7989/VetManagementService/issues/222), hash the exact sanitized bytes for each stored variant with SHA-256. Use clinic plus digest as the blob identity. A photo attachment binds the patient, optional visit, main and thumbnail hashes and attribution to the clinic. Verify identity and stored metadata when reusing a hash. Replacing a photo creates a new attachment or revision and preserves the prior record for retention. Keep bytes and retrievable references out of ordinary logs and audit exports. The existing transactional audit and backup path makes this simpler at the estimated launch scale. Measure database/WAL growth and recovery time with representative synthetic volume. If growth or read load threatens the HA recovery or latency targets, revisit S3 with coordinated failure and restore evidence in a new ADR.

## AC2–AC3 · Image handling

Accept one still JPEG, PNG, WebP or HEIC image per request. Use a dedicated binary body so the upload limit applies to both the request body and the encoded source image. In [#223](https://github.com/jbaker7989/VetManagementService/issues/223), align the upload route's ingress and streaming limit to the contract. The current proxy configurations and JSON parser use a 1 MiB limit. Keep that limit for other routes.

Sniff and decode the server-received bytes, with both a decoded pixel count and per-axis ceiling before full raster allocation. Check width and height even for very thin panoramas. Reject animation, image sequences, malformed images and unsupported decodes. For iPhone HEIC decode the primary still locally on the server, discard auxiliary images and convert to WebP. Apply the image's orientation before stripping it, and convert color to sRGB before dropping embedded profiles. Preserve transparency where present. Fit the main image and thumbnail inside their square bounds with the aspect ratio preserved and without upscaling. The thumbnail comes from the sanitized rendition. Every output is a fresh single-frame WebP using the contract's encoder quality and byte ceilings. Refuse the whole upload if either encoded output exceeds its ceiling. At the decode ceiling, one 8-bit RGBA raster alone can use about 191 MiB. #223 must bound concurrent decodes against the app's memory budget, including decoder working buffers. The approved workflow must account for the fact that resampling and lossy encoding discard detail.

The browser may preview or optimize the image. The server independently validates, decodes and re-encodes every upload, dropping EXIF, XMP, IPTC, GPS, serials, timestamps, embedded profiles and other source metadata. Keep only the sanitized image data plus server-generated record metadata such as actor, size, dimensions, MIME type and upload time. Originals and embedded thumbnails are discarded. Keep the decode local, resource-bounded and outside the database write transaction. A refusal stores neither rendition. Staff reads use authenticated, clinic-scoped routes with the stored media type, `nosniff` and private cache controls.

## AC4 · Clinical retention and recovery

Photos and thumbnails are part of the medical record. They inherit the applicable visit retention clock, holds, archival and disposition rules. Patient-only photos follow the clinic's visit-record schedule for the patient, with the start event confirmed by the owner. If a blob has multiple references, retain it while any eligible visit, patient entry, protected revision, snapshot, archive requirement or hold still needs it. Detaching a photo removes its active link with an audit event. Automated purge is disabled until disposition is authorized and recoverability is established.

Scheduled and safety snapshots store attachment metadata and clinic-scoped hashes, with each immutable rendition retained in the authority. Snapshot restore verifies all referenced content and hashes before publishing the result, with a failure leaving the previous state intact. Physical database backups and WAL recover the bytes with their references. A visit archive must carry the exact sanitized bytes and attachment/audit provenance or a verified reference to the matching immutable version in the same approved recovery set. An isolated restore must verify the hashes and clinic scope before making records available again. Snapshot retention and the audit/retained-table archive's classes are separate from visit-record retention. The archive reader's existing access covers a narrow inventory and the production archive remains gated. See the [snapshot/runbook behavior](production-runbook.md#backup-and-restore-of-agent-homememory), [archive runbook](archive-runbook.md), and [database operations story #145](https://github.com/jbaker7989/VetManagementService/issues/145).

**Deployment gate.** Before accepting real photos, record the clinic owner's approval of the applicable visit retention period and start events, hold/disposition rules and the authorized archive location/data region. The owner also confirms that the stripped, resized and lossy rendition is appropriate for the intended clinical use. This policy assumes ordinary clinical documentation photos. Use cases requiring original-resolution or original-metadata evidence need a separate decision. Operators must then verify that the correct retention and archive rules can be applied and that a backup/restore drill recovers photos and their references at representative capacity. No clinic-specific approval is recorded here.

## AC5 · AI boundary

Only a boolean `hasPhoto` may cross the agent boundary. Photo bytes, thumbnails, base64 and data URIs, hashes, IDs or storage keys identifying the photo, and all access URLs are excluded from prompts, tool inputs and results, MCP, model-facing HTTP surfaces, provider requests (including failover), and associated traces. Clinical staff image access stays within the authenticated app. Any model-based photo processing requires a separate approved decision and story under [#193](https://github.com/jbaker7989/VetManagementService/issues/193). [#229](https://github.com/jbaker7989/VetManagementService/issues/229) owns runtime enforcement and the corresponding [provider inventory](../security/model-data-inventory.md).

## AC6 · Capacity and recovery estimate

The contract models two per-clinic workloads. These are planning inputs pending measurement. It assumes every attachment adds two unique encoded renditions and omits potential deduplication savings. Sizes use binary units.

| Per-clinic scenario | New photos/year | Mean main + thumbnail | Added payload/year | Added payload over a five-year capacity horizon | Incremental transfer for one year's payload at 50 MiB/s |
| --- | ---: | ---: | ---: | ---: | ---: |
| Typical | 5,000 | 600 + 40 KiB | 3.05 GiB | 15.26 GiB | ~1 minute |
| Busy | 20,000 | 1,200 + 64 KiB | 24.11 GiB | 120.54 GiB | ~8.2 minutes |

Annual bytes = photos × (main KiB + thumbnail KiB) × 1,024. One full backup adds roughly the accumulated unique payload before database overhead or backup compression savings. A primary plus one full standby doubles the database payload footprint. WAL, indexes, database storage overhead, backup copies, archived bytes, retained revisions and restore work space need separate capacity. As a publication ceiling, 5,000 photos at both output byte caps could add about 20.75 GiB/year before overhead. At the assumed transfer rate alone, the five-year busy case takes about 41 minutes to move, before base database restore, WAL replay, deserialization and integrity verification. The [HA decision](adr-ha-01-consistency-and-availability.md#targets) sets a two-minute target for failover to a warm standby and one hour for regional recovery. A complete timed restore drill at representative volume must establish whether the backup path can meet the latter target.

With 256 bytes assumed per attachment's snapshot references/metadata, a full snapshot after one year adds about 1.22 MiB typical or 4.88 MiB busy before gzip. With up to 740 snapshots at the documented defaults (720 scheduled plus 20 safety), the same full reference set would add up to about 0.88 or 3.53 GiB before gzip, respectively. In the five-year busy case, the same approximation reaches about 17.64 GiB before gzip. Monitor snapshot growth independently of the bytes stored once in the database. These calculations assume full reference sets at each snapshot and are separate from the clinical retention period.

## Policy contract

```json
{
  "storage": { "production": "postgres-bytea", "development": "sqlite-blob", "localFilesystem": false },
  "upload": { "body": "single-binary-image", "formats": ["jpeg", "png", "webp", "heic"], "maxBytes": 16777216, "maxDecodedEdge": 12000, "maxDecodedPixels": 50000000 },
  "stored": { "format": "webp", "maxBytes": 4194304, "maxEdge": 2560, "maxPixels": 6553600, "quality": 90 },
  "thumbnail": { "format": "webp", "maxBytes": 262144, "maxEdge": 320, "maxPixels": 102400, "quality": 80 },
  "processing": { "reencode": "server", "browserTrusted": false, "retainMetadata": false, "heicOutput": "webp" },
  "retention": { "clinical": "same-as-visits", "archive": "same-as-visits", "purge": "disabled" },
  "ai": { "allowedField": "hasPhoto", "sendContent": false, "separateDecisionRequired": true },
  "deployment": { "status": "blocked-pending-owner-approval" },
  "growth": {
    "typical": { "photosPerYear": 5000, "meanPhotoKiB": 600, "meanThumbnailKiB": 40 },
    "busy": { "photosPerYear": 20000, "meanPhotoKiB": 1200, "meanThumbnailKiB": 64 },
    "snapshotReferenceBytes": 256,
    "transferMiBPerSecond": 50
  }
}
```

Run `npm run --silent check:photo-policy` to check this contract against the [sample environment](../../.env.example) and [deployment configuration](../../docker-compose.deploy.yml). Exit 0 means the contract agrees with the checked-in configuration. The reported owner gate still applies to deployment. An invalid or unavailable contract exits 1 with a path-free diagnostic.
