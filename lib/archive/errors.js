// #18 archive errors carry a stable code and a GENERIC message only: never provider text, credentials,
// bucket names, clinic identifiers or event content. Callers log/alert the code, not the cause.
const MESSAGES = Object.freeze({
  POLICY_INVALID: "Archive policy is invalid",
  POLICY_DRAFT: "Archive policy is a draft and cannot be activated",
  POLICY_NOT_APPROVED: "Archive policy is not approved for production",
  POLICY_TEST_IN_PRODUCTION: "A synthetic test archive policy cannot be used in production",
  POLICY_RETENTION_REQUIRED: "Archive policy has no five-year compliance class for a retained table that has rows",
  ARCHIVE_CLINIC_MISMATCH: "Archive clinic binding does not match",
  ARCHIVE_EVENT_INVALID: "Audit event cannot be archived",
  ARCHIVE_UNCLASSIFIED: "Audit event has no approved archive class",
  ARCHIVE_SOURCE_GAP: "Audit source sequence is not contiguous",
  ARCHIVE_SOURCE_UNAVAILABLE: "Audit source unavailable",
  ARCHIVE_UNAVAILABLE: "Archive target unavailable",
  ARCHIVE_DENIED: "Archive target denied the operation",
  ARCHIVE_CONFLICT: "Archive object conflicts with existing evidence",
  ARCHIVE_EXISTS: "Archive object already exists; operator reconciliation required",
  ARCHIVE_NOT_FOUND: "Archive object not found",
  ARCHIVE_OBJECT_TOO_LARGE: "Archive object exceeds the maximum readable size",
  ARCHIVE_LOCKED: "Archive checkpoint is locked by another archiver",
  ARCHIVE_CHECKPOINT_INVALID: "Archive checkpoint is invalid",
  ARCHIVE_CONFIG_INVALID: "Archive configuration is invalid",
  ARCHIVE_SIGNING_CONFIG_INVALID: "Archive signing or verification key configuration is invalid",
  // #142 DB-09 archive-reader identity (lib/archive/archiveReader.js).
  ARCHIVE_READER_NOT_CONFIGURED: "Archive reader database identity is not configured",
  ARCHIVE_READER_PRIVILEGED: "Archive reader identity has more than read-only privileges",
  ARCHIVE_READER_GRANT_MISSING: "Archive reader identity is missing a required read grant",
  ARCHIVE_READER_GRANT_DRIFT: "Archive reader identity can read tables outside its allowlist",
  ARCHIVE_READER_SCHEMA_DRIFT: "Archive reader schema does not match the expected retained tables",
  HOLD_CASE_INVALID: "Hold case is invalid",
  HOLDS_DISABLED: "Holds are not enabled by the archive policy",
  DISPOSITION_MANIFEST_INVALID: "Disposition manifest is invalid",
  DISPOSITION_DISABLED: "Disposition is not enabled by the archive policy",
  RESTORE_DESTINATION_FORBIDDEN: "Restore destination is not an isolated empty location",
  RESTORE_VERIFY_FAILED: "Archive verification failed; nothing restored",
});

export class ArchiveError extends Error {
  constructor(code, { cause } = {}) {
    super(MESSAGES[code] ?? "Archive operation failed", cause ? { cause } : undefined);
    this.name = "ArchiveError";
    this.code = MESSAGES[code] ? code : "ARCHIVE_ERROR";
  }
}

export const archiveError = (code, cause) => new ArchiveError(code, { cause });
