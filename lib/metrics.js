// #186 OBS-01: operational metrics in the Prometheus text exposition format (0.0.4), served by GET /api/metrics
// (server.js) to a staff administrator or a machine client with the explicit metrics-read scope. See
// docs/devops/metrics.md for setup, the metric list and what a missing value means.
//
// Two kinds of figures:
// - Process counters and histograms, recorded as work happens: HTTP requests by registered route template, and model
//   provider attempts by agent (lib/agents/providerPool.js). They are per process: each replica is scraped on its own.
// - Durable gauges, read at scrape time from the clinic authority with one bounded aggregate per source and a timeout
//   (collectOperationalGauges): approval queue, agent jobs, snapshots, archive backlog; plus the PostgreSQL pool and
//   retry counters and the active catalog's age.
//
// Every label value comes from a controlled vocabulary: route templates (never raw paths or query strings), a fixed
// method and status set, registry agent ids, configured-shape provider ids and closed outcome reasons. Anything else
// is a fixed bucket ("unmatched", "invalid", "other", "unknown"). A value that could not be measured prints no sample
// (only its HELP/TYPE lines); a measured zero prints 0. vet_metrics_source_up says which sources answered.
import { agentRegistry } from "./agents/registry.js";
import { databaseCheckpoints, readCheckpoint } from "./archive/checkpoint.js";
import { archiveHealth } from "./archive/delivery.js";

export const METRICS_SCOPE = "metrics-read";
export const EXPOSITION_CONTENT_TYPE = "text/plain; version=0.0.4; charset=utf-8";
export const DEFAULT_SOURCE_TIMEOUT_MS = 2000;

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const ROUTE_TEMPLATE = /^\/[A-Za-z0-9_\-/:.|*]{0,127}$/;
const MAX_ROUTES = 256;
const PROVIDER_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const MAX_PROVIDERS = 16;
const OUTCOMES = new Set(["success", "timeout", "server_error", "rate_limited", "connection", "validation", "refusal", "error"]);
// #188 OBS-03: streamed agent turns (chat, intake) answer HTTP 200 and report a failure as a stream event, so their
// outcome is counted on its own. The outcomes are runTurn's closed reasons (server.js).
const TURN_SOURCES = new Set(["chat", "intake"]);
const TURN_OUTCOMES = new Set(["success", "provider_unavailable", "tool_limit", "agent_error"]);
export const JOB_STATES = Object.freeze(["queued", "running", "deferred", "drafted", "failed", "skipped"]);
export const METRIC_SOURCES = Object.freeze(["clinic_binding", "database", "approvals", "jobs", "snapshots", "archive", "catalog", "models"]);
// #188 OBS-03: 0.3 is the read latency target (HA-01: reads p95 < 300 ms); 0.5 and 1 are the save p95 and p99 targets.
const HTTP_BUCKETS = Object.freeze([0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.3, 0.5, 1, 2.5, 5, 10]);
const PROVIDER_BUCKETS = Object.freeze([0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300]);

// Off unless exactly "true"; a typo refuses to start rather than silently exposing or hiding metrics.
export function metricsEnabled(env = process.env) {
  const raw = env.VET_METRICS_ENABLED;
  if (raw === undefined || raw === "" || raw === "false") return false;
  if (raw === "true") return true;
  throw new Error("VET_METRICS_ENABLED must be \"true\" or \"false\"");
}

export function sourceTimeoutMs(env = process.env) {
  const raw = env.VET_METRICS_SOURCE_TIMEOUT_MS;
  if (raw === undefined || raw === "") return DEFAULT_SOURCE_TIMEOUT_MS;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 50 || value > 30_000) throw new Error("VET_METRICS_SOURCE_TIMEOUT_MS must be a whole number of ms between 50 and 30000");
  return value;
}

// --- label vocabularies ---
const methodLabel = (method) => {
  const upper = typeof method === "string" ? method.toUpperCase() : "";
  return METHODS.has(upper) ? upper : "OTHER";
};
const statusLabel = (status) => {
  const code = typeof status === "string" && /^\d{3}$/.test(status) ? Number(status) : status;
  return Number.isInteger(code) && code >= 100 && code <= 599 ? String(code) : "other";
};
const agentLabel = (agent) => (typeof agent === "string" && agentRegistry.ids.includes(agent) ? agent : "other");
const outcomeLabel = (outcome) => (OUTCOMES.has(outcome) ? outcome : "unknown");
const finite = (value) => typeof value === "number" && Number.isFinite(value);

// A bounded label: the first `max` accepted values keep their own series, later ones share "other".
function boundedVocabulary(max, accept, invalid = "other") {
  const seen = new Set();
  return (value) => {
    if (!accept(value)) return invalid;
    if (seen.has(value)) return value;
    if (seen.size >= max) return "other";
    seen.add(value);
    return value;
  };
}

// --- primitive series ---
const keyOf = (labels) => JSON.stringify(labels);
function counterFamily(name, help) {
  const series = new Map();
  return {
    inc(labels, by = 1) {
      if (!finite(by) || by < 0) return;
      const key = keyOf(labels);
      const entry = series.get(key) ?? { labels, value: 0 };
      entry.value += by;
      series.set(key, entry);
    },
    family: () => ({ name, help, type: "counter", samples: [...series.values()].map(({ labels, value }) => ({ labels, value })) }),
  };
}
function histogramFamily(name, help, buckets) {
  const series = new Map();
  return {
    observe(labels, seconds) {
      if (!finite(seconds) || seconds < 0) return;
      const key = keyOf(labels);
      const entry = series.get(key) ?? { labels, counts: buckets.map(() => 0), sum: 0, count: 0 };
      buckets.forEach((le, index) => { if (seconds <= le) entry.counts[index] += 1; });
      entry.sum += seconds;
      entry.count += 1;
      series.set(key, entry);
    },
    family: () => ({ name, help, type: "histogram", samples: [...series.values()].flatMap(({ labels, counts, sum, count }) => [
      ...buckets.map((le, index) => ({ suffix: "_bucket", labels: { ...labels, le: String(le) }, value: counts[index] })),
      { suffix: "_bucket", labels: { ...labels, le: "+Inf" }, value: count },
      { suffix: "_sum", labels, value: sum },
      { suffix: "_count", labels, value: count },
    ]) }),
  };
}

// The process recorder. One per process (`metrics` below); tests make their own.
export function createMetrics() {
  const routeLabel = boundedVocabulary(MAX_ROUTES, (route) => typeof route === "string" && ROUTE_TEMPLATE.test(route), "invalid");
  const providerLabel = boundedVocabulary(MAX_PROVIDERS, (provider) => typeof provider === "string" && PROVIDER_ID.test(provider));
  const requests = counterFamily("vet_http_requests_total", "HTTP requests by method, registered route template and status code.");
  const latency = histogramFamily("vet_http_request_duration_seconds", "HTTP request latency by method and registered route template.", HTTP_BUCKETS);
  const attempts = counterFamily("vet_provider_attempts_total", "Model provider attempts by agent, provider and outcome.");
  const attemptLatency = histogramFamily("vet_provider_attempt_duration_seconds", "Model provider attempt latency by agent and provider.", PROVIDER_BUCKETS);
  const tokens = counterFamily("vet_provider_tokens_total", "Tokens the provider reported, by agent and provider.");
  const cost = counterFamily("vet_provider_cost_usd_total", "Cost in USD the provider reported, by agent and provider (measured reports only).");
  const usageReports = counterFamily("vet_provider_usage_reports_total", "Attempts with a usage report, by whether the provider measured a cost.");
  const turns = counterFamily("vet_agent_turns_total", "Streamed agent turns by source and outcome (a failed turn still answers HTTP 200).");
  // Every known series starts at 0, so the first failures after a restart are a visible increase, not a new series.
  for (const source of TURN_SOURCES) for (const outcome of TURN_OUTCOMES) turns.inc({ source, outcome }, 0);

  return {
    // route: the matched Express route template, or null when no route matched (the fixed "unmatched" bucket).
    observeHttp({ method, route, status, durationMs }) {
      const routeValue = route === null || route === undefined ? "unmatched" : routeLabel(route);
      const methodValue = methodLabel(method);
      requests.inc({ method: methodValue, route: routeValue, status: statusLabel(status) });
      latency.observe({ method: methodValue, route: routeValue }, durationMs / 1000);
    },
    // usage: the provider's own report on the assistant message ({ totalTokens, cost: { total } }), when it sent one.
    observeProviderAttempt({ agent, provider, outcome, durationMs, usage }) {
      const labels = { agent: agentLabel(agent), provider: providerLabel(provider) };
      attempts.inc({ ...labels, outcome: outcomeLabel(outcome) });
      attemptLatency.observe(labels, durationMs / 1000);
      if (!usage || typeof usage !== "object") return;
      if (finite(usage.totalTokens)) tokens.inc(labels, usage.totalTokens);
      const measured = finite(usage.cost?.total) && usage.cost.total >= 0;
      if (measured) cost.inc(labels, usage.cost.total);
      usageReports.inc({ ...labels, cost: measured ? "measured" : "unavailable" });
    },
    // #188 OBS-03: one finished streamed agent turn. source: chat or intake; outcome: success or runTurn's reason.
    observeAgentTurn({ source, outcome }) {
      turns.inc({ source: TURN_SOURCES.has(source) ? source : "other", outcome: TURN_OUTCOMES.has(outcome) ? outcome : "other" });
    },
    families: () => [requests, latency, attempts, attemptLatency, tokens, cost, usageReports, turns].map((f) => f.family()),
  };
}

export const metrics = createMetrics();

// #249: the tool anomaly tracker's size and evictions (lib/audit.js trackerStats()). Counts only: no session id is a
// label. Without stats (an audit double) the families print no samples.
export function auditTrackerFamilies(stats) {
  const known = stats && typeof stats === "object" && Number.isFinite(stats.keys);
  return [
    { name: "vet_audit_tracker_keys", help: "Session windows the tool anomaly tracker holds in this process.", type: "gauge",
      samples: known ? [{ labels: {}, value: stats.keys }] : [] },
    { name: "vet_audit_tracker_evictions_total", help: "Tool anomaly tracker windows evicted, by reason (expired, or over the key cap).", type: "counter",
      samples: known ? ["expired", "capacity"].map((reason) => ({ labels: { reason }, value: stats.evictions?.[reason] ?? 0 })) : [] },
  ];
}

// --- exposition ---
const escapeHelp = (text) => String(text).replace(/\\/g, "\\\\").replace(/\n/g, "\\n");
const escapeLabel = (text) => String(text).replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/\n/g, "\\n");
const formatValue = (value) => (value === Infinity ? "+Inf" : value === -Infinity ? "-Inf" : String(value));
const formatLabels = (labels = {}) => {
  const entries = Object.entries(labels);
  return entries.length ? `{${entries.map(([name, value]) => `${name}="${escapeLabel(value)}"`).join(",")}}` : "";
};

// families: [{ name, help, type, samples: [{ labels, value, suffix? }] }]. A null, undefined or NaN value is missing:
// it prints no sample.
export function renderExposition(families) {
  const lines = [];
  for (const { name, help, type, samples = [] } of families) {
    lines.push(`# HELP ${name} ${escapeHelp(help)}`, `# TYPE ${name} ${type}`);
    for (const { labels, value, suffix = "" } of samples) {
      if (typeof value !== "number" || Number.isNaN(value)) continue;
      lines.push(`${name}${suffix}${formatLabels(labels)} ${formatValue(value)}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

// #188 OBS-03: vet_model_available from the provider pool's status(). 1 only while some evaluated provider's breaker is
// closed. An open breaker whose backoff has passed may be tried again, but nothing shows it works until a trial call
// succeeds, so it does not count as available; the gauge returns to 1 when a turn closes a breaker.
export function modelAvailability(status) {
  const providers = Array.isArray(status?.providers) ? status.providers : [];
  return { available: status?.available === true && providers.some((p) => p?.state === "closed" && (p.reason === null || p.reason === undefined)) };
}

// --- durable and process gauges, read at scrape time ---
function within(promise, timeoutMs) {
  let timer;
  return Promise.race([
    Promise.resolve().then(() => promise),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("metrics source timed out")), timeoutMs); timer.unref?.(); }),
  ]).finally(() => clearTimeout(timer));
}

const gauge = (name, help, samples = []) => ({ name, help, type: "gauge", samples });
const counter = (name, help, samples = []) => ({ name, help, type: "counter", samples });
const ageSeconds = (now, at) => (finite(at) ? Math.max(0, Math.round((now - at) / 1000)) : null);

// authority: the clinic storage authority (read, optional metrics(), clockSource). store: the clinic store (archive
// backlog). clinicId: the bound clinic (archive). catalog: () => { ageDays } (throws when no catalog is active).
// Each source has its own transaction and timeout; a failed or slow source is down (source_up 0) and its gauges missing.
// inflight (a Map kept by the caller across scrapes): single flight per durable source. While an earlier scrape's
// query for a source has not settled, later scrapes wait on that same query within their own timeout instead of
// starting another (#237): a slow but healthy source answers every overlapping scrape, and a stuck one (an outage)
// is down for each scrape whose timeout passes, so repeated scrapes add at most one pending query per source. The
// entry is removed when its query settles, and only while it is still that query.
// binding (optional): () => Promise that resolves only when this volume is verified to belong to the configured clinic
// (server.js passes its coalesced ensureClinicBinding). It runs first, under the same single flight and timeout; until it
// succeeds no clinic gauge (approvals, jobs, snapshots, archive, database pool) is read, so a misbound or unverifiable
// volume never reports another clinic's counts. Process counters and the catalog age are still reported.
// models (optional, #188): () => { available } from this process's provider pool (modelAvailability(pool.status())):
// whether any evaluated provider's breaker is closed. Per process, like the breakers; no pool, no sample.
export async function collectOperationalGauges({ authority, store = null, clinicId = null, catalog = null, models = null, timeoutMs = DEFAULT_SOURCE_TIMEOUT_MS, now = Date.now, inflight = new Map(), binding = null } = {}) {
  const up = new Map();
  const at = now();
  const liveAt = async (tx) => (authority?.clockSource === "database" ? await tx.now() : at);
  const read = (work) => authority.read(work);
  const measure = async (source, work) => {
    let query = inflight.get(source);
    if (!query) {
      query = Promise.resolve().then(work);
      inflight.set(source, query);
      const settled = () => { if (inflight.get(source) === query) inflight.delete(source); };
      query.then(settled, settled);
    }
    try { const value = await within(query, timeoutMs); up.set(source, 1); return value; } catch { up.set(source, 0); return null; }
  };
  if (typeof binding === "function") await measure("clinic_binding", binding);
  const verified = typeof binding !== "function" || up.get("clinic_binding") === 1;
  const canRead = verified && typeof authority?.read === "function";
  // A shared query runs the closure of the scrape that started it, so a scrape that may not read the clinic is down
  // for its clinic sources without waiting on (and reporting) a verified scrape's in-flight reads (round 21 V1).
  const clinicRead = (source, work) => (canRead ? measure(source, () => read(work)) : (up.set(source, 0), null));

  const [approvals, jobs, snapshots, archive] = await Promise.all([
    clinicRead("approvals", async (tx) => tx.stateStats("pending_approvals", { now: await liveAt(tx), oldest: "proposedAt" })),
    clinicRead("jobs", async (tx) => tx.stateStats("agent_jobs", { now: await liveAt(tx), groupBy: "status" })),
    clinicRead("snapshots", async (tx) => {
      let newest = null;
      for (const { createdAt } of await tx.listSnapshots()) {
        const time = Date.parse(createdAt);
        if (Number.isFinite(time) && (newest === null || time > newest)) newest = time;
      }
      return { newest };
    }),
    // No bound clinic or no checkpoint yet (no archiver has run): not reported at all.
    clinicId && store && !verified ? (up.set("archive", 0), null) : clinicId && store && canRead ? (async () => {
      let checkpoints;
      try { checkpoints = databaseCheckpoints(authority); } catch { return null; }
      const archive = await measure("archive", async () => {
        if (!(await readCheckpoint(checkpoints, clinicId))) return null;
        const health = await archiveHealth({ store, checkpointDir: checkpoints, clinicId, now: at });
        if (health.status === "source_unavailable") throw new Error("archive source unavailable");
        return health;
      });
      // No checkpoint yet (no archiver has run): the source is not reported at all.
      if (archive === null && up.get("archive") === 1) up.delete("archive");
      return archive;
    })() : null,
  ]);

  let database = null;
  if (typeof authority?.metrics === "function") database = verified ? await measure("database", () => authority.metrics()) : (up.set("database", 0), null);
  let catalogAge = null;
  if (typeof catalog === "function") catalogAge = await measure("catalog", () => catalog());
  let modelStatus = null;
  if (typeof models === "function") modelStatus = await measure("models", () => models());

  const jobSamples = jobs ? (() => {
    const counts = Object.fromEntries([...JOB_STATES, "other"].map((state) => [state, 0]));
    for (const [state, count] of Object.entries(jobs.groups ?? {})) counts[JOB_STATES.includes(state) ? state : "other"] += Number(count) || 0;
    return Object.entries(counts).map(([state, value]) => ({ labels: { state }, value }));
  })() : [];
  const pool = database?.pool;
  const retries = database?.retries;

  return [
    gauge("vet_db_pool_connections", "PostgreSQL pool connections by state (PostgreSQL only).",
      pool ? ["total", "idle", "waiting", "max"].map((state) => ({ labels: { state }, value: finite(pool[state]) ? pool[state] : null })) : []),
    counter("vet_db_transaction_retries_total", "PostgreSQL transaction retries after a serialization failure or deadlock (PostgreSQL only).",
      retries ? ["serialization", "deadlock"].map((reason) => ({ labels: { reason }, value: finite(retries[reason]) ? retries[reason] : null })) : []),
    gauge("vet_approval_queue_depth", "Proposals awaiting a staff decision.", approvals ? [{ labels: {}, value: approvals.total }] : []),
    gauge("vet_approval_queue_oldest_age_seconds", "Age of the oldest proposal awaiting a decision (proposals that record when they were made).",
      approvals ? [{ labels: {}, value: ageSeconds(at, approvals.oldest) }] : []),
    gauge("vet_agent_jobs", "Agent draft jobs by state.", jobSamples),
    gauge("vet_archive_backlog_events", "Committed audit events not yet acknowledged by the archive.", archive ? [{ labels: {}, value: archive.pendingEvents }] : []),
    gauge("vet_archive_backlog_oldest_age_seconds", "Age of the oldest audit event not yet archived.",
      archive ? [{ labels: {}, value: finite(archive.oldestPendingAgeMs) ? Math.round(archive.oldestPendingAgeMs / 1000) : null }] : []),
    gauge("vet_rx_catalog_age_days", "Age in days of the active FDA drug catalog's eCFR source.",
      catalogAge ? [{ labels: {}, value: finite(catalogAge.ageDays) ? catalogAge.ageDays : null }] : []),
    gauge("vet_snapshot_age_seconds", "Seconds since the newest clinic snapshot.", snapshots ? [{ labels: {}, value: ageSeconds(at, snapshots.newest) }] : []),
    gauge("vet_model_available", "Whether this process has a model provider it may call now (1) or every provider is down (0).",
      modelStatus ? [{ labels: {}, value: modelStatus.available === true ? 1 : 0 }] : []),
    gauge("vet_metrics_source_up", "Whether a metrics source answered this scrape (0: its gauges are missing, not zero).",
      METRIC_SOURCES.filter((source) => up.has(source)).map((source) => ({ labels: { source }, value: up.get(source) }))),
  ];
}
