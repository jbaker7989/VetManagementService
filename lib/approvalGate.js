import { defaultScheduleOf, needsPrescriberSignOff, prescriberRequirement } from "./prescriberGate.js";
import { LOCAL_APPROVER } from "./controlledSubstances.js";
import { createVeterinarianRoster, validateRosterStaffLinks } from "./veterinarians.js";
import { createPendingStore } from "./pendingStore.js";
import { agentExecutor, createTerminalLatch, createWorkflowAudit, reasonFor } from "./workflowAudit.js";
import { logError } from "./log.js";
import { applyOfficeCharge, isCategorized, totalOf } from "./billing.js";
import { METADATA_SOURCES } from "./auditEvents.js";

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
};

// #34 (K3): the version of the record a proposal was based on, from the same read that built its approval card.
function baseVersionOf(tool, params, existing) {
  const { collection } = TARGETS[tool];
  return params.id ? { collection, id: params.id, updatedAt: existing?.updatedAt ?? null } : { collection, id: null };
}

export function createApprovalGate({
  store, timeoutMs = 5 * 60 * 1000, maxPending = 5, executor = agentExecutor(null),
  workflow = createWorkflowAudit({ dataStore: store, executor }), diagnostics = logError,
}) {
  let prescriberPolicy = { env: process.env, roster: createVeterinarianRoster() };
  const pending = createPendingStore({ ttlMs: timeoutMs, maxPerSession: maxPending });
  const actions = new Map(); // proposal id -> action, until it settles

  // Single claim: whichever decision takes the proposal first settles it. Internal settlements (expiry,
  // recording failure) also find a proposal the pending store already pruned at its TTL.
  function claim(sessionId, id, terminal, { internal = false } = {}) {
    const action = pending.take(sessionId, id) ?? (internal ? actions.get(id) : null);
    if (!action || !action.latch.settle(terminal)) return null;
    clearTimeout(action.timer);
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
    } catch {
      recorded = false;
      diagnostics(`approval: terminal ${terminal} not recorded (audit_unavailable)`);
    }
    action.settle(typeof result === "function" ? result(recorded) : result);
    actions.delete(action.id);
    action.markDone();
    return recorded;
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

  function terminate(sessionId, id, terminal, { reason, reviewer, causationId, internal } = {}) {
    const action = claim(sessionId, id, terminal, { internal });
    if (!action) return null;
    return finish(action, { terminal, reason, reviewer, causationId, result: { approved: false, reason: REASONS[terminal] } });
  }

  const gate = {
    configurePrescribers(policy) { prescriberPolicy = policy; },

    async prescriberStatus(id, actor) {
      const action = actions.get(id);
      if (!action) return { prescriberOnly: false, prescribedBy: null, canApprove: false };
      const { env, roster } = prescriberPolicy;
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
      const canApprove = !env.VET_CLINIC_ID || (staffId !== null && actor?.type === 'staff' &&
        actor.clinicId === env.VET_CLINIC_ID && actor.role === 'veterinarian' && actor.id === staffId);
      const approvalMessage = !env.VET_CLINIC_ID ? 'Local development approval (no verified prescriber sign-off)'
        : reason === 'unlinked_prescriber'
        ? `${prescribedBy} has no linked staff account, so this prescription cannot be approved`
        : reason === 'multiple_prescribers'
        ? "This proposal contains medications from multiple prescribers. Propose each prescriber's medications separately."
        : reason ? 'The prescribing veterinarian could not be verified, so this prescription cannot be approved'
        : `Needs approval by ${prescribedBy}`;
      return { prescriberOnly: true, prescribedBy, canApprove, approvalMessage, reason };
    },
    // Resolves to { approved: true, record } or { approved: false, reason }; never writes without approval.
    // source ("chat" | "intake") is recorded alongside the session id. trace ({ run, operation }) links the
    // proposal to the agent run and the tool call that made it.
    async propose(sessionId, tool, params, source, initiator, trace = {}) {
      params = structuredClone(params);
      const { find, apply } = TARGETS[tool];
      const existing = params.id ? await find(store, params.id) : null;
      const diff = buildDiff(tool, params, existing);
      const baseVersion = baseVersionOf(tool, params, existing);
      const run = trace?.run;
      return new Promise((resolve, reject) => {
        let settled = false;
        const action = {
          tool, params, diff, baseVersion, run, source: run?.source ?? source ?? "unknown", initiator: run?.initiator ?? initiator,
          executor: run?.executor ?? workflow.executor, latch: createTerminalLatch(),
          apply: (reviewer, context) => apply(store, params, {
            source, sessionId, actor: action.executor,
            ...(action.initiator ? { initiator: action.initiator } : {}), ...(reviewer ? { reviewer } : {}), ...context,
            baseVersion: action.baseVersion,
          }),
          settle: (value) => { if (!settled) { settled = true; resolve(value); } },
        };
        action.done = new Promise((markDone) => { action.markDone = markDone; });
        const id = pending.add(sessionId, action);
        if (id === null) {
          resolve({ approved: false, code: "proposal_cap", reason: `${maxPending} changes are already waiting for staff approval; do not propose more until they are decided` });
          return;
        }
        action.id = id;
        actions.set(id, action);
        action.timer = setTimeout(() => { terminate(sessionId, id, "expired", { reason: "timeout", internal: true }); }, timeoutMs);
        action.timer.unref?.();
        // Nobody can decide the proposal until it is durable; if it cannot be recorded it can never apply.
        action.recorded = workflow.proposal({
          run, operation: trace?.operation, proposalId: id, tool, source: action.source, initiator: action.initiator,
          fields: diff.changes.filter(({ derived }) => !derived).map(({ field }) => field).filter((field) => FIELD_NAME.test(field)).slice(0, 64),
        }).then((event) => {
          action.proposalEventId = event.eventId;
          if (actions.has(id)) trace?.onRecorded?.({ id });
          return event;
        });
        action.recorded.catch((error) => {
          const claimed = claim(sessionId, id, "failed", { internal: true });
          if (!claimed) return;
          actions.delete(id);
          if (trace?.onRecorded) reject(error);
          else claimed.settle({ approved: false, reason: REASONS.audit });
          claimed.markDone();
        });
      });
    },

    list(sessionId) {
      return pending.list(sessionId).map(({ id, item }) => ({ id, tool: item.tool, ...item.diff }));
    },

    listForStaff(sessionId, isIntegration) {
      return pending.listMatching((id) => id === sessionId || isIntegration(id))
        .map(({ id, sessionId: owner, item }) => ({
          id, tool: item.tool, ...item.diff, ...(owner === sessionId ? {} : { source: "integration" }),
        }));
    },

    sessionForStaff(actionId, sessionId, isIntegration) {
      return pending.sessionFor(actionId, (id) => id === sessionId || isIntegration(id));
    },

    // Trusted links for the HTTP decision event (the run the proposal belongs to).
    describe(id) {
      const action = actions.get(id);
      return action ? { runId: action.run?.runId ?? null } : null;
    },

    // Resolves once the proposal is durable (rejects if it could not be recorded).
    whenRecorded(id) {
      return actions.get(id)?.recorded ?? Promise.reject(new Error("No pending proposal"));
    },

    // Both return false when the id is unknown, expired, already decided, or belongs to another session.
    // context: { requestId, causationId } from the HTTP route; causationId is the committed decision event.
    async approve(sessionId, id, reviewer, context = {}) {
      const waiting = actions.get(id);
      if (!waiting) return false;
      try {
        await waiting.recorded;
      } catch {
        return false;
      }
      const permission = await gate.prescriberStatus(id, reviewer);
      if (!permission.canApprove) {
        throw Object.assign(new Error(permission.approvalMessage), { status: 403, code: 'PRESCRIBER_REQUIRED' });
      }
      // Pin the checked prescriber so an assignment change during apply cannot change the signer.
      if (permission.prescriberOnly && prescriberPolicy.env.VET_CLINIC_ID) {
        waiting.params.medications = waiting.params.medications.map((entry) => needsPrescriberSignOff(entry, { scheduleOf: defaultScheduleOf })
          ? { ...entry, prescribedBy: permission.prescribedBy } : entry);
      }
      // #51: trusted evidence for the store that this change passed prescriber-only approval (scheduled drugs need it).
      const controlledApproval = permission.prescriberOnly && permission.prescribedBy
        ? { prescriberOnly: true, prescribedBy: permission.prescribedBy, approvedBy: reviewer?.id ?? LOCAL_APPROVER } : null;
      const action = claim(sessionId, id, "approved");
      if (!action) return false;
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
            : { approved: false, reason: `saving failed: ${err.message}` },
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

    // Synchronous claim (true when this call decided it); the durable terminal follows before the agent resumes.
    reject(sessionId, id, reviewer, context = {}) {
      return terminate(sessionId, id, "rejected", { reviewer, causationId: context.causationId }) !== null;
    },

    async cancel(sessionId, id, { reason = "cancelled" } = {}) {
      const finished = terminate(sessionId, id, "cancelled", { reason });
      if (!finished) return false;
      await finished;
      return true;
    },

    // Session disposal, idle expiry and shutdown: nothing left pending can apply later.
    async cancelSession(sessionId, { reason = "session_closed" } = {}) {
      const ids = pending.list(sessionId).map(({ id }) => id);
      await Promise.all(ids.map((id) => terminate(sessionId, id, "cancelled", { reason })));
      return ids.length;
    },

    async cancelAll({ reason = "shutdown" } = {}) {
      const all = pending.listMatching(() => true);
      await Promise.all(all.map(({ id, sessionId }) => terminate(sessionId, id, "cancelled", { reason })));
      return all.length;
    },

    // Resolves after the decided proposal's terminal has been recorded (or failed to record).
    async whenSettled(id) {
      await actions.get(id)?.done;
    },
  };
  return gate;
}
