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
// This deployment wires NO external transport. Requests for an unsupported channel are recorded as
// denied intents and nothing is reported as sent. createSyntheticTransport is a deterministic,
// in-process transport for tests and drills only; it contacts nobody.
import { METADATA_CHANNELS, boundedScope, isToken, normalizeActor } from "./auditEvents.js";
import { WorkflowAuditUnavailable } from "./workflowAudit.js";

export const DELIVERY_ACTIONS = Object.freeze({ intent: "delivery.intent", attempt: "delivery.attempt", outcome: "delivery.outcome" });
const MAX_ATTEMPTS = 20;
const MAX_RECIPIENTS = 100;

// Explicit inventory: none of these external providers exists in this deployment.
export const UNSUPPORTED_DELIVERY_PROVIDERS = Object.freeze([
  Object.freeze({ channel: "email", provider: "smtp-or-email-api", supported: false, reason: "No SMTP relay or email API is configured; the send-email skill is removed from agent sessions." }),
  Object.freeze({ channel: "sms", provider: "sms-gateway", supported: false, reason: "No SMS gateway is configured." }),
  Object.freeze({ channel: "fax", provider: "fax-gateway", supported: false, reason: "No fax gateway is configured." }),
  Object.freeze({ channel: "web", provider: "outbound-http", supported: false, reason: "No outbound web tool is wired; the web-fetch skill is removed from agent sessions." }),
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

export function createDeliveryOutbox({ dataStore, actor, transports = {}, diagnostics = () => {} }) {
  const principal = normalizeActor(actor);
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

  async function history(operationId) {
    const attempts = [];
    const outcomes = [];
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const events = await dataStore.listAuditEvents({ requestId: attemptId(operationId, attempt), limit: 10 });
      const started = events.find((event) => event.action === DELIVERY_ACTIONS.attempt);
      if (!started) break;
      attempts.push({ attempt, event: started });
      const outcome = events.find((event) => event.action === DELIVERY_ACTIONS.outcome);
      if (outcome) outcomes.push({ attempt, delivery: outcome.metadata.delivery, deliveredIds: outcome.scope?.recordIds ?? [] });
    }
    return { attempts, outcomes };
  }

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
    // The intent is durable BEFORE any side effect; reusing an operationId for other recipients conflicts.
    const intent = await append({
      action: DELIVERY_ACTIONS.intent, outcome: "success", actor: principal, ...links, target, requestId: operationId,
      ...(causationId ? { causationId } : {}), scope: boundedScope(recipientIds), metadata: { channel, source: "system" },
    });
    if (inFlight.has(operationId)) return { status: "unknown", delivered: [], remaining: [...recipientIds] };
    inFlight.add(operationId);
    try {
      const { attempts, outcomes } = await history(operationId);
      const plan = planDelivery({ intent: { recipientIds }, attempts, outcomes });
      // Done already, or an earlier attempt has no outcome yet and must be resolved by recovery first.
      if (plan.status === "delivered" || plan.openAttempts.length) return { status: plan.status, delivered: plan.delivered, remaining: plan.remaining };
      if (plan.nextAttempt > MAX_ATTEMPTS) return { status: plan.status, delivered: plan.delivered, remaining: plan.remaining };
      const attempt = plan.nextAttempt;
      const requestId = attemptId(operationId, attempt);
      await append({
        action: DELIVERY_ACTIONS.attempt, outcome: "success", actor: principal, ...links, target, requestId, causationId: intent.eventId,
        scope: boundedScope(plan.remaining), metadata: { channel, attempt, source: "system" },
      });
      const sent = [];
      let failed = 0;
      for (const recipientId of plan.remaining) {
        try {
          await transport.send({ key: `${operationId}:${recipientId}`, operationId, recipientId, attempt });
          sent.push(recipientId);
        } catch {
          failed += 1;
        }
      }
      const delivered = recipientIds.filter((id) => plan.delivered.includes(id) || sent.includes(id));
      const remaining = recipientIds.filter((id) => !delivered.includes(id));
      const status = remaining.length === 0 ? "delivered" : delivered.length ? "partial" : "failed";
      await append({
        action: DELIVERY_ACTIONS.outcome, outcome: status === "delivered" ? "success" : "failure", actor: principal, ...links, target,
        requestId, causationId: intent.eventId, scope: boundedScope(sent),
        metadata: { channel, attempt, delivery: status, deliveredCount: sent.length, failedCount: failed, source: "system", ...(failed ? { reason: "transport_error" } : {}) },
      });
      return { status, delivered, remaining };
    } finally {
      inFlight.delete(operationId);
    }
  }

  // After a restart: every attempt without an outcome becomes an explicit UNKNOWN outcome.
  async function recoverUnknown({ actor: recoveryActor = principal } = {}) {
    const recovery = normalizeActor(recoveryActor);
    const outcomes = new Set();
    let cursor = 0;
    for (;;) {
      const page = await dataStore.listAuditEvents({ afterSequence: cursor, limit: 1000, action: DELIVERY_ACTIONS.outcome });
      for (const event of page) outcomes.add(event.requestId);
      if (page.length === 0) break;
      cursor = page.at(-1).sequence;
    }
    let recovered = 0;
    cursor = 0;
    for (;;) {
      const page = await dataStore.listAuditEvents({ afterSequence: cursor, limit: 1000, action: DELIVERY_ACTIONS.attempt });
      for (const event of page) {
        if (outcomes.has(event.requestId) || inFlight.has(event.target?.id)) continue;
        try {
          await dataStore.appendAuditEvent({
            action: DELIVERY_ACTIONS.outcome, outcome: "failure", actor: recovery,
            ...(event.initiator ? { initiator: event.initiator } : {}), ...(event.runId ? { runId: event.runId } : {}),
            target: event.target, requestId: event.requestId, causationId: event.causationId,
            metadata: { channel: event.metadata.channel, attempt: event.metadata.attempt, delivery: "unknown", reason: "unknown_outcome", source: "recovery" },
          });
          recovered += 1;
        } catch (error) {
          if (error?.code !== "REQUEST_CONFLICT") throw error;
        }
      }
      if (page.length === 0) break;
      cursor = page.at(-1).sequence;
    }
    return recovered;
  }

  return { deliver, recoverUnknown, history };
}
