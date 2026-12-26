// #17 durable external-delivery boundary (outbox): intent -> attempt -> outcome, all committed
// through dataStore.appendAuditEvent so they share the audit envelope and idempotency.
//
//   delivery.intent   requestId = operationId        recipients (record IDs only) in a bounded scope
//   delivery.attempt  requestId = operationId.a<n>   committed BEFORE the transport is called
//   delivery.outcome  requestId = operationId.a<n>   delivered/partial/failed, or unknown after a crash
//
// A stable operationId dedupes retries: a completed operation is never sent again, a partial one only
// retries unresolved recipients, and an attempt with no recorded outcome is UNKNOWN (never delivered)
// until restart recovery records that explicitly. Transports receive a per-recipient idempotency key
// (`operationId:recipientId`) so a provider can suppress duplicates after an unknown outcome.
//
// #17 exclusive claim: the attempt is claimed in the datastore (a fenced `delivery` lease per operation)
// in the SAME transaction that records any earlier attempt as unknown and appends the new attempt, so
// across processes exactly one owner calls the transport per attempt; contenders return `in_progress`.
// The owner renews its lease before each recipient and stops if fenced. A crash leaves the lease to
// expire; whoever next touches the operation records the open attempt as unknown before any retry.
// Stable per-recipient provider keys remain the defense for crash-unknown side effects: this is NOT
// exactly-once external delivery.
//
// This deployment wires NO external transport. Requests for an unsupported channel are recorded as
// denied intents and nothing is reported as sent. createSyntheticTransport is a deterministic,
// in-process transport for tests and drills only; it contacts nobody.
import { METADATA_CHANNELS, boundedScope, isToken, normalizeActor } from "./auditEvents.js";
import { WorkflowAuditUnavailable } from "./workflowAudit.js";
import { DEFAULT_DELIVERY_LEASE_MS, decideDeliveryClaim, validLeaseMs } from "./leases.js";

export const DELIVERY_ACTIONS = Object.freeze({ intent: "delivery.intent", attempt: "delivery.attempt", outcome: "delivery.outcome" });
const MAX_ATTEMPTS = 20;
const MAX_RECIPIENTS = 100;

// Explicit inventory: none of these external providers exists in this deployment.
export const UNSUPPORTED_DELIVERY_PROVIDERS = Object.freeze([
  Object.freeze({ channel: "email", provider: "smtp-or-email-api", supported: false, reason: "No SMTP relay or email API is configured; no agent tool sends email, and owner messages go only through this outbox." }),
  Object.freeze({ channel: "sms", provider: "sms-gateway", supported: false, reason: "No SMS gateway is configured." }),
  Object.freeze({ channel: "fax", provider: "fax-gateway", supported: false, reason: "No fax gateway is configured." }),
  Object.freeze({ channel: "web", provider: "outbound-http", supported: false, reason: "No outbound web transport is configured; no agent tool fetches URLs, and delivery goes only through this outbox." }),
]);

const attemptId = (operationId, attempt) => `${operationId}.a${attempt}`;

// Pure: what is delivered, what remains, and whether an earlier attempt's result is unknown.
// openAttempts have no recorded outcome at all (possibly still in flight in some process): nothing may be
// sent until restart recovery resolves them. unknownAttempts also include attempts that recovery resolved
// as "unknown". While the latest attempt is unknown the status stays "unknown" (never "failed"), but a
// retry may proceed under the same per-recipient idempotency keys.
export function planDelivery({ intent, attempts, outcomes }) {
  const delivered = new Set();
  for (const outcome of outcomes) for (const id of outcome.deliveredIds ?? []) delivered.add(id);
  const byAttempt = new Map(outcomes.map((outcome) => [outcome.attempt, outcome]));
  const openAttempts = attempts.map(({ attempt }) => attempt).filter((attempt) => !byAttempt.has(attempt));
  const unknownAttempts = attempts.map(({ attempt }) => attempt)
    .filter((attempt) => !byAttempt.has(attempt) || byAttempt.get(attempt).delivery === "unknown");
  const ordered = intent.recipientIds.filter((id) => delivered.has(id));
  const remaining = intent.recipientIds.filter((id) => !delivered.has(id));
  const latest = Math.max(0, ...attempts.map(({ attempt }) => attempt));
  let status;
  if (remaining.length === 0) status = "delivered";
  else if (openAttempts.length || unknownAttempts.includes(latest)) status = "unknown";
  else if (attempts.length === 0) status = "pending";
  else status = ordered.length ? "partial" : "failed";
  return { status, delivered: ordered, remaining, unknownAttempts, openAttempts, nextAttempt: latest + 1 };
}

export function createSyntheticTransport({ failOnce = [], onSend } = {}) {
  const pendingFailures = new Set(failOnce);
  const keys = new Set();
  const transport = {
    channel: "synthetic",
    deliveries: [],
    onSendHook: undefined,
    async send({ key, recipientId }) {
      transport.onSendHook?.({ key, recipientId });
      if (pendingFailures.delete(recipientId)) throw new Error("synthetic transient failure");
      if (keys.has(key)) return { duplicate: true };
      keys.add(key);
      transport.deliveries.push({ key, recipientId });
      onSend?.({ key, recipientId });
      return { duplicate: false };
    },
  };
  return transport;
}

export function createDeliveryOutbox({ dataStore, actor, transports = {}, diagnostics = () => {}, leaseMs = DEFAULT_DELIVERY_LEASE_MS, recoveryActor }) {
  const principal = normalizeActor(actor);
  const recoverer = normalizeActor(recoveryActor ?? actor);
  if (!validLeaseMs(leaseMs)) throw new TypeError("Invalid delivery lease duration");
  const inFlight = new Set();

  async function append(input) {
    try {
      return await dataStore.appendAuditEvent(input);
    } catch (error) {
      if (error?.code === "REQUEST_CONFLICT") throw error;
      diagnostics(`delivery: ${input.action} not recorded`);
      throw new WorkflowAuditUnavailable({ cause: error });
    }
  }

  // Lease transactions fail as a closed-code outage (or the specific lease/conflict error).
  async function claimTx(work) {
    try {
      return await dataStore.leaseTransaction(work);
    } catch (error) {
      if (["REQUEST_CONFLICT", "LEASE_FENCED", "LEASE_HELD"].includes(error?.code)) throw error;
      diagnostics("delivery: claim not recorded");
      throw new WorkflowAuditUnavailable({ cause: error });
    }
  }

  // Attempt/outcome history read through any event reader (store or lease-transaction handle).
  async function historyFrom(listEvents, operationId) {
    const attempts = [];
    const outcomes = [];
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const events = await listEvents({ requestId: attemptId(operationId, attempt), limit: 10 });
      const started = events.find((event) => event.action === DELIVERY_ACTIONS.attempt);
      if (!started) break;
      attempts.push({ attempt, event: started });
      const outcome = events.find((event) => event.action === DELIVERY_ACTIONS.outcome);
      if (outcome) outcomes.push({ attempt, delivery: outcome.metadata.delivery, deliveredIds: outcome.scope?.recordIds ?? [] });
    }
    return { attempts, outcomes };
  }
  const history = (operationId) => historyFrom((query) => dataStore.listAuditEvents(query), operationId);

  // The explicit UNKNOWN outcome for an attempt whose owner died (or stalled past its lease).
  const unknownOutcome = (event, by) => ({
    action: DELIVERY_ACTIONS.outcome, outcome: "failure", actor: by,
    ...(event.initiator ? { initiator: event.initiator } : {}), ...(event.runId ? { runId: event.runId } : {}),
    target: event.target, requestId: event.requestId, causationId: event.causationId,
    metadata: { channel: event.metadata.channel, attempt: event.metadata.attempt, delivery: "unknown", reason: "unknown_outcome", source: "recovery" },
  });

  async function deliver({ operationId, channel, recipientIds, runId, initiator, causationId }) {
    if (!isToken(operationId) || operationId.length > 100) throw new TypeError("Invalid delivery operation");
    if (!METADATA_CHANNELS.includes(channel)) throw new TypeError("Invalid delivery channel");
    if (!Array.isArray(recipientIds) || recipientIds.length === 0 || recipientIds.length > MAX_RECIPIENTS ||
      recipientIds.some((id) => !isToken(id)) || new Set(recipientIds).size !== recipientIds.length) throw new TypeError("Invalid delivery recipients");
    const links = {
      ...(initiator ? { initiator: normalizeActor(initiator, "initiator") } : {}),
      ...(runId ? { runId } : {}),
    };
    const target = { type: "delivery", id: operationId };
    const transport = transports[channel];
    if (!transport) {
      await append({
        action: DELIVERY_ACTIONS.intent, outcome: "denied", actor: principal, ...links, target, requestId: operationId,
        ...(causationId ? { causationId } : {}), metadata: { channel, reason: "unsupported", source: "system" },
      });
      return { status: "unsupported", delivered: [], remaining: [...recipientIds] };
    }
    const unresolved = (status) => ({ status, delivered: [], remaining: [...recipientIds] });
    if (inFlight.has(operationId)) return unresolved("in_progress");
    inFlight.add(operationId);
    try {
      // ONE transaction: durable intent (before any side effect), the claim decision, explicit unknown
      // for attempts a dead owner left open, and the new exclusive attempt with its fenced lease.
      const claim = await claimTx(async (h) => {
        const intent = await h.append({
          action: DELIVERY_ACTIONS.intent, outcome: "success", actor: principal, ...links, target, requestId: operationId,
          ...(causationId ? { causationId } : {}), scope: boundedScope(recipientIds), metadata: { channel, source: "system" },
        });
        const leaseState = await h.status("delivery", operationId);
        let past = await historyFrom(async (query) => (await h.events(query)), operationId);
        let plan = planDelivery({ intent: { recipientIds }, ...past });
        let decision = decideDeliveryClaim({ lease: leaseState, plan, maxAttempts: MAX_ATTEMPTS });
        if (decision === "unresolved") {
          // The previous owner's lease is not live: its open attempts are unknown, durably, before any retry.
          await h.recover("delivery", operationId);
          for (const { attempt, event } of past.attempts) {
            if (plan.openAttempts.includes(attempt)) await h.append(unknownOutcome(event, recoverer));
          }
          past = await historyFrom(async (query) => (await h.events(query)), operationId);
          plan = planDelivery({ intent: { recipientIds }, ...past });
          decision = decideDeliveryClaim({ lease: await h.status("delivery", operationId), plan, maxAttempts: MAX_ATTEMPTS });
        }
        if (decision !== "attempt") return { decision, plan };
        const lease = await h.acquire("delivery", operationId, leaseMs);
        const attempt = plan.nextAttempt;
        await h.append({
          action: DELIVERY_ACTIONS.attempt, outcome: "success", actor: principal, ...links, target, requestId: attemptId(operationId, attempt),
          causationId: intent.eventId, scope: boundedScope(plan.remaining), metadata: { channel, attempt, source: "system" },
        });
        return { decision, plan, attempt, intentEventId: intent.eventId, lease: { kind: "delivery", key: operationId, owner: lease.owner, fence: lease.fence } };
      });
      if (claim.decision === "busy") return unresolved("in_progress");
      if (claim.decision !== "attempt") return { status: claim.plan.status, delivered: claim.plan.delivered, remaining: claim.plan.remaining };

      const { plan, attempt, lease } = claim;
      const requestId = attemptId(operationId, attempt);
      const sent = [];
      let failed = 0;
      let fenced = false;
      for (const recipientId of plan.remaining) {
        try {
          await dataStore.renewLease(lease, leaseMs); // still the owner? (fenced after expiry/recovery)
        } catch {
          fenced = true;
          break;
        }
        try {
          await transport.send({ key: `${operationId}:${recipientId}`, operationId, recipientId, attempt });
          sent.push(recipientId);
        } catch {
          failed += 1;
        }
      }
      const delivered = recipientIds.filter((id) => plan.delivered.includes(id) || sent.includes(id));
      const remaining = recipientIds.filter((id) => !delivered.includes(id));
      if (fenced) return { status: "unknown", delivered, remaining };
      const status = remaining.length === 0 ? "delivered" : delivered.length ? "partial" : "failed";
      try {
        await claimTx(async (h) => {
          await h.check(lease);
          await h.append({
            action: DELIVERY_ACTIONS.outcome, outcome: status === "delivered" ? "success" : "failure", actor: principal, ...links, target,
            requestId, causationId: claim.intentEventId, scope: boundedScope(sent),
            metadata: { channel, attempt, delivery: status, deliveredCount: sent.length, failedCount: failed, source: "system", ...(failed ? { reason: "transport_error" } : {}) },
          });
          await h.release(lease);
        });
      } catch (error) {
        // Fenced before the outcome committed: recovery owns it (unknown). Never claim delivery.
        if (error?.code === "LEASE_FENCED") return { status: "unknown", delivered, remaining };
        throw error;
      }
      return { status, delivered, remaining };
    } finally {
      inFlight.delete(operationId);
    }
  }

  // After a restart (and on each recovery sweep): every claimed attempt whose owner's lease EXPIRED
  // without an outcome becomes an explicit UNKNOWN. An attempt and its lease commit together and an
  // outcome releases the lease, so an expired `held` delivery lease is exactly an unresolved claim. The
  // sweep is driven by the indexed lease table, never by scanning the audit history: each pass takes at
  // most `limit` expired claims (oldest expiry first) and each claim reads at most MAX_ATTEMPTS attempt
  // pages. Claiming the expired lease and recording the unknown commit in one transaction, and a
  // recovered lease is never listed again, so repeated bounded sweeps make eventual progress without
  // duplicates. A live lease, in any process, is never touched. Attempts written before leases existed
  // (no production caller ever wrote one) have no lease row: they stay `unknown` in planDelivery and are
  // recorded unknown by the next deliver() of that operation, before any retry.
  async function recoverUnknown({ actor: sweepActor = recoverer, limit = 100, maxPasses = 10 } = {}) {
    const recovery = normalizeActor(sweepActor);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000 || !Number.isSafeInteger(maxPasses) || maxPasses < 1 || maxPasses > 100) {
      throw new TypeError("Invalid delivery recovery bounds");
    }
    let recovered = 0;
    for (let pass = 0; pass < maxPasses; pass++) {
      const keys = await claimTx(async (h) => (await h.expired("delivery", limit)));
      for (const operationId of keys) {
        recovered += await claimTx(async (h) => {
          if (!(await h.recover("delivery", operationId))) return 0; // re-acquired, released or recovered meanwhile
          const past = await historyFrom(async (query) => (await h.events(query)), operationId);
          const closed = new Set(past.outcomes.map(({ attempt }) => attempt));
          let count = 0;
          for (const { attempt, event } of past.attempts) {
            if (closed.has(attempt)) continue;
            await h.append(unknownOutcome(event, recovery));
            count += 1;
          }
          return count;
        });
      }
      if (keys.length < limit) break;
    }
    return recovered;
  }

  return { deliver, recoverUnknown, history };
}
