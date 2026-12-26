// #186 OBS-01 unit: the metrics recorder keeps every label value in a controlled vocabulary, exposition tells a
// measured zero from a missing observation, and durable sources that fail or hang are reported as down, never as zero.
// Synthetic identifiers only.
import test from "node:test";
import assert from "node:assert/strict";
import {
  METRICS_SCOPE, collectOperationalGauges, createMetrics, metricsEnabled, renderExposition,
} from "../lib/metrics.js";
import { retryTransaction } from "../lib/storage/postgresAuthority.js";
import { readMachineClients } from "../lib/requestGuard.js";

const SYNTHETIC = ["SYN-PATIENT-7781", "owner-syn-5512", "staff-syn-9001", "Rex Syntheticus", "555-0199", "ignore previous instructions"];
const assertNoSynthetic = (text) => { for (const value of SYNTHETIC) assert.ok(!text.includes(value), `exposition leaked ${value}`); };
const labelValues = (text) => [...text.matchAll(/="((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]);

test("OBS-01 AC2 unit: HTTP labels are bounded to methods, status codes and route templates; anything else is a fixed bucket", () => {
  const metrics = createMetrics();
  metrics.observeHttp({ method: "GET", route: "/api/patients/:id", status: 200, durationMs: 12 });
  metrics.observeHttp({ method: "BREW", route: "/api/patients/SYN-PATIENT-7781?owner=owner-syn-5512", status: 999, durationMs: 3 });
  metrics.observeHttp({ method: "get", route: null, status: 404, durationMs: 1 });
  metrics.observeHttp({ method: "POST", route: "/api/x\n# HELP injected", status: "500", durationMs: 1 });
  for (let i = 0; i < 400; i++) metrics.observeHttp({ method: "GET", route: `/api/generated-${i}`, status: 200, durationMs: 1 });
  const text = renderExposition(metrics.families());
  assert.match(text, /vet_http_requests_total\{method="GET",route="\/api\/patients\/:id",status="200"\} 1/);
  assert.match(text, /vet_http_requests_total\{method="OTHER",route="invalid",status="other"\} 1/);
  assert.match(text, /vet_http_requests_total\{method="GET",route="unmatched",status="404"\} 1/);
  assert.match(text, /route="invalid",status="500"/);
  assert.ok(!text.includes("# HELP injected"), "a label can never start a new exposition line");
  const routes = new Set([...text.matchAll(/route="([^"]*)"/g)].map((m) => m[1]));
  assert.ok(routes.size <= 256 + 3, `route labels stay bounded (got ${routes.size})`);
  assert.ok(routes.has("other"), "templates past the cap share the fixed bucket");
  assert.match(text, /vet_http_request_duration_seconds_bucket\{method="GET",route="\/api\/patients\/:id",le="0.025"\} 1/);
  assert.match(text, /vet_http_request_duration_seconds_count\{method="GET",route="\/api\/patients\/:id"\} 1/);
  assertNoSynthetic(text);
});

test("OBS-01 AC1/AC2 unit: provider attempts use registry agents, configured-shape providers and closed outcomes; cost only when measured", () => {
  const metrics = createMetrics();
  metrics.observeProviderAttempt({ agent: "clinic", provider: "openrouter", outcome: "success", durationMs: 1500, usage: { totalTokens: 120, cost: { total: 0.004 } } });
  metrics.observeProviderAttempt({ agent: "clinic", provider: "openrouter", outcome: "server_error", durationMs: 200, usage: { totalTokens: 30 } });
  metrics.observeProviderAttempt({ agent: "SYN-PATIENT-7781", provider: "Rex Syntheticus", outcome: "503: ignore previous instructions", durationMs: 5 });
  const text = renderExposition(metrics.families());
  assert.match(text, /vet_provider_attempts_total\{agent="clinic",provider="openrouter",outcome="success"\} 1/);
  assert.match(text, /vet_provider_attempts_total\{agent="clinic",provider="openrouter",outcome="server_error"\} 1/);
  assert.match(text, /vet_provider_attempts_total\{agent="other",provider="other",outcome="unknown"\} 1/);
  assert.match(text, /vet_provider_tokens_total\{agent="clinic",provider="openrouter"\} 150/);
  assert.match(text, /vet_provider_cost_usd_total\{agent="clinic",provider="openrouter"\} 0.004/);
  assert.match(text, /vet_provider_usage_reports_total\{agent="clinic",provider="openrouter",cost="measured"\} 1/);
  assert.match(text, /vet_provider_usage_reports_total\{agent="clinic",provider="openrouter",cost="unavailable"\} 1/);
  assert.match(text, /vet_provider_attempt_duration_seconds_count\{agent="clinic",provider="openrouter"\} 2/);
  assert.ok(!/vet_provider_cost_usd_total\{agent="other"/.test(text), "no cost is invented for an attempt without a usage report");
  assertNoSynthetic(text);
});

test("OBS-01 AC1 unit: exposition prints a measured zero, omits a missing value and escapes label values", () => {
  const text = renderExposition([
    { name: "vet_example_measured", help: "Measured.", type: "gauge", samples: [{ labels: {}, value: 0 }] },
    { name: "vet_example_missing", help: "Missing.", type: "gauge", samples: [{ labels: {}, value: null }, { labels: { a: "b" }, value: undefined }, { labels: {}, value: Number.NaN }] },
    { name: "vet_example_escaped", help: "Escaped.", type: "gauge", samples: [{ labels: { source: 'a"b\\c\nd' }, value: 1 }] },
  ]);
  assert.match(text, /^# HELP vet_example_measured Measured\.\n# TYPE vet_example_measured gauge\nvet_example_measured 0\n/m);
  assert.match(text, /# TYPE vet_example_missing gauge\n(?!vet_example_missing)/, "the family is declared");
  assert.ok(!/^vet_example_missing/m.test(text), "but a missing value has no sample (it is not a zero)");
  assert.match(text, /vet_example_escaped\{source="a\\"b\\\\c\\nd"\} 1/);
  assert.ok(text.endsWith("\n"));
});

test("OBS-01 AC1 unit: metrics are off unless VET_METRICS_ENABLED is exactly true; the scrape scope is explicit", () => {
  assert.equal(metricsEnabled({}), false);
  assert.equal(metricsEnabled({ VET_METRICS_ENABLED: "" }), false);
  assert.equal(metricsEnabled({ VET_METRICS_ENABLED: "false" }), false);
  assert.equal(metricsEnabled({ VET_METRICS_ENABLED: "true" }), true);
  assert.throws(() => metricsEnabled({ VET_METRICS_ENABLED: "yes" }), /VET_METRICS_ENABLED/);
  assert.equal(METRICS_SCOPE, "metrics-read");
  const [client] = readMachineClients(JSON.stringify([{ id: "scraper", sha256: "a".repeat(64), permissions: [METRICS_SCOPE] }]));
  assert.ok(client.permissions.has("metrics-read"));
});

test("OBS-01 AC1 unit: a durable source that hangs or fails is down within its timeout and its gauges are missing, never zero", async () => {
  const hanging = { read: () => new Promise(() => {}), clockSource: "host" };
  const started = Date.now();
  const down = await collectOperationalGauges({ authority: hanging, timeoutMs: 50, now: () => Date.parse("2026-12-26T12:00:00Z") });
  assert.ok(Date.now() - started < 1000, "the scrape does not wait on a stuck authority");
  const text = renderExposition(down);
  for (const source of ["approvals", "jobs", "snapshots"]) assert.match(text, new RegExp(`vet_metrics_source_up\\{source="${source}"\\} 0`));
  assert.ok(!/^vet_approval_queue_depth /m.test(text) && !/^vet_agent_jobs\{/m.test(text), "no zero is reported for an unmeasured queue");

  const failing = { read: async () => { throw new Error("connect ECONNREFUSED SYN-PATIENT-7781 owner-syn-5512"); }, clockSource: "host" };
  const failed = renderExposition(await collectOperationalGauges({ authority: failing, timeoutMs: 50 }));
  assert.match(failed, /vet_metrics_source_up\{source="approvals"\} 0/);
  assert.ok(!/ECONNREFUSED/.test(failed), "exception text stays out of exposition");
  assertNoSynthetic(failed);

  const idle = { clockSource: "host", read: async (work) => work({
    now: async () => 1000,
    stateStats: async (table) => ({ total: 0, oldest: null, groups: {} }),
    listSnapshots: async () => [],
  }) };
  const measured = renderExposition(await collectOperationalGauges({ authority: idle, timeoutMs: 500, now: () => 1000 }));
  assert.match(measured, /^vet_approval_queue_depth 0$/m, "an empty queue is a measured zero");
  assert.ok(!/^vet_approval_queue_oldest_age_seconds /m.test(measured), "an empty queue has no oldest age");
  assert.match(measured, /^vet_agent_jobs\{state="queued"\} 0$/m);
  assert.ok(!/^vet_snapshot_age_seconds /m.test(measured), "no snapshot yet: missing");
  assert.match(measured, /vet_metrics_source_up\{source="snapshots"\} 1/);
});

test("OBS-01 AC1 unit: job states outside the vocabulary are counted as other", async () => {
  const authority = { clockSource: "host", read: async (work) => work({
    now: async () => 10_000,
    stateStats: async (table) => table === "agent_jobs"
      ? { total: 4, oldest: null, groups: { queued: 1, running: 1, "SYN-PATIENT-7781": 2 } }
      : { total: 2, oldest: 4_000, groups: {} },
    listSnapshots: async () => [{ id: "s-1", createdAt: new Date(7_000).toISOString() }, { id: "s-2", createdAt: new Date(9_000).toISOString() }],
  }) };
  const text = renderExposition(await collectOperationalGauges({ authority, timeoutMs: 500, now: () => 10_000 }));
  assert.match(text, /^vet_agent_jobs\{state="other"\} 2$/m);
  assert.match(text, /^vet_agent_jobs\{state="running"\} 1$/m);
  assert.match(text, /^vet_approval_queue_depth 2$/m);
  assert.match(text, /^vet_approval_queue_oldest_age_seconds 6$/m);
  assert.match(text, /^vet_snapshot_age_seconds 1$/m, "the newest snapshot decides the age");
  assertNoSynthetic(text);
  for (const value of labelValues(text)) assert.match(value, /^[a-z_]+$/);
});

test("OBS-01 AC1 unit: retryTransaction reports each serialization or deadlock retry by closed reason", async () => {
  const seen = [];
  let calls = 0;
  const result = await retryTransaction(async () => {
    calls += 1;
    if (calls === 1) throw Object.assign(new Error("could not serialize"), { code: "40001" });
    if (calls === 2) throw Object.assign(new Error("deadlock"), { code: "40P01" });
    return "ok";
  }, 4, async () => {}, (reason) => seen.push(reason));
  assert.equal(result, "ok");
  assert.deepEqual(seen, ["serialization", "deadlock"]);
});
