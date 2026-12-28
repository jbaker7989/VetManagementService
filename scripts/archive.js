#!/usr/bin/env node
// #18 operator CLI for the audit archive. Not exposed over HTTP and not started by the server: production
// activation stays disabled until an APPROVED policy and target exist (the current proposal is a draft).
// Credentials are read only from environment variables NAMED in the config file; they are never printed.
// Exit codes: 0 ok, 1 usage/unexpected, 2 refused (policy, clinic, destination), 3 integrity problem,
// 4 target unavailable / backlog. Output: one JSON line on stdout; generic codes on stderr.
// #140 DB-07: the clinic store uses the configured authority (VET_STORAGE: SQLite or PostgreSQL). The checkpoint, the
// pending batch body and the archiver lock live in that authority (archive_checkpoints, acquireLock), and alerts go to
// its `alerts` outbox (webhook delivery optional). config.checkpointDir is no longer used and may be omitted.
// #142 DB-09: on PostgreSQL the five-year retained tables are read as the read-only archive-reader identity
// (VET_ARCHIVE_READER_DATABASE_URL, role vetscribe_archive_reader), never the app role; a missing, over-privileged or
// drifted reader is refused (exit 2) before any retained row is read.
import path from "node:path";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { z } from "zod";
import { createStore } from "../lib/store.js";
import { configuredAuthority } from "../lib/storage/select.js";
import { databaseCheckpoints } from "../lib/archive/checkpoint.js";
import { openArchiveReaderSource, readArchiveReaderConfig } from "../lib/archive/archiveReader.js";
import { AUTHORITY_FILE } from "../lib/storage/sqliteAuthority.js";
import { validatePolicy, assertActivatable } from "../lib/archive/policy.js";
import { ArchiveError, archiveError } from "../lib/archive/errors.js";
import { createWriterTransport, createOperatorTransport, createHoldTransport, createDispositionTransport } from "../lib/archive/s3Transport.js";
import { createSigner, readVerificationKey, SIGNING_KEY_ID } from "../lib/archive/signing.js";
import { buildAlert, createAlertSink } from "../lib/archive/alerts.js";
import { runArchiveCycle, archiveHealth } from "../lib/archive/delivery.js";
import { verifyArchive } from "../lib/archive/verify.js";
import { restoreArchive } from "../lib/archive/restore.js";
import { reconcileArchive } from "../lib/archive/reconcile.js";
import { applyLegalHold, executeDisposition } from "../lib/archive/holds.js";
import { runRetainedArchiveCycle, retainedHealth, reconcileRetained } from "../lib/archive/retained.js";
import { RETAINED_TABLES, openRetainedSource } from "../lib/storage/retainedTables.js";

const USAGE = `Usage: node scripts/archive.js <command> --config <archive.config.json> [options]
  policy-check                       validate the policy and whether it may be activated here
  run                                archive committed events (one bounded cycle), then the five-year retained tables
                                     (agent_messages, controlled_substance_log) each to its own archive class
  health                             backlog/acknowledged sequence/failure state (read-only)
  reconcile                          operator-only: verify the archive against the source and the pending intent,
                                     then advance the checkpoint (or allow a resend); never uses writer credentials
  verify                             version-aware integrity verification (operator identity)
  restore --to <empty-dir>           verify, then restore into an isolated new store (operator identity)
  hold apply|release --case <file>   legal hold on exact versions for an approved case (hold identity)
  dispose --manifest <file>          delete exact expired, unheld versions for an approved manifest (disposer identity)`;

const ENV_NAME = z.string().regex(/^[A-Z][A-Z0-9_]{0,127}$/);
const identity = z.object({ accessKeyIdEnv: ENV_NAME, secretAccessKeyEnv: ENV_NAME, sessionTokenEnv: ENV_NAME.optional() }).strict();
const CONFIG = z.object({
  configFormat: z.literal(1),
  clinicId: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/i),
  dataDir: z.string().min(1),
  checkpointDir: z.string().min(1).optional(), // #140: ignored; the checkpoint lives in the clinic database
  policyFile: z.string().min(1),
  signing: z.object({
    keyId: z.string().regex(SIGNING_KEY_ID),
    privateKeyFile: z.string().min(1).optional(),
    publicKeyFile: z.string().min(1).optional(),
    verifyKeyFiles: z.record(z.string().regex(SIGNING_KEY_ID), z.string().min(1)).optional(),
  }).strict().refine(({ publicKeyFile, verifyKeyFiles }) => Boolean(publicKeyFile) !== Boolean(verifyKeyFiles) &&
    (verifyKeyFiles === undefined || Object.keys(verifyKeyFiles).length > 0)),
  identities: z.object({ writer: identity.optional(), operator: identity.optional(), hold: identity.optional(), disposer: identity.optional() }).strict(),
  requestTimeoutMs: z.number().int().min(100).max(60000),
  alerts: z.object({ file: z.string().min(1).optional(), webhookUrl: z.string().url().optional() }).strict(),
}).strict();

const EXIT = { ok: 0, usage: 1, refused: 2, integrity: 3, unavailable: 4 };

function out(value) { process.stdout.write(`${JSON.stringify(value)}\n`); }
function fail(code, exit, detail = "") {
  process.stderr.write(`archive: ${code}${detail ? ` ${detail}` : ""}\n`);
  process.exitCode = exit;
}

async function loadConfig(file) {
  if (!file) throw archiveError("ARCHIVE_CONFIG_INVALID");
  const base = path.dirname(path.resolve(file));
  let parsed;
  try { parsed = CONFIG.parse(JSON.parse(await readFile(file, "utf8"))); } catch { throw archiveError("ARCHIVE_CONFIG_INVALID"); }
  const resolve = (p) => path.resolve(base, p);
  const config = { ...parsed, dataDir: resolve(parsed.dataDir), ...(parsed.checkpointDir ? { checkpointDir: resolve(parsed.checkpointDir) } : {}), policyFile: resolve(parsed.policyFile),
    signing: {
      keyId: parsed.signing.keyId,
      verifyKeyFiles: Object.entries(parsed.signing.verifyKeyFiles ?? { [parsed.signing.keyId]: parsed.signing.publicKeyFile })
        .map(([id, file]) => [id, resolve(file)]),
      ...(parsed.signing.privateKeyFile ? { privateKeyFile: resolve(parsed.signing.privateKeyFile) } : {}),
    },
    alerts: { ...parsed.alerts, ...(parsed.alerts.file ? { file: resolve(parsed.alerts.file) } : {}) } };
  if (config.alerts.webhookUrl) {
    const url = new URL(config.alerts.webhookUrl);
    const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) throw archiveError("ARCHIVE_CONFIG_INVALID");
  }
  let policyInput;
  try { policyInput = JSON.parse(await readFile(config.policyFile, "utf8")); } catch { throw archiveError("POLICY_INVALID"); }
  return { config, policy: validatePolicy(policyInput) };
}

async function loadVerificationKeyring(signing) {
  try {
    const entries = await Promise.all(signing.verifyKeyFiles.map(async ([id, file]) =>
      [id, readVerificationKey(await readFile(file, "utf8"))]));
    return new Map(entries);
  } catch {
    throw archiveError("ARCHIVE_SIGNING_CONFIG_INVALID");
  }
}

async function loadSigner(signing) {
  const keyring = await loadVerificationKeyring(signing);
  const expectedPublicKey = keyring.get(signing.keyId);
  if (!expectedPublicKey || !signing.privateKeyFile) throw archiveError("ARCHIVE_SIGNING_CONFIG_INVALID");
  try {
    return createSigner({ privateKeyPem: await readFile(signing.privateKeyFile, "utf8"), keyId: signing.keyId, expectedPublicKey });
  } catch {
    throw archiveError("ARCHIVE_SIGNING_CONFIG_INVALID");
  }
}

function credentialsFor(config, role) {
  const names = config.identities[role];
  const accessKeyId = names && process.env[names.accessKeyIdEnv];
  const secretAccessKey = names && process.env[names.secretAccessKeyEnv];
  if (!accessKeyId || !secretAccessKey) throw archiveError("ARCHIVE_CONFIG_INVALID");
  return { accessKeyId, secretAccessKey, ...(names.sessionTokenEnv && process.env[names.sessionTokenEnv] ? { sessionToken: process.env[names.sessionTokenEnv] } : {}) };
}

// #53 read-only reader of the retained tables: on SQLite the same authority file (never creates or writes it); on
// PostgreSQL (#142) read transactions as the archive-reader identity, checked (grants, schema, clinic) before use.
async function openRetained(config) {
  if (!configuredAuthority()) return openRetainedSource({ file: path.join(config.dataDir, AUTHORITY_FILE) });
  const source = openArchiveReaderSource({ config: readArchiveReaderConfig(process.env), clinicId: config.clinicId });
  try { await source.preflight(); } catch (error) { await source.close(); throw error; }
  return source;
}
const retainedClassNames = (policy) => RETAINED_TABLES.map(({ archiveClass }) => archiveClass).filter((name) => policy.classes[name]);
const retainedSummary = (report) => Object.fromEntries(Object.entries(report.retained ?? {}).map(([archiveClass, lane]) => [archiveClass,
  { table: lane.table, rowCount: lane.rowCount, firstSequence: lane.firstSequence, lastSequence: lane.lastSequence, batchCount: lane.batches.length, gaps: lane.gaps }]));

function openSource(config) {
  const authority = configuredAuthority();
  // Never let the archiver create an empty SQLite authority where a clinic volume is expected.
  if (!authority && !existsSync(path.join(config.dataDir, AUTHORITY_FILE))) throw archiveError("ARCHIVE_SOURCE_UNAVAILABLE");
  return createStore({ patientsPath: path.join(config.dataDir, "patients.json"), visitsPath: path.join(config.dataDir, "visits.json"), authority });
}
// #140: the archive journal and the alerts outbox of the clinic store's own authority.
const checkpointsOf = (store) => databaseCheckpoints(store.backups.authority);
const alertsOf = (config, store) => createAlertSink({ ...config.alerts, authority: store?.backups.authority });

// Alerts raised before (or without) a store: recorded in the outbox when the clinic database is reachable.
async function emitAlert(config, alert) {
  let store = null;
  try { store = openSource(config); } catch { store = null; }
  try { return await alertsOf(config, store).emit(alert); } finally { await store?.close().catch(() => {}); }
}

const readJson = async (file) => { try { return JSON.parse(await readFile(file, "utf8")); } catch { throw archiveError("ARCHIVE_CONFIG_INVALID"); } };

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { config: { type: "string" }, to: { type: "string" }, case: { type: "string" }, manifest: { type: "string" } },
  });
  const [command, sub] = positionals;
  if (!command || !["policy-check", "run", "health", "reconcile", "verify", "restore", "hold", "dispose"].includes(command)) {
    process.stderr.write(`${USAGE}\n`);
    process.exitCode = EXIT.usage;
    return;
  }
  const nodeEnv = process.env.NODE_ENV;
  let loaded;
  try {
    loaded = await loadConfig(values.config);
  } catch (error) {
    const code = error instanceof ArchiveError ? error.code : "ARCHIVE_CONFIG_INVALID";
    return fail(code, code.startsWith("POLICY_") ? EXIT.refused : EXIT.usage);
  }
  const { config, policy } = loaded;

  if (command === "policy-check") {
    assertActivatable(policy, { nodeEnv });
    return out({ status: policy.status, environment: policy.environment, policyVersion: policy.policyVersion, classes: Object.keys(policy.classes),
      retainedClasses: retainedClassNames(policy) });
  }

  if (command === "run") {
    // Policy refusal is decided (and alerted) before any credentials, keys or target are touched.
    try { assertActivatable(policy, { nodeEnv }); } catch (error) {
      await emitAlert(config, buildAlert("archive_policy_refused", config.clinicId, { code: error.code }));
      return fail(error.code, EXIT.refused);
    }
    const signer = await loadSigner(config.signing);
    const writer = createWriterTransport({ policy, credentials: credentialsFor(config, "writer"), requestTimeoutMs: config.requestTimeoutMs });
    const store = openSource(config);
    const checkpointDir = checkpointsOf(store);
    const alerts = alertsOf(config, store);
    let retainedSource = null;
    try {
      const result = await runArchiveCycle({ store, policy, clinicId: config.clinicId, writer, checkpointDir, signer, alerts, nodeEnv });
      // #53 the retained tables are independent lanes: they run even when the audit lane stops.
      retainedSource = await openRetained(config);
      const retained = await runRetainedArchiveCycle({ store, source: retainedSource, policy, clinicId: config.clinicId, writer, checkpointDir, signer, alerts, nodeEnv });
      out({ status: result.status, code: result.code ?? null, archivedBatches: result.archivedBatches, archivedEvents: result.archivedEvents,
        resentIntents: result.resentIntents, lastSequence: result.lastSequence, attempts: result.attempts, backlog: result.backlog ?? null,
        retained: Object.fromEntries(Object.entries(retained.classes).map(([archiveClass, c]) => [archiveClass,
          { status: c.status, code: c.code, archivedBatches: c.archivedBatches, archivedEvents: c.archivedEvents, lastSequence: c.lastSequence, sourceLastSequence: c.sourceLastSequence }])) });
      const exitFor = (r) => (r.status === "refused" || r.code === "ARCHIVE_CLINIC_MISMATCH" ? EXIT.refused
        : r.status === "quarantined" || r.status === "reconcile_required" || ["ARCHIVE_EVENT_INVALID", "ARCHIVE_SOURCE_GAP", "ARCHIVE_CHECKPOINT_INVALID"].includes(r.code)
          ? EXIT.integrity : EXIT.unavailable);
      if (result.status !== "ok") return fail(result.code ?? "ARCHIVE_ERROR", exitFor(result), result.status);
      if (retained.status !== "ok") return fail(retained.code ?? "ARCHIVE_ERROR", exitFor(retained), `retained ${retained.status}`);
      return;
    } finally {
      writer.close();
      await retainedSource?.close();
      await store.close();
    }
  }

  if (command === "health") {
    const store = openSource(config);
    let health;
    let retained;
    try {
      const checkpointDir = checkpointsOf(store);
      health = await archiveHealth({ store, checkpointDir, clinicId: config.clinicId, alertAfterMs: policy.delivery.alertAfterMs });
      const retainedSource = await openRetained(config);
      try {
        retained = await retainedHealth({ source: retainedSource, policy, checkpointDir, clinicId: config.clinicId, alertAfterMs: policy.delivery.alertAfterMs });
      } finally { await retainedSource.close(); }
    } finally { await store.close(); }
    // #53: a refused, failing, lagging or reconcile_required retained lane degrades health, with run's exit mapping.
    const auditStatus = health.status;
    health.retainedStatus = retained.status;
    health.retained = retained.classes;
    if (auditStatus === "ok" && retained.status !== "ok") health.status = "degraded";
    out(health);
    const exitFor = (status) => (status === "refused" ? EXIT.refused : ["quarantined", "reconcile_required"].includes(status) ? EXIT.integrity : EXIT.unavailable);
    if (auditStatus !== "ok") return fail(health.lastFailureCode ?? "ARCHIVE_BACKLOG", exitFor(auditStatus), auditStatus);
    if (retained.status !== "ok") return fail(retained.code ?? "ARCHIVE_BACKLOG", exitFor(retained.status), `retained ${retained.status}`);
  }

  if (command === "reconcile") {
    const keyring = await loadVerificationKeyring(config.signing);
    const operator = createOperatorTransport({ policy, credentials: credentialsFor(config, "operator"), requestTimeoutMs: config.requestTimeoutMs });
    try {
      const store = openSource(config);
      const checkpointDir = checkpointsOf(store);
      const alerts = alertsOf(config, store);
      let retainedSource = null;
      try {
        const result = await reconcileArchive({ operator, store, policy, keyring, clinicId: config.clinicId, checkpointDir, alerts, nodeEnv });
        let retained = { status: "ok", classes: {} };
        if (result.status !== "refused") {
          retainedSource = await openRetained(config);
          retained = await reconcileRetained({ operator, store, source: retainedSource, policy, keyring, clinicId: config.clinicId, checkpointDir, alerts, nodeEnv });
        }
        out({ ...result, retained: retained.classes });
        if (result.status === "refused") return fail(result.code, EXIT.refused);
        if (result.status === "quarantined") return fail(result.code, EXIT.integrity, "quarantined");
        if (retained.status === "refused") return fail(retained.code, EXIT.refused);
        if (retained.status === "quarantined") return fail(retained.code, EXIT.integrity, "retained quarantined");
        return;
      } finally {
        await retainedSource?.close();
        await store.close();
      }
    } finally {
      operator.close();
    }
  }

  if (command === "verify" || command === "restore") {
    assertActivatable(policy, { nodeEnv });
    const keyring = await loadVerificationKeyring(config.signing);
    const operator = createOperatorTransport({ policy, credentials: credentialsFor(config, "operator"), requestTimeoutMs: config.requestTimeoutMs });
    try {
      if (command === "verify") {
        const report = await verifyArchive({ operator, policy, keyring, clinicId: config.clinicId });
        out({ ok: report.ok, eventCount: report.eventCount, firstSequence: report.firstSequence, lastSequence: report.lastSequence, batchCount: report.batches.length, gaps: report.gaps, problems: report.problems,
          retained: retainedSummary(report) });
        if (!report.ok) {
          await emitAlert(config, buildAlert("archive_verify_failed", config.clinicId, { problemCount: report.problems.length, firstCode: report.problems[0]?.code ?? null }));
          return fail("ARCHIVE_VERIFY_FAILED", EXIT.integrity);
        }
        return;
      }
      if (!values.to) throw archiveError("ARCHIVE_CONFIG_INVALID");
      try {
        const result = await restoreArchive({ operator, policy, keyring, clinicId: config.clinicId, destination: path.resolve(values.to), forbiddenPaths: [config.dataDir, config.checkpointDir].filter(Boolean) });
        const { eventIds, ...summary } = result;
        return out({ ...summary, eventIdCount: eventIds.length });
      } catch (error) {
        if (error.code === "RESTORE_VERIFY_FAILED") {
          out({ ok: false, problems: error.problems ?? [] });
          return fail(error.code, EXIT.integrity);
        }
        if (error.code === "RESTORE_DESTINATION_FORBIDDEN") return fail(error.code, EXIT.refused);
        throw error;
      }
    } finally {
      operator.close();
    }
  }

  if (command === "hold") {
    if (!["apply", "release"].includes(sub) || !values.case) throw archiveError("HOLD_CASE_INVALID");
    const hold = createHoldTransport({ policy, credentials: credentialsFor(config, "hold"), requestTimeoutMs: config.requestTimeoutMs });
    try {
      return out(await applyLegalHold({ hold, policy, holdCase: await readJson(values.case), status: sub === "apply" ? "ON" : "OFF", nodeEnv, clinicId: config.clinicId }));
    } finally { hold.close(); }
  }

  if (command === "dispose") {
    if (!values.manifest) throw archiveError("DISPOSITION_MANIFEST_INVALID");
    const operator = createOperatorTransport({ policy, credentials: credentialsFor(config, "operator"), requestTimeoutMs: config.requestTimeoutMs });
    const disposer = createDispositionTransport({ policy, credentials: credentialsFor(config, "disposer"), requestTimeoutMs: config.requestTimeoutMs });
    try {
      const certificate = await executeDisposition({ operator, disposer, policy, manifest: await readJson(values.manifest), nodeEnv, clinicId: config.clinicId });
      out(certificate);
      if (certificate.refused.length) process.exitCode = EXIT.refused;
    } finally { operator.close(); disposer.close(); }
  }
}

try {
  await main();
} catch (error) {
  if (error instanceof ArchiveError) {
    const refused = /^(POLICY_|HOLD|HOLDS_|DISPOSITION|RESTORE_DESTINATION|ARCHIVE_CLINIC|ARCHIVE_READER_|ARCHIVE_SIGNING_)/.test(error.code);
    const unavailable = ["ARCHIVE_UNAVAILABLE", "ARCHIVE_SOURCE_UNAVAILABLE", "ARCHIVE_LOCKED"].includes(error.code);
    fail(error.code, refused ? EXIT.refused : unavailable ? EXIT.unavailable : EXIT.usage);
  } else {
    // Unexpected errors are reported generically: provider/library messages may contain endpoints or identifiers.
    fail("ARCHIVE_ERROR", EXIT.usage);
  }
}
