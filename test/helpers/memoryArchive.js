// #53 in-memory WORM archive for npm test: role-scoped transports that satisfy lib/archive/port.js exactly
// (append-if-absent writer, version-aware read-only operator). Objects can never be overwritten or deleted;
// every write gets COMPLIANCE retention from the policy class. The real Object Lock provider is exercised by
// test/archive/*.archive.test.js (npm run test:archive). Synthetic data only.
import crypto from "node:crypto";
import { archiveError } from "../../lib/archive/errors.js";

const DAY_MS = 86400000;

export function createMemoryArchive(policy, { now = () => Date.now() } = {}) {
  const objects = new Map(); // `${archiveClass}\n${key}` -> [{ versionId, body, lastModified, retention }]
  const id = (archiveClass, key) => `${archiveClass}\n${key}`;
  const puts = [];

  const writer = {
    role: "writer",
    async appendIfAbsent({ archiveClass, key, body, sha256 }) {
      if (!policy.classes[archiveClass]) throw archiveError("ARCHIVE_DENIED");
      if (crypto.createHash("sha256").update(body).digest("hex") !== sha256) throw archiveError("ARCHIVE_CONFLICT");
      if (objects.has(id(archiveClass, key))) throw archiveError("ARCHIVE_EXISTS");
      const created = now();
      const { mode, days } = policy.classes[archiveClass].retention;
      const versionId = crypto.randomUUID();
      objects.set(id(archiveClass, key), [{
        versionId, body: Buffer.from(body), lastModified: new Date(created).toISOString(),
        retention: { mode, retainUntil: new Date(created + days * DAY_MS).toISOString() },
      }]);
      puts.push({ archiveClass, key });
      return { status: "created", versionId };
    },
    close() {},
  };

  const operator = {
    role: "operator",
    async listInventory(archiveClass, { prefix }) {
      const versions = [];
      for (const [composite, list] of objects) {
        const [cls, key] = composite.split("\n");
        if (cls !== archiveClass || !key.startsWith(prefix)) continue;
        list.forEach((version, index) => versions.push({
          key, versionId: version.versionId, isLatest: index === list.length - 1, size: version.body.length, lastModified: version.lastModified,
        }));
      }
      return { versions, deleteMarkers: [] };
    },
    async readVersion({ archiveClass, key, versionId }) {
      const version = objects.get(id(archiveClass, key))?.find((v) => v.versionId === versionId);
      if (!version) throw archiveError("ARCHIVE_NOT_FOUND");
      return { body: Buffer.from(version.body), retention: version.retention, legalHold: "OFF" };
    },
    async describeVersion({ archiveClass, key, versionId }) {
      const version = objects.get(id(archiveClass, key))?.find((v) => v.versionId === versionId);
      if (!version) throw archiveError("ARCHIVE_NOT_FOUND");
      return { retention: version.retention, legalHold: "OFF" };
    },
    async verifyLock(archiveClass) {
      const cls = policy.classes[archiveClass];
      return { enabled: true, mode: cls.retention.mode, days: cls.retention.days, versioning: "Enabled" };
    },
    close() {},
  };

  // Test-only tampering: replaces the stored bytes of one object in place (what a broken provider might do).
  function tamper(archiveClass, mutate) {
    for (const [composite, list] of objects) {
      if (composite.split("\n")[0] !== archiveClass) continue;
      list[0].body = Buffer.from(mutate(list[0].body.toString("utf8")));
      return composite.split("\n")[1];
    }
    return null;
  }

  return { writer, operator, objects, puts, tamper };
}

export const memoryAlerts = () => {
  const received = [];
  return { received, sink: { async emit(alert) { received.push(alert); return {}; } } };
};
