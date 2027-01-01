import { isTurnFenced, turnFenceOf } from "./turnLeases.js";
import { defaultScheduleOf, localApprovalAllowed, needsPrescriberSignOff, prescriberRequirement } from "./prescriberGate.js";
import { embeddedMode } from "./startupChecks.js";
import { LOCAL_APPROVER } from "./controlledSubstances.js";
import { createVeterinarianRoster, validateRosterStaffLinks } from "./veterinarians.js";
import { createPendingStore } from "./pendingStore.js";
import { createMemoryState } from "./durableState.js";
import { agentExecutor, createTerminalLatch, createWorkflowAudit, proposalFields, reasonFor } from "./workflowAudit.js";
import { logError } from "./log.js";
import { publicMessage } from "./publicError.js";
import { applyOfficeCharge, isCategorized, totalOf } from "./billing.js";
import { METADATA_SOURCES } from "./auditEvents.js";
import { localFieldsInvalid, localProposalEntry, mergeLocalProposalFields } from "./localProposalFields.js";
import { draftIdForRun } from "./agents/jobRecords.js";

// Every change the LLM proposes is parked here until staff approve or reject it
// over HTTP (see server.js). The agent's tool call awaits the decision, so the
// model has no way to approve its own change.
//
// #17: each proposal is durable (workflow.proposal) before anyone can decide it, and settles exactly
// once (approved/rejected/expired/cancelled/failed) with a durable workflow.proposal_terminal. Approved
// changes are executed by the stable executor principal with the initiator and reviewer carried
// separately, the deciding event as causation and a stable per-proposal request ID. An audit outage
// can never cause a mutation, leak a saved record to the model, or leave the agent's promise hanging.

const HIGH_RISK_FIELDS = ["isActive", "deathDate", "medications", "costs"];
const APPENDED_FIELDS = ["treatmentLog", "medications"];

const TARGETS = {
  upsert_patient: {
    label: "patient", collection: "patients",
    find: (store, id) => store.findPatient({ id }),
    apply: (store, params, context) => store.upsertPatient(params, context),
  },
  upsert_visit: {
    label: "visit", collection: "visits",
    find: async (store, id) => (await store.listVisits()).find((v) => v.id === id) ?? null,
    apply: (store, params, context) => store.upsertVisit(params, context),
  },
};

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}(?:\.[A-Za-z][A-Za-z0-9_]{0,63})?$/;

// One row per proposed field, with nested objects (owner, followUp) flattened to "owner.phone".
function flattenFields(params) {
  return Object.entries(params).flatMap(([key, value]) =>
    key === "id" ? [] : isPlainObject(value) ? Object.entries(value).map(([sub, v]) => [`${key}.${sub}`, v]) : [[key, value]],
  );
}

export function buildDiff(tool, params, existing) {
  const { label } = TARGETS[tool];
  const hasCosts = tool === "upsert_visit" && params.costs !== undefined;
  // The billing rate is fixed at module load per process, shared with applyVisit at save time.
  const previewCosts = hasCosts ? applyOfficeCharge(params.costs) : undefined;
  const changes = flattenFields(params).flatMap(([field, proposed]) => {
    const costPreview = hasCosts && field === "costs";
    // #51 K7: scheduled medications show their trusted DEA schedule on the approval card (the save sets it again).
    const medicationPreview = field === "medications" && Array.isArray(proposed)
      ? proposed.map((entry) => { const schedule = defaultScheduleOf(entry); return schedule ? { ...entry, deaSchedule: schedule } : entry; })
      : null;
    const after = costPreview ? previewCosts : medicationPreview ?? proposed;
    const [root, sub] = field.split(".");
    const appended = APPENDED_FIELDS.includes(field);
    const before = appended ? undefined : sub ? existing?.[root]?.[sub] : existing?.[root];
    const reconfirmedWeight = tool === "upsert_patient" && field === "weightKg" && typeof after === "number" && after > 0 && before === after;
    if (!costPreview && !appended && !reconfirmedWeight && JSON.stringify(before) === JSON.stringify(after)) return [];
    const notes = reconfirmedWeight ? ["weight re-confirmed"] : [];
    if (costPreview) {
      if (previewCosts.some((c) => c.type === "office-charge")) notes.push("office charge calculated by the server");
      if (params.costs.some((c) => c.type === "office-charge")) notes.push("agent-supplied office charge replaced");
      if (!isCategorized(previewCosts)) notes.push("no office charge: lines not categorized");
    }
    return [{ field, before: before ?? null, after, appended, highRisk: HIGH_RISK_FIELDS.includes(root),
      ...(notes.length ? { notes } : {}) }];
  });
  if (hasCosts) changes.push({ field: "totalCost", before: existing?.totalCost ?? null,
    after: totalOf(previewCosts), derived: true, highRisk: true });
  const name = existing?.name ?? params.name;
  const summary = `${params.id ? "Update" : "Create"} ${label}${name ? ` ${name}` : ""}${params.id ? ` (${params.id})` : ""}`;
  return { summary, changes };
}

const REASONS = {
  rejected: "staff rejected it",
  expired: "staff did not respond before the approval timeout",
  cancelled: "the request was cancelled before staff decided",
  audit: "the proposal could not be recorded for review",
  conflict: "the record changed since the proposal was made, so it was not applied; review the current record",
  released: "the server is restarting; the change is still waiting for staff approval",
  elsewhere: "the proposal was settled by another server",
};

// #34 (K3): the version of the record a proposal was based on, from the same read that built its approval card.
// MA-15: an agent draft waits for days, so it carries a digest of only the fields it was written from; unrelated edits,
// such as approving another agent's draft for the same visit, do not make it stale.
// #151: revisionSeq (the record's latest protected revision sequence, read with it) changes on every save, so an edit
// in the same millisecond as the one the proposal was based on still makes it stale. The MA-15 digest compares
// content, not time, and is unchanged.
function baseVersionOf(tool, params, existing, base, revisionSeq) {
  const { collection } = TARGETS[tool];
  if (base) return { collection, id: params.id, updatedAt: existing?.updatedAt ?? null, fields: base.fields, digest: base.digest };
  if (!params.id) return { collection, id: null };
  return { collection, id: params.id, updatedAt: existing?.updatedAt ?? null, ...(Number.isSafeInteger(revisionSeq) ? { revisionSeq } : {}) };
}

// The record a proposal is based on, with its revision sequence from the same read (#151). A store without
// findVersion (an injected double) gives the #34 timestamp-only version.
async function findBase(store, tool, id) {
  if (typeof store.findVersion !== "function") return { existing: await TARGETS[tool].find(store, id) };
  const found = await store.findVersion(TARGETS[tool].collection, { id });
  return { existing: found?.record ?? null, revisionSeq: found?.revisionSeq };
}

// #139 (K5): the durable view of an action is every own data field except this process's runtime handles, so any
// field the action carries (for example #34's K3 baseVersion) is stored as JSON and survives a restart.
const RUNTIME_FIELDS = new Set(["latch", "apply", "settle", "resolve", "done", "markDone", "timer", "recorded"]);
export function durableAction(action) {
  const view = {};
  for (const [key, value] of Object.entries(action)) {
    if (!RUNTIME_FIELDS.has(key) && typeof value !== "function" && value !== undefined) view[key] = value;
  }
  return JSON.parse(JSON.stringify(view));
}

function proposalDetails({ run, tool, source, initiator, diff }) {
  return { run, tool, source, initiator, fields: proposalFields(diff) };
}

export class DraftRecordingPending extends Error {
  constructor(cause) {
    super("Stored agent draft still needs recording", { cause });
    this.code = "DRAFT_RECORDING_PENDING";
  }
}

// #139: pending actions live in the durable state's pending_approvals table (the whole action as JSON), so they
// survive a restart, are listed and decided on any replica, and are no longer cancelled at shutdown. Every claim is
// the atomic durable take, so a proposal settles exactly once across processes. This process keeps runtime handles
// (the agent's promise, the expiry timer) only for proposals it created; a stored proposal from another process or
// an earlier one is rebuilt from its row and applied through the same code path.
// #232: how long one sweeper holds an expiry claim before another may retry it (a stopped or stalled sweeper).
export const EXPIRY_LEASE_MS = 60 * 1000;
const EXPIRY_OUTCOMES = Object.freeze({ finalized: "finalized", pending_retry: "pendingRetry", already_finalized: "alreadyFinalized", dropped: "dropped" });

export function createApprovalGate({
  store, timeoutMs = 5 * 60 * 1000, maxPending = 5, executor = agentExecutor(null),
  workflow = createWorkflowAudit({ dataStore: store, executor }), diagnostics = logError, state, now = Date.now,
  expiryLeaseMs = EXPIRY_LEASE_MS,
}) {
  let prescriberPolicy = { env: process.env, roster: createVeterinarianRoster() };
  state ??= createMemoryState({ now });
  const pending = createPendingStore({ ttlMs: timeoutMs, maxPerSession: maxPending, state, table: "pending_approvals", now });
  const actions = new Map(); // proposal id -> runtime action, while this process holds it
  const listeners = new Set();

  // Runtime handles around an action's data. The apply closure reads action.params, so pinning edits apply.
  function withRuntime(action) {
    let settled = false;
    action.latch = createTerminalLatch();
    action.apply = (reviewer, context) => TARGETS[action.tool].apply(store, action.params, {
      source: action.applySource, sessionId: action.sessionId, actor: action.executor,
      ...(action.initiator ? { initiator: action.initiator } : {}), ...(reviewer ? { reviewer } : {}), ...context,
      // #34 (K3): set last so no caller context can drop it; rebuilt (hydrated) actions carry it from their row.
      baseVersion: action.baseVersion,
    });
    action.settle = (value) => { if (!settled) { settled = true; action.resolve?.(value); } };
    action.done = new Promise((markDone) => { action.markDone = markDone; });
    action.recorded = Promise.resolve();
    return action;
  }
  const hydrate = (id, sessionId, item) => withRuntime({ ...item, id, sessionId });

  // This process's action, or one rebuilt from its stored row (null when absent, expired or not yet durable).
  async function lookup(id) {
    if (actions.has(id)) return actions.get(id);
    const found = await pending.get(id);
    return found?.item?.proposalEventId ? hydrate(id, found.sessionId, found.item) : null;
  }

  // Single claim: whichever decision takes the stored proposal first settles it, in any process. Internal
  // settlements (expiry, recording failure) also take a proposal past its TTL.
  async function claim(sessionId, id, terminal, { internal = false, prepared } = {}) {
    const item = await pending.take(sessionId, id, { anyAge: internal });
    if (!item) return null;
    const action = actions.get(id) ?? prepared ?? hydrate(id, sessionId, item);
    if (!action.latch.settle(terminal)) return null;
    clearTimeout(action.timer);
    actions.set(id, action);
    return action;
  }

  // Records the terminal and resolves the agent's promise exactly once. Never throws and never hangs:
  // a failed terminal record is a closed-code diagnostic only.
  async function finish(action, { terminal, reason, causationId, reviewer, result }) {
    await action.recorded.catch(() => {});
    let recorded = true;
    try {
      await workflow.proposalTerminal({
        runId: action.run?.runId, proposalId: action.id, terminal, reason, causationId: causationId ?? action.proposalEventId,
        actor: action.executor, initiator: action.initiator, reviewer, source: action.source,
      });
    } catch (error) {
      recorded = false;
      action.terminalFailure = reasonFor(error); // #232: a closed code; the expiry sweep keeps it on the claim
      diagnostics(`approval: terminal ${terminal} not recorded (audit_unavailable)`);
    }
    await settleAction(action, terminal, typeof result === "function" ? result(recorded) : result);
    return recorded;
  }

  async function settleAction(action, terminal, value) {
    for (const listener of listeners) {
      try { await listener(action.id, { terminal, result: value, source: action.source }); }
      catch { diagnostics("approval: settlement listener failed"); }
    }
    action.settle(value);
    actions.delete(action.id);
    action.markDone();
  }

  async function settleSuperseded({ id, owner, data }) {
    const action = actions.get(id) ?? hydrate(id, owner, data);
    if (!action.latch.settle("cancelled")) return;
    clearTimeout(action.timer);
    await settleAction(action, "cancelled", { approved: false, reason: REASONS.cancelled });
  }

  // Best effort: an audit outage never stops the proposal from settling as a conflict (its terminal still says why).
  async function recordConflict(action, { reviewer, causationId }) {
    try {
      await store.appendAuditEvent({
        action: "approval.conflict", outcome: "denied", actor: action.executor,
        ...(action.initiator ? { initiator: action.initiator } : {}), ...(reviewer ? { reviewer } : {}),
        target: { type: "approval_action", id: action.id }, requestId: `${action.id}.conflict`,
        ...(causationId ? { causationId } : {}), ...(action.run?.runId ? { runId: action.run.runId } : {}),
        metadata: { collection: action.baseVersion.collection, reason: "conflict",
          source: METADATA_SOURCES.includes(action.source) ? action.source : "unknown" },
      });
    } catch {
      diagnostics("approval: conflict not recorded (audit_unavailable)");
    }
  }

  async function terminate(sessionId, id, terminal, { reason, reviewer, causationId, internal } = {}) {
    const action = await claim(sessionId, id, terminal, { internal });
    if (!action) return null;
    return finish(action, { terminal, reason, reviewer, causationId, result: { approved: false, reason: REASONS[terminal] } });
  }

  // Another process settled a proposal this process still waits on: report its recorded terminal to the agent.
  async function settledElsewhere(id) {
    const action = actions.get(id);
    if (!action || action.latch.state !== null) return;
    let terminal = null;
    try {
      const events = await store.listAuditEvents({ requestId: id, limit: 10 });
      terminal = events.find((event) => event.action === "workflow.proposal_terminal")?.metadata?.terminal ?? null;
      // #232: another process holds this proposal's expiry claim, so its outcome is expiry (recorded or retrying).
      if (!terminal && (await pending.listMatching(() => true, { includeExpired: true })).some((row) => row.id === id && row.expiryClaim)) terminal = "expired";
    } catch { /* unknown outcome */ }
    if (!action.latch.settle(terminal ?? "cancelled")) return;
    actions.delete(id);
    action.settle(terminal === "approved" ? { approved: true, record: null, withheld: true }
      : { approved: false, reason: terminal ? REASONS[terminal] ?? REASONS.elsewhere : REASONS.elsewhere });
    action.markDone();
  }

  // #232: closes this process's runtime handles for a proposal without recording anything.
  function close(action, value) {
    action.settle(value);
    actions.delete(action.id);
    action.markDone();
  }

  async function recordedTerminal(id) {
    if (typeof store.listAuditEvents !== "function") return null; // injected doubles: the idempotent append decides
    const events = await store.listAuditEvents({ requestId: id, limit: 10 });
    return events.find((event) => event.action === "workflow.proposal_terminal") ?? null;
  }

  // #232: settles one claimed expiry. The row (the durable expiry decision) is removed only once its terminal is
  // durable; a failed attempt releases the claim for a retry, counted on the row and logged as a closed code. The
  // agent's turn (when this process holds it) is answered as expired either way: the proposal can never apply again.
  // Returns "finalized", "pending_retry", "already_finalized" (a terminal was already durable) or "dropped" (the
  // proposal was never durable, so there is nothing to record).
  async function settleExpiry({ id, sessionId, item, expiryClaim }) {
    const { token } = expiryClaim;
    // This process's handles when it holds them (their agent turn is answered), otherwise a copy rebuilt from the row.
    // A local action whose latch is already settled cannot hold a claimable row: every other settlement takes it first.
    const local = actions.get(id);
    const action = local?.latch.settle("expired") ? local : hydrate(id, sessionId, item);
    if (action !== local) action.latch.settle("expired");
    clearTimeout(action.timer);
    if (!local) actions.set(id, action);
    const expired = { approved: false, reason: REASONS.expired };
    await action.recorded.catch(() => {});
    if (!action.proposalEventId && !(item.trigger?.jobId && item.run?.runId)) {
      await pending.finishExpired(id, token);
      close(action, expired);
      return "dropped";
    }
    let existing;
    try {
      // An insert-only legacy draft must keep a receipt for job recovery even if expiry takes it first.
      if (!action.proposalEventId) {
        const event = await workflow.proposal({ ...proposalDetails(item), proposalId: id });
        action.proposalEventId = event.eventId;
      }
      existing = await recordedTerminal(id);
    } catch {
      await pending.releaseExpired(id, token, "storage_unavailable").catch(() => {});
      diagnostics("approval: expiry pending retry (storage_unavailable)");
      close(action, expired);
      return "pending_retry";
    }
    if (existing) {
      await pending.finishExpired(id, token).catch(() => diagnostics("approval: expired row not removed (storage_unavailable)"));
      const terminal = existing.metadata?.terminal;
      close(action, terminal === "approved" ? { approved: true, record: null, withheld: true } : { approved: false, reason: REASONS[terminal] ?? REASONS.elsewhere });
      return "already_finalized";
    }
    if (await finish(action, { terminal: "expired", reason: "timeout", result: expired })) {
      await pending.finishExpired(id, token).catch(() => diagnostics("approval: expired row not removed (storage_unavailable)"));
      return "finalized";
    }
    if (action.terminalFailure === "conflict") { // another terminal is durable for this proposal
      await pending.finishExpired(id, token).catch(() => {});
      return "already_finalized";
    }
    const code = action.terminalFailure === "storage_unavailable" ? "storage_unavailable" : "audit_unavailable";
    await pending.releaseExpired(id, token, code).catch(() => {});
    diagnostics(`approval: expiry pending retry (${code})`);
    return "pending_retry";
  }

  // This process's expiry timer: the same fenced claim as the sweep, for this one proposal (any age).
  async function expire(sessionId, id) {
    try {
      const [claimed] = await pending.claimExpired({ id, anyAge: true, leaseMs: expiryLeaseMs });
      if (claimed) await settleExpiry(claimed);
      else await settledElsewhere(id);
    } catch {
      diagnostics("approval: expiry not settled (storage_unavailable)");
    }
  }

  const gate = {
    timeoutMs,
    configurePrescribers(policy) { prescriberPolicy = policy; },
    // listener(id, { terminal, result, source }) runs once per settlement in the settling process, before the
    // decision returns (lib/integrationProposals.js stores MCP outcomes this way).
    onSettled(listener) { listeners.add(listener); return () => listeners.delete(listener); },

    async prescriberStatus(id, actor, known) {
      const action = known ?? await lookup(id);
      if (!action) return { prescriberOnly: false, prescribedBy: null, canApprove: false };
      const { env, roster } = prescriberPolicy;
      // MA-19: an owner-facing clinical summary needs a veterinarian, any veterinarian of this clinic.
      if (action.params.visitSummary && !action.params.medications?.length) {
        const canApprove = localApprovalAllowed(env) || (actor?.type === 'staff' && actor.role === 'veterinarian');
        return { prescriberOnly: false, prescribedBy: null, canApprove, approvalMessage: 'Needs approval by a veterinarian' };
      }
      const medications = action.params.medications ?? [];
      const required = medications.some((entry) => needsPrescriberSignOff(entry, { scheduleOf: defaultScheduleOf }));
      if (!required) return { prescriberOnly: false, prescribedBy: null, canApprove: true };
      let requirement;
      try {
        const vets = await roster.list();
        validateRosterStaffLinks(vets, env);
        const current = action.params.id ? await TARGETS[action.tool].find(store, action.params.id) : null;
        requirement = prescriberRequirement({ ...current, ...action.params,
          assignedVeterinarian: action.params.assignedVeterinarian ?? current?.assignedVeterinarian }, { roster: vets });
      } catch {
        requirement = { required: true, prescribedBy: null, staffId: null, reason: 'roster_unavailable' };
      }
      const { prescribedBy, staffId, reason } = requirement;
      const local = localApprovalAllowed(env);
      const canApprove = local || (Boolean(env.VET_CLINIC_ID) && staffId !== null && actor?.type === 'staff' &&
        actor.clinicId === env.VET_CLINIC_ID && actor.role === 'veterinarian' && actor.id === staffId);
      const approvalMessage = local ? 'Local development approval (no verified prescriber sign-off)'
        : !env.VET_CLINIC_ID ? 'Production mode needs VET_CLINIC_ID and a verified prescriber, so this prescription cannot be approved'
        : reason === 'unlinked_prescriber'
        ? `${prescribedBy} has no linked staff account, so this prescription cannot be approved`
        : reason === 'multiple_prescribers'
        ? "This proposal contains medications from multiple prescribers. Propose each prescriber's medications separately."
        : reason ? 'The prescribing veterinarian could not be verified, so this prescription cannot be approved'
        : `Needs approval by ${prescribedBy}`;
      const canCompleteLocally = !canApprove && action.localEntry && actor?.type === "staff" && actor.role === "veterinarian";
      return { prescriberOnly: true, prescribedBy, canApprove, approvalMessage, reason, ...(canCompleteLocally ? { canCompleteLocally: true } : {}) };
    },
    // Resolves to { approved: true, record } or { approved: false, reason }; never writes without approval.
    // source ("chat" | "intake") is recorded alongside the session id. trace ({ run, operation }) links the
    // proposal to the agent run and the tool call that made it.
    async propose(sessionId, tool, params, source, initiator, trace = {}) {
      params = structuredClone(params);
      const { existing, revisionSeq } = params.id ? await findBase(store, tool, params.id) : { existing: null };
      const diff = buildDiff(tool, params, existing);
      // #34 (K3): the version this proposal was based on; stored with the action (#139), so it survives a restart.
      const baseVersion = baseVersionOf(tool, params, existing, trace?.base, revisionSeq);
      const run = trace?.run;
      const action = withRuntime({
        tool, params, diff, baseVersion, run, sessionId, applySource: source, source: run?.source ?? source ?? "unknown",
        initiator: run?.initiator ?? initiator, executor: run?.executor ?? workflow.executor,
        ...(trace?.agent ? { agent: trace.agent, notes: trace.notes ?? [] } : {}),
        ...(trace?.localEntry === true && ["chat", "intake"].includes(source) ? { localEntry: localProposalEntry(tool, existing) } : {}),
        // #57 (AC2): an event-triggered draft names its event and the job that wrote it.
        ...(trace?.agent && trace.trigger ? { trigger: { event: trace.trigger.event, jobId: trace.trigger.jobId } } : {}),
        // #58 MA-16: the draft of a run that finished after its agent was disabled ("off", "paused" or "kill_switch").
        ...(trace?.agent && trace.disabledAgent ? { disabledAgent: trace.disabledAgent } : {}),
        // #186 OBS-01: when it was proposed (this process's clock), for the queue's oldest-age metric only.
        proposedAt: now(),
      });
      const ttlMs = trace?.ttlMs ?? timeoutMs;
      const workerDraft = Boolean(action.trigger && trace?.onRecorded);
      const { jobPublication } = trace;
      const outcome = new Promise((resolve, reject) => { action.resolve = resolve; action.reject = reject; });
      const proposal = { ...proposalDetails(action), operation: trace?.operation };
      const cap = () => ({ approved: false, code: "proposal_cap", reason: `${maxPending} changes are already waiting for staff approval; do not propose more until they are decided` });
      const retain = () => {
        actions.set(action.id, action);
        action.timer = setTimeout(() => { expire(sessionId, action.id); }, ttlMs);
        action.timer.unref?.();
      };
      if (jobPublication) {
        action.id = draftIdForRun(run.runId);
        let published;
        try {
          published = await workflow.proposal({ ...proposal, proposalId: action.id, jobPublication,
            draft: { item: durableAction(action), ttlMs, max: maxPending } });
        } catch (error) {
          // A lost commit acknowledgement is resolved by the next claimant using the run's durable receipt.
          if (error?.code === "LEASE_FENCED") throw error;
          throw new DraftRecordingPending(error);
        }
        if (!published) return cap();
        action.proposalEventId = published.event.eventId;
        action.recorded = Promise.resolve(published.event);
        if (published.inserted) retain(); // A replay leaves review tied to the original stored content.
        for (const retired of published.retired) await settleSuperseded(retired);
        await trace.onRecorded({ id: action.id });
        return published.inserted ? outcome : { approved: false, reason: REASONS.elsewhere };
      }
      let id;
      // #180 HA-04: a proposal from an agent turn commits only while that turn still holds its lease (lib/turnLeases.js);
      // a stale turn that wakes after another replica took the session over stores nothing.
      const guard = turnFenceOf(run);
      try {
        id = await pending.add(sessionId, durableAction(action), { ttl: ttlMs, ...(guard ? { guard } : {}),
          ...(action.trigger && run?.runId ? { id: draftIdForRun(run.runId) } : {}),
        });
      } catch (error) {
        if (isTurnFenced(error)) {
          diagnostics("approval: proposal not stored (lease_expired)");
          return { approved: false, code: "turn_fenced", reason: "this conversation was taken over by another server; nothing was saved" };
        }
        diagnostics("approval: proposal not stored (storage_unavailable)");
        // The insert may have committed before the connection failed. Recovery checks the durable row first.
        if (workerDraft) throw new DraftRecordingPending(error);
        if (trace?.onRecorded) throw error;
        return { approved: false, reason: REASONS.audit };
      }
      if (id === null) return cap();
      action.id = id;
      retain();
      // Other replicas can decide the proposal once the durable row has its event marker.
      action.recorded = workflow.proposal({ ...proposal, proposalId: id }).then(async (event) => {
        action.proposalEventId = event.eventId;
        if (!workerDraft && actions.has(id)) await trace?.onRecorded?.({ id });
        if (!await pending.replace(id, durableAction(action)) && actions.has(id)) throw new Error("Proposal is no longer pending");
        if (workerDraft && actions.has(id)) await trace.onRecorded({ id });
        return event;
      });
      action.recorded.catch(async (error) => {
        if (workerDraft) {
          // Leave the durable row for a worker to repair, even if the event append only lost its acknowledgement.
          clearTimeout(action.timer);
          actions.delete(id);
          action.reject(error?.code === "LEASE_FENCED" ? error : new DraftRecordingPending(error));
          action.markDone();
          return;
        }
        const claimed = await claim(sessionId, id, "failed", { internal: true }).catch(() => null);
        if (!claimed) return;
        actions.delete(id);
        if (trace?.onRecorded) action.reject(error);
        else claimed.settle({ approved: false, reason: REASONS.audit });
        claimed.markDone();
      });
      return outcome;
    },

    async list(sessionId) {
      return (await pending.list(sessionId)).map(({ id, item }) => ({ id, tool: item.tool, ...item.diff }));
    },

    // isIntegration(sessionId) may be async (the durable session registry's isMachine).
    async listForStaff(sessionId, isIntegration) {
      return (await pending.listMatching(async (id) => id === sessionId || await isIntegration(id)))
        .map(({ id, sessionId: owner, item }) => ({
          id, tool: item.tool, ...item.diff, ...(owner === sessionId ? {} : { source: item.agent ? "agent" : "integration" }), ...(item.agent ? { agent: item.agent, notes: item.notes, event: item.trigger?.event ?? null } : {}),
          ...(item.agent && item.disabledAgent ? { disabledAgent: item.disabledAgent } : {}),
          ...(owner === sessionId && item.localEntry ? { localEntry: item.localEntry } : {}),
        }));
    },

    // #256: repair an interrupted proposal append using its original request ID. A settled draft still has its event.
    async recoverDraft(sessionId, { jobId, agent, event, runId, jobPublication }) {
      if (!runId) return null;
      const found = (await pending.list(sessionId, { anyAge: true })).find(({ item }) => item.trigger?.jobId === jobId &&
        item.trigger.event === event && item.agent === agent && item.run?.runId === runId);
      if (found) {
        const { id, item } = found;
        if (!item.proposalEventId) {
          const input = { ...proposalDetails(item), proposalId: id };
          if (jobPublication) {
            const recovered = await workflow.proposal({ ...input, jobPublication, draft: { recover: true } });
            return recovered ? id : null;
          }
          const recorded = await workflow.proposal(input);
          await pending.replace(id, { ...item, proposalEventId: recorded.eventId });
        }
        return id;
      }
      const id = draftIdForRun(runId);
      const [recorded] = await store.listAuditEvents?.({ requestId: id, action: "workflow.proposal", limit: 1 }) ?? [];
      return recorded?.runId === runId && recorded.target.id === id ? id : null;
    },

    async sessionForStaff(actionId, sessionId, isIntegration) {
      return pending.sessionFor(actionId, async (id) => id === sessionId || await isIntegration(id));
    },

    // Trusted links for the HTTP decision event (the run the proposal belongs to).
    async describe(id) {
      const action = await lookup(id);
      return action ? { runId: action.run?.runId ?? null, ...(action.localEntry ? { localTargetId: action.params.id ?? null } : {}) } : null;
    },

    // True while this process holds the proposal's runtime handles (startup recovery must leave it open).
    isLocal(id) { return actions.has(id); },

    // Every stored proposal and its run, of any age, for restart recovery: still pending, so never cancelled.
    async liveWork() {
      const rows = await pending.listMatching(() => true, { includeExpired: true });
      return { proposalIds: new Set(rows.map(({ id }) => id)), runIds: new Set(rows.map(({ item }) => item.run?.runId).filter(Boolean)) };
    },

    // Resolves once the proposal is durable (rejects if it could not be recorded).
    whenRecorded(id) {
      return actions.get(id)?.recorded ?? Promise.reject(new Error("No pending proposal"));
    },

    // Both return false when the id is unknown, expired, already decided, or belongs to another session.
    // context: { requestId, causationId } from the HTTP route; causationId is the committed decision event.
    async approve(sessionId, id, reviewer, context = {}) {
      const waiting = await lookup(id);
      if (!waiting || waiting.sessionId !== sessionId) return false;
      try {
        await waiting.recorded;
      } catch {
        return false;
      }
      // #190: in production every approval is signed by verified staff, whatever reached this call.
      if (embeddedMode(prescriberPolicy.env) === 'production' && reviewer?.type !== 'staff') {
        throw Object.assign(new Error('Approval needs a signed-in staff member'), { status: 403, code: 'STAFF_REQUIRED', expose: true });
      }
      if (!waiting.localEntry && context.localFields !== undefined) throw localFieldsInvalid("This proposal does not accept private fields.");
      let params = waiting.localEntry ? mergeLocalProposalFields(waiting.tool, waiting.params, context.localFields) : waiting.params;
      if (waiting.localEntry && Object.keys(params).every((key) => key === "id")) {
        throw localFieldsInvalid("Enter the changes on the proposal card before approving.");
      }
      const permission = await gate.prescriberStatus(id, reviewer, { ...waiting, params });
      if (!permission.canApprove) {
        throw Object.assign(new Error(permission.approvalMessage), { status: 403, code: 'PRESCRIBER_REQUIRED' });
      }
      if (waiting.localEntry && waiting.tool === "upsert_visit" && (params.medications?.length || params.patientId != null)) {
        const problem = await store.prescriptionProblem?.(params);
        if (problem) throw localFieldsInvalid(problem);
      }
      // Pin the checked prescriber so an assignment change during apply cannot change the signer.
      if (permission.prescriberOnly && prescriberPolicy.env.VET_CLINIC_ID) {
        params = { ...params, medications: params.medications.map((entry) => needsPrescriberSignOff(entry, { scheduleOf: defaultScheduleOf })
          ? { ...entry, prescribedBy: permission.prescribedBy } : entry) };
      }
      // #51: trusted evidence for the store that this change passed prescriber-only approval (scheduled drugs need it).
      const controlledApproval = permission.prescriberOnly && permission.prescribedBy
        ? { prescriberOnly: true, prescribedBy: permission.prescribedBy, approvedBy: reviewer?.id ?? LOCAL_APPROVER } : null;
      const action = await claim(sessionId, id, "approved", { prepared: waiting });
      if (!action) return false;
      action.params = params;
      const causationId = context.causationId ?? action.proposalEventId;
      let record;
      try {
        record = await action.apply(reviewer, {
          requestId: `${id}.apply`, causationId, ...(action.run ? { runId: action.run.runId } : {}),
          ...(controlledApproval ? { controlledApproval } : {}),
        });
      } catch (err) {
        // #34 (K3): the record changed after the proposal, so nothing was saved. The workflow terminal keeps its closed
        // vocabulary (failed, reason conflict); approval.conflict is the conflict's own value-free evidence.
        const conflict = err?.code === "PROPOSAL_CONFLICT";
        if (conflict) await recordConflict(action, { reviewer, causationId });
        await finish(action, {
          terminal: "failed", reason: conflict ? "conflict" : reasonFor(err), reviewer, causationId,
          result: conflict ? { approved: false, code: "conflict", reason: REASONS.conflict }
            : { approved: false, reason: action.localEntry && context.localFields !== undefined ? "the clinic records could not be updated" : `saving failed: ${publicMessage(err, "the clinic records could not be updated", {
              context: "approval apply", correlationId: context.requestId ?? action.run?.runId ?? id, log: logError,
            })}` },
        });
        throw err;
      }
      await finish(action, {
        terminal: "approved", reviewer, causationId,
        // The change is committed; without its terminal evidence the saved record is not handed to the model.
        result: (recorded) => (recorded ? { approved: true, record } : { approved: true, record: null, withheld: true }),
      });
      return true;
    },

    // True when this call decided it; the durable terminal follows before the agent resumes (see whenSettled).
    async reject(sessionId, id, reviewer, context = {}) {
      const action = await claim(sessionId, id, "rejected");
      if (!action) return false;
      finish(action, { terminal: "rejected", reviewer, causationId: context.causationId, result: { approved: false, reason: REASONS.rejected } });
      return true;
    },

    async cancel(sessionId, id, { reason = "cancelled" } = {}) {
      const finished = await terminate(sessionId, id, "cancelled", { reason });
      return finished !== null;
    },

    // Session disposal and idle expiry: nothing left pending can apply later.
    // source ("chat" | "intake"), when given, limits this to the proposals that context made (MA-30).
    async cancelSession(sessionId, { reason = "session_closed", source } = {}) {
      const entries = (await pending.list(sessionId)).filter(({ item }) => source === undefined || item.applySource === source);
      await Promise.all(entries.map(({ id }) => terminate(sessionId, id, "cancelled", { reason })));
      return entries.length;
    },

    // Evaluation runs and tests only; server shutdown no longer cancels pending approvals (#139).
    async cancelAll({ reason = "shutdown" } = {}) {
      const all = await pending.listMatching(() => true, { includeExpired: true });
      await Promise.all(all.map(({ id, sessionId }) => terminate(sessionId, id, "cancelled", { reason, internal: true })));
      return all.length;
    },

    // Shutdown: answers the agent turns this process is waiting on (so they can finish before close) without
    // touching the stored proposals, which stay pending for staff on any replica or after the restart.
    async releaseLocal() {
      let released = 0;
      for (const [id, action] of actions) {
        if (action.latch.state !== null) continue;
        clearTimeout(action.timer);
        actions.delete(id);
        action.settle({ approved: false, released: true, reason: REASONS.released });
        action.markDone();
        released++;
      }
      return released;
    },

    releaseDraft(id) {
      const action = actions.get(id);
      if (!action?.trigger || action.latch.state !== null) return;
      clearTimeout(action.timer);
      close(action, { approved: false, released: true, reason: REASONS.released });
    },

    // The expiry sweep (server recovery interval): claims expired proposals no process settled, once across every
    // replica, and records their expired terminal (#232: see settleExpiry). Rows that never became durable are dropped.
    // { finalized, pendingRetry, alreadyFinalized, dropped, outcomes: [{ id, outcome }] }.
    async expireDue({ limit = 100 } = {}) {
      const result = { finalized: 0, pendingRetry: 0, alreadyFinalized: 0, dropped: 0, outcomes: [] };
      for (const claimed of await pending.claimExpired({ limit, leaseMs: expiryLeaseMs })) {
        const outcome = await settleExpiry(claimed);
        result[EXPIRY_OUTCOMES[outcome]]++;
        result.outcomes.push({ id: claimed.id, outcome });
      }
      return result;
    },

    // The number of expiries this sweep finalized (a failed attempt is a pending retry, never counted).
    async sweepExpired(options) {
      return (await gate.expireDue(options)).finalized;
    },

    // Resolves after the decided proposal's terminal has been recorded (or failed to record).
    async whenSettled(id) {
      await actions.get(id)?.done;
    },
  };
  return gate;
}
