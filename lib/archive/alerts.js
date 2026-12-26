// #18 operator-observable archive alerts. #140 DB-07: every alert goes to the authority's `alerts` outbox table
// (authority option); delivery to an HTTP webhook (JSON POST, bounded timeout) stays optional. With a webhook, each
// emit first retries up to OUTBOX_BATCH earlier pending alerts in order, then the new one; an alert that still fails
// after MAX_ATTEMPTS is marked failed. Without one the row is recorded with delivery "none". The older append-only
// JSONL file sink (fsynced) remains available for isolated tools and tests. Payloads carry codes, counts, sequences and the clinic id only: never event
// content, credentials, bucket names, endpoints or provider error text. Emitting never throws; a sink failure is
// reported in the return value so callers can surface it without blocking source authority.
import { mkdir, open } from "node:fs/promises";
import path from "node:path";

export const ALERT_CODES = Object.freeze({
  archive_backlog: "warning",
  archive_append_failed: "warning",
  archive_unclassified: "warning",
  archive_reconcile_required: "critical",
  archive_integrity_conflict: "critical",
  archive_clinic_mismatch: "critical",
  archive_policy_refused: "critical",
  archive_verify_failed: "critical",
  archive_source_gap: "critical",
  // #214 HA-10: no model provider can serve an agent (lib/agents/providerPool.js); OBS-03 (#188) pages on it later.
  agent_providers_down: "critical",
});

const SAFE_DETAIL = /^[A-Za-z0-9_.:-]{0,64}$/;

export function buildAlert(alert, clinicId, details = {}, now = Date.now()) {
  if (!Object.hasOwn(ALERT_CODES, alert)) throw new TypeError("Unknown alert code");
  const safe = {};
  for (const [key, value] of Object.entries(details)) {
    if (!/^[a-zA-Z][a-zA-Z0-9]{0,31}$/.test(key)) continue;
    if (Number.isSafeInteger(value) || value === null || typeof value === "boolean") safe[key] = value;
    else if (typeof value === "string" && SAFE_DETAIL.test(value)) safe[key] = value;
  }
  return { alert, severity: ALERT_CODES[alert], clinicId, at: new Date(now).toISOString(), details: safe };
}

export const OUTBOX_BATCH = 20;
export const MAX_ATTEMPTS = 10;

async function post(webhookUrl, alert, timeoutMs) {
  try {
    const response = await fetch(webhookUrl, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(alert), signal: AbortSignal.timeout(timeoutMs),
    });
    await response.arrayBuffer().catch(() => {});
    return response.ok;
  } catch {
    return false;
  }
}

const wire = (row) => ({ alert: row.alert, severity: row.severity, clinicId: row.clinicId, at: row.at, details: row.details });

export function createAlertSink({ authority, file, webhookUrl, timeoutMs = 5000 } = {}) {
  // Delivers one outbox row and records the outcome. Returns "delivered" or "failed".
  async function deliver(row) {
    const ok = await post(webhookUrl, wire(row), timeoutMs);
    const attempts = row.attempts + 1;
    const delivery = ok ? "delivered" : attempts >= MAX_ATTEMPTS ? "failed" : "pending";
    await authority.write(async (tx) => { await tx.updateAlertDelivery(row.seq, { delivery, attempts, lastAttemptAt: new Date().toISOString() }); });
    return ok ? "delivered" : "failed";
  }

  async function emitToOutbox(alert, result) {
    let seq;
    try {
      seq = await authority.write(async (tx) => await tx.insertAlert({ ...alert, delivery: webhookUrl ? "pending" : "none" }));
      result.outbox = "recorded";
    } catch {
      result.outbox = "failed";
      if (webhookUrl) result.webhook = (await post(webhookUrl, alert, timeoutMs)) ? "delivered" : "failed";
      return;
    }
    if (!webhookUrl) return;
    try {
      const pending = await authority.read(async (tx) => await tx.listAlerts({ delivery: "pending", limit: OUTBOX_BATCH + 1 }));
      for (const row of pending.filter((r) => r.seq !== seq).slice(0, OUTBOX_BATCH)) await deliver(row);
      const own = pending.find((r) => r.seq === seq) ?? { ...alert, seq, attempts: 0 };
      result.webhook = await deliver(own);
    } catch {
      result.webhook = "failed";
    }
  }

  return Object.freeze({
    async emit(alert) {
      const result = {};
      if (authority) await emitToOutbox(alert, result);
      if (file) {
        try {
          await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
          const handle = await open(file, "a", 0o600);
          try {
            await handle.writeFile(`${JSON.stringify(alert)}\n`, "utf8");
            await handle.sync();
          } finally {
            await handle.close();
          }
          result.file = "delivered";
        } catch {
          result.file = "failed";
        }
      }
      if (webhookUrl && !authority) {
        try {
          const response = await fetch(webhookUrl, {
            method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(alert), signal: AbortSignal.timeout(timeoutMs),
          });
          await response.arrayBuffer().catch(() => {});
          result.webhook = response.ok ? "delivered" : "failed";
        } catch {
          result.webhook = "failed";
        }
      }
      return result;
    },
  });
}
