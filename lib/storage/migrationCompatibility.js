import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { StorageError } from "./errors.js";

export const MIGRATIONS_DIR = new URL("./migrations/pg/", import.meta.url);
export const LEGACY_LAST_MIGRATION = 7;
export const LEGACY_APP_VERSION = "1.0.0";
export const AGENT_HOP_FLOOR_MIGRATION = "011-agent-hop-reader-floor.sql";
export const AGENT_HOP_READER_FLOOR = "1.1.0";
export const AGENT_HOP_WRITE_GATE = "SELECT enabled FROM agent_hop_write_gate";
export const AGENT_HOP_BRIDGE_LOGIN_PREFIX = "vetscribe_hop_";
export const AGENT_HOP_READER_SESSION = "vetscribe-hop-reader-v1";
export const BOOTSTRAP_MIGRATION = /^\d{3}-migration-compatibility\.sql$/;
export const MIGRATION_FILENAME = /^\d{3}-[a-z0-9-]+\.sql$/;
export const APP_VERSION = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8")).version;
export const versionNumber = (version) => Number.parseInt(version, 10);

const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const numeric = /^\d+$/;

function parseVersion(value) {
  const match = typeof value === "string" && value.length <= 128 && semver.exec(value);
  const prerelease = match?.[4]?.split(".") ?? [];
  if (!match || match[0] !== value || prerelease.some((part) => /^0\d+$/.test(part))) throw new Error("Invalid application version");
  return { core: match.slice(1, 4).map(BigInt), prerelease };
}

const compare = (a, b) => a === b ? 0 : a < b ? -1 : 1;

export function compareAppVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  for (let i = 0; i < left.core.length; i++) {
    const order = compare(left.core[i], right.core[i]);
    if (order) return order;
  }
  if (!left.prerelease.length || !right.prerelease.length) {
    return compare(Number(!left.prerelease.length), Number(!right.prerelease.length));
  }
  for (let i = 0; i < Math.min(left.prerelease.length, right.prerelease.length); i++) {
    const x = left.prerelease[i];
    const y = right.prerelease[i];
    const bothNumeric = numeric.test(x) && numeric.test(y);
    const order = bothNumeric ? compare(BigInt(x), BigInt(y)) :
      compare(Number(!numeric.test(x)), Number(!numeric.test(y))) || compare(x, y);
    if (order) return order;
  }
  return compare(left.prerelease.length, right.prerelease.length);
}

export function migrationHeaders(sql) {
  const headers = new Map();
  for (const line of sql.split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (!/^\s*--/.test(line)) break;
    const match = /^\s*--\s*(min-app-version|contract):\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    if (headers.has(match[1])) throw new Error(`Duplicate ${match[1]} header`);
    headers.set(match[1], match[2]);
  }
  return { minAppVersion: headers.get("min-app-version"), contract: headers.get("contract") };
}

export async function loadMigrations(directory = MIGRATIONS_DIR) {
  const dir = directory instanceof URL ? fileURLToPath(directory) : directory;
  const names = (await readdir(dir)).filter((name) => MIGRATION_FILENAME.test(name)).sort();
  if (!names.length || new Set(names.map(versionNumber)).size !== names.length) throw new Error("Invalid PostgreSQL migration sequence");
  return Promise.all(names.map(async (version) => {
    const sql = await readFile(path.join(dir, version), "utf8");
    return { version, sql, checksum: createHash("sha256").update(sql).digest("hex") };
  }));
}

export function matchingPrefix(applied, expected) {
  return applied.length <= expected.length && applied.every((row, i) =>
    row.version === expected[i].version && row.checksum === expected[i].checksum);
}

export function verifyLedger(applied, expected, appVersion, { allowPending = false } = {}) {
  const overlap = Math.min(applied.length, expected.length);
  if (!matchingPrefix(applied.slice(0, overlap), expected) || (!allowPending && applied.length < expected.length)) {
    throw new Error("PostgreSQL migration checksum mismatch");
  }
  const versions = [];
  for (const [index, row] of applied.entries()) {
    const number = versionNumber(row.version);
    if (!MIGRATION_FILENAME.test(row.version) || (index > 0 && number <= versionNumber(applied[index - 1].version))) {
      throw new Error("Invalid PostgreSQL migration sequence");
    }
    if (!/^[a-f0-9]{64}$/.test(row.checksum)) throw new Error("PostgreSQL migration checksum mismatch");
    const historical = index < overlap && number <= LEGACY_LAST_MIGRATION;
    const floor = historical ? row.min_app_version ?? LEGACY_APP_VERSION : row.min_app_version;
    if (!floor || compareAppVersions(appVersion, floor) < 0) {
      throw new StorageError("This application version cannot serve the PostgreSQL schema", { code: "SCHEMA_APP_VERSION_UNSUPPORTED" });
    }
    if (!historical && index < overlap) {
      const shippedFloor = migrationHeaders(expected[index].sql).minAppVersion;
      // Only this migration's floor can advance through the explicit activation command.
      const activatedHopFloor = row.version === AGENT_HOP_FLOOR_MIGRATION &&
        shippedFloor === LEGACY_APP_VERSION && floor === AGENT_HOP_READER_FLOOR;
      if (floor !== shippedFloor && !activatedHopFloor) throw new Error("PostgreSQL migration compatibility metadata mismatch");
    }
    versions.push(floor);
  }
  return {
    minAppVersion: versions.reduce((max, floor) => !max || compareAppVersions(floor, max) > 0 ? floor : max, null),
    appliedMigration: applied.at(-1)?.version ?? null,
    appliedAppVersion: applied.at(-1)?.applied_app_version ?? null,
    pending: expected.slice(applied.length),
  };
}
