// #18 operator-observable archive alerts. Sinks: an append-only JSONL file (fsynced) and/or an HTTP webhook
// (JSON POST, bounded timeout). Payloads carry codes, counts, sequences and the clinic id only: never event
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

export function createAlertSink({ file, webhookUrl, timeoutMs = 5000 } = {}) {
  return Object.freeze({
    async emit(alert) {
      const result = {};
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
      if (webhookUrl) {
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
