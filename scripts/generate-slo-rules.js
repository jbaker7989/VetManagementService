#!/usr/bin/env node
// #188 OBS-03: writes deploy/prometheus/rules/vetscribe-slo.rules.yml, the SLO recording and alerting rules, from the
// HA-01 targets (docs/devops/adr-ha-01-consistency-and-availability.md) and the OBS-01 scrape contract
// (docs/devops/metrics.md). Edit this file, not the output: test/obs03-slo-alerts-unit.test.js fails when the
// committed rules differ from what this generates.
//   node scripts/generate-slo-rules.js           rewrite the rule file
//   node scripts/generate-slo-rules.js --check   exit 1 when the committed file is out of date
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SLO_RULES_FILE = "deploy/prometheus/rules/vetscribe-slo.rules.yml";
export const RUNBOOK_BASE_URL = "https://github.com/jbaker7989/VetManagementService/blob/main/docs/devops/on-call-runbook.md";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// SLI scope (spec C2, C4). Route labels are OBS-01 route templates; "/health|/readyz" is one template.
const NOT_SLI = String.raw`/api/metrics|/livez|/health\\|/readyz`;
const MODEL_TIME = String.raw`/api/chat|/api/upload|/api/visits/:id/rx-consultations|/api/visits/:id/agent-runs`;
const APP = 'job="vetscribe"';
const ELIGIBLE = `vet_http_requests_total{${APP},route!~"${NOT_SLI}",status!~"4.."}`;
const BAD_HTTP = `vet_http_requests_total{${APP},route!~"${NOT_SLI}",status=~"5.."}`;
const BAD_TURNS = `vet_agent_turns_total{${APP},outcome=~"provider_unavailable|agent_error"}`;
const WINDOWS = ["5m", "30m", "1h", "2h", "6h", "1d"];

// Multi-window, multi-burn-rate (spec C3), with the low-traffic floor on the long window (C5).
const BURNS = [
  { suffix: "Fast", factor: 14.4, long: "1h", short: "5m", floor: 100, for: "1m", severity: "page" },
  { suffix: "Medium", factor: 6, long: "6h", short: "30m", floor: 300, for: "5m", severity: "page" },
  { suffix: "Slow", factor: 3, long: "1d", short: "2h", floor: 1000, for: "30m", severity: "ticket" },
];
const LATENCY = [
  { sli: "read_latency", alert: "ReadLatency", methods: "GET|HEAD", le: '"0.3"', target: "reads p95 < 300 ms", budget: 0.05, anchor: "read-latency-slo-burn" },
  { sli: "mutation_latency", alert: "MutationLatency", methods: "POST|PUT|PATCH|DELETE", le: '"0.5"', target: "saves and approvals p95 < 500 ms", budget: 0.05, anchor: "mutation-latency-slo-burn" },
  // Prometheus 3 stores the bucket as le="1.0"; earlier servers keep "1".
  { sli: "mutation_latency_p99", alert: "MutationLatencyP99", methods: "POST|PUT|PATCH|DELETE", le: String.raw`~"1(\\.0)?"`, target: "saves and approvals p99 < 1 s", budget: 0.01, anchor: "mutation-latency-slo-burn" },
];

const q = (text) => JSON.stringify(text);
const block = (expr, indent = "          ") => `|\n${expr.trim().split("\n").map((line) => `${indent}${line}`).join("\n")}`;
const rule = (fields) => {
  const lines = [];
  const [first, ...rest] = Object.entries(fields).filter(([, value]) => value !== undefined);
  for (const [index, [key, value]] of [first, ...rest].entries()) {
    const prefix = index === 0 ? "      - " : "        ";
    if (value && typeof value === "object") {
      lines.push(`${prefix}${key}:`);
      for (const [k, v] of Object.entries(value)) lines.push(`          ${k}: ${q(v)}`);
    } else lines.push(`${prefix}${key}: ${value}`);
  }
  return lines.join("\n");
};
const record = (name, expr, labels) => rule({ record: name, expr: block(expr), labels });
const alert = ({ name, expr, for: duration, severity, slo, summary, description, anchor }) => rule({
  alert: name, expr: block(expr), for: duration, labels: { severity, ...(slo ? { slo } : {}) },
  annotations: { summary, description, runbook_url: `${RUNBOOK_BASE_URL}#${anchor}` },
});
const pct = (value) => `${Number((value * 100).toPrecision(6))} %`;

export function generateSloRules() {
  const recording = [];
  for (const w of WINDOWS) {
    recording.push(record(`vetscribe:sli_requests:rate${w}`, `sum(rate(${ELIGIBLE}[${w}]))`));
    recording.push(record(`vetscribe:sli_errors:rate${w}`, `(sum(rate(${BAD_HTTP}[${w}])) or vector(0))\n+\n(sum(rate(${BAD_TURNS}[${w}])) or vector(0))`));
    recording.push(record(`vetscribe:availability_error_ratio:rate${w}`, `vetscribe:sli_errors:rate${w}\n/\n(vetscribe:sli_requests:rate${w} > 0)`));
  }
  for (const w of ["1h", "6h", "1d"]) recording.push(record(`vetscribe:sli_requests:increase${w}`, `sum(increase(${ELIGIBLE}[${w}]))`));
  recording.push(record("vetscribe:sli_errors:increase1h", `(sum(increase(${BAD_HTTP}[1h])) or vector(0))\n+\n(sum(increase(${BAD_TURNS}[1h])) or vector(0))`));
  for (const l of LATENCY) {
    const selector = `${APP},route!~"${NOT_SLI}|${MODEL_TIME}",method=~"${l.methods}"`;
    for (const w of WINDOWS) {
      recording.push(record(`vetscribe:latency_slow_ratio:rate${w}`,
        `1 - (\n  sum(rate(vet_http_request_duration_seconds_bucket{${selector},le=${l.le}}[${w}]))\n  /\n  (sum(rate(vet_http_request_duration_seconds_count{${selector}}[${w}])) > 0)\n)`, { sli: l.sli }));
    }
    for (const w of ["1h", "6h", "1d"]) {
      recording.push(record(`vetscribe:latency_requests:increase${w}`, `sum(increase(vet_http_request_duration_seconds_count{${selector}}[${w}]))`, { sli: l.sli }));
    }
  }
  // Per-replica process gauge: any replica able to call a provider (spec C8, C9).
  recording.push(record("vetscribe:model_available:max", `max without (instance, pod) (vet_model_available{${APP}})`));

  const alerts = [];
  for (const b of BURNS) {
    const threshold = Number((b.factor * 0.0001).toPrecision(6));
    alerts.push(alert({ name: `VetScribeAvailabilityBurn${b.suffix}`, for: b.for, severity: b.severity, slo: "availability",
      expr: `vetscribe:availability_error_ratio:rate${b.long} > ${threshold}\nand\nvetscribe:availability_error_ratio:rate${b.short} > ${threshold}\nand\nvetscribe:sli_requests:increase${b.long} >= ${b.floor}`,
      summary: `Availability error budget burning ${b.factor}x (${b.long} and ${b.short} windows)`,
      description: `More than ${pct(threshold)} of eligible requests and streamed agent turns failed over ${b.long} and ${b.short} (99.99 % monthly SLO; 4xx excluded).`,
      anchor: "availability-slo-burn" }));
  }
  alerts.push(alert({ name: "VetScribeLowTrafficErrors", for: "5m", severity: "ticket",
    expr: "vetscribe:sli_errors:increase1h >= 3\nand on ()\nvetscribe:sli_requests:increase1h < 100",
    summary: "Errors at low traffic", description: "Three or more failed requests or agent turns in the last hour while traffic is below the burn-rate floor.",
    anchor: "availability-slo-burn" }));
  for (const l of LATENCY) {
    for (const b of BURNS) {
      const threshold = Number((b.factor * l.budget).toPrecision(6));
      alerts.push(alert({ name: `VetScribe${l.alert}Burn${b.suffix}`, for: b.for, severity: b.severity, slo: l.sli,
        expr: `vetscribe:latency_slow_ratio:rate${b.long}{sli="${l.sli}"} > ${threshold}\nand\nvetscribe:latency_slow_ratio:rate${b.short}{sli="${l.sli}"} > ${threshold}\nand\nvetscribe:latency_requests:increase${b.long}{sli="${l.sli}"} >= ${b.floor}`,
        summary: `Latency error budget burning ${b.factor}x: ${l.target}`,
        description: `More than ${pct(threshold)} of requests missed ${l.target} over ${b.long} and ${b.short} (model-time AI routes excluded).`,
        anchor: l.anchor }));
    }
  }
  alerts.push(alert({ name: "VetScribeMetricsAbsent", for: "1m", severity: "page", expr: `absent(up{${APP}} == 1)`,
    summary: "No VetScribe replica is being scraped", description: "No vetscribe target is up, or none is configured. Burn alerts cannot fire without data.",
    anchor: "no-metrics-from-vetscribe" }));
  alerts.push(alert({ name: "VetScribeReplicaScrapeFailing", for: "5m", severity: "ticket", expr: `up{${APP}} == 0`,
    summary: "A VetScribe replica cannot be scraped", description: "One vetscribe target has failed its scrape for 5 minutes.",
    anchor: "no-metrics-from-vetscribe" }));
  alerts.push(alert({ name: "VetScribeSyntheticProbeFailing", for: "1m", severity: "page",
    expr: 'max without (instance, pod) (vet_probe_http_success{job="vetscribe-probe"}) == 0',
    summary: "Synthetic readiness probe failing", description: "Every ops probe has seen the readiness endpoint fail for a minute (HA-01 30-second probe).",
    anchor: "synthetic-readiness-probe-failing" }));
  alerts.push(alert({ name: "VetScribeModelsUnavailable", for: "2m", severity: "page", expr: "vetscribe:model_available:max == 0",
    summary: "Every model provider is unavailable", description: "No replica has a model provider it may call: chat, intake and Ask Rx show the unavailable message.",
    anchor: "model-providers-unavailable" }));
  alerts.push(alert({ name: "VetScribeAgentTurnsFailing", for: "5m", severity: "ticket",
    expr: `sum(increase(${BAD_TURNS}[15m])) >= 3\nand\n(\n  sum(rate(${BAD_TURNS}[15m]))\n  /\n  sum(rate(vet_agent_turns_total{${APP},outcome!="tool_limit"}[15m]))\n) > 0.01`,
    summary: "Streamed agent turns are failing", description: "More than 1 % of chat and intake turns (and at least 3) failed in 15 minutes, though their HTTP status was 200 (tool-limit stops excluded).",
    anchor: "model-providers-unavailable" }));

  return `# #188 OBS-03 SLO rules. GENERATED by scripts/generate-slo-rules.js: edit that file, then run it.
# Targets: HA-01 ADR (99.99 % monthly availability; reads p95 < 300 ms; saves and approvals p95 < 500 ms, p99 < 1 s).
# Inputs: the OBS-01 scrape (job "vetscribe") and the ops probe (job "vetscribe-probe"). Thresholds, scope and
# installation: docs/devops/slo-alerts.md. What to do: docs/devops/on-call-runbook.md.
groups:
  - name: vetscribe-slo-recording
    rules:
${recording.join("\n")}
  - name: vetscribe-slo-alerts
    rules:
${alerts.join("\n")}
`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = path.join(ROOT, SLO_RULES_FILE);
  const text = generateSloRules();
  if (process.argv.includes("--check")) {
    const current = await readFile(file, "utf8").catch(() => "");
    if (current !== text) { console.error(`${SLO_RULES_FILE} is out of date: run node scripts/generate-slo-rules.js`); process.exit(1); }
  } else {
    await writeFile(file, text);
    console.log(`wrote ${SLO_RULES_FILE}`);
  }
}
