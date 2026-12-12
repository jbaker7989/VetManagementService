// #18 portable archive transport contract. Any approved immutable target (S3 Object Lock, another WORM
// service) implements these role-scoped capabilities with SEPARATE identities and must pass the same real
// provider tests (test/archive/*.archive.test.js). Errors are ArchiveError codes from ./errors.js.
//
// writer   { role:"writer",   appendIfAbsent({archiveClass,key,body,sha256}) -> {status:"created", versionId} }   // PutObject ONLY
//          throws ARCHIVE_EXISTS (key exists: the writer cannot read it; operator reconciliation decides),
//          ARCHIVE_UNAVAILABLE (retryable; outcome may be uncertain), ARCHIVE_DENIED
// operator { role:"operator", listInventory(archiveClass,{prefix}) -> {versions:[{key,versionId,isLatest,size,lastModified}], deleteMarkers:[{key,versionId,isLatest}]},
//            readVersion({archiveClass,key,versionId}) -> {body, retention:{mode,retainUntil}|null, legalHold:"ON"|"OFF"},
//            describeVersion({archiveClass,key,versionId}) -> {retention, legalHold}, verifyLock(archiveClass) -> {enabled,mode,days,versioning} }
// hold     { role:"hold",     setLegalHold({archiveClass,key,versionId,status:"ON"|"OFF"}) }
// disposer { role:"disposer", deleteVersion({archiveClass,key,versionId}) }   // the target's lock decides; no bypass
// Every transport also has close().

// Largest archive object a reader will buffer (policy batches are at most 16 MiB). Readers check it BEFORE buffering.
export const MAX_OBJECT_BYTES = 32 * 1024 * 1024;

export const ROLE_METHODS = Object.freeze({
  writer: ["appendIfAbsent"],
  operator: ["listInventory", "readVersion", "describeVersion", "verifyLock"],
  hold: ["setLegalHold"],
  disposer: ["deleteVersion"],
});

// Rejects a transport that exposes capabilities beyond its role (e.g. a writer that can also delete).
export function assertRoleTransport(transport, role) {
  const allowed = new Set([...ROLE_METHODS[role], "close", "role"]);
  if (!transport || transport.role !== role || ROLE_METHODS[role].some((name) => typeof transport[name] !== "function") ||
    Object.keys(transport).some((name) => !allowed.has(name))) {
    throw new TypeError(`Transport does not implement exactly the ${role} capability`);
  }
  return transport;
}
