# #222 · Clinic photo storage

A staff member attaches already-normalized photo renditions to a patient, optionally within that patient's visit. The existing clinic authority keeps photos recoverable as part of the medical record.

| AC | Required behavior |
|---|---|
| AC1 | The SQLite and PostgreSQL schemas store main and thumbnail WebP renditions, SHA-256, size, dimensions, clinic, patient, optional visit, actor and creation time. |
| AC2 | The authenticated staff clinic must match the write-once authority binding. Guessed IDs, wrong-clinic actors and visits belonging to another patient cannot expose or change photos. |
| AC3 | Add and remove commit with attributable audit evidence. Failed transactions leave the old state, and a retry can safely complete. |
| AC4 | Equal bytes and metadata share a blob within a clinic. Incompatible metadata and incorrect hashes fail. Detachment retains immutable bytes and attachment provenance. |
| AC5 | Snapshots serialize active attachment metadata and hashes. Restore verifies each reference against retained bytes and provenance before publishing. Failure leaves state and evidence intact. |
| AC6 | Both real adapters and the storage guard cover photo writes. Additive upgrades, previous application readers and reopen preserve photo data. |

The [merged ADR](../../docs/devops/adr-patient-photo-storage.md) supplies normalized WebP limits and retention rules. Tests use synthetic buffers. Upload decoding, HTTP serving and real-photo deployment are outside this story.
