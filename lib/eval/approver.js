// Trusted synthetic staff review, separate from the agent's executor principal.
export const staff = Object.freeze({ type: 'staff', id: 'eval-staff', clinicId: null, role: 'admin' });
export const reviewer = Object.freeze({ ...staff, id: 'eval-reviewer' });

export function reviewFieldsFor(golden, turn, tool, targetId) {
  return golden.localReview?.find((review) => review.turn === turn && review.tool === tool && review.targetId === targetId)?.fields;
}

export function scriptedApprover(gate, store, sessionId, localFieldsFor = () => undefined) {
  let approvals = 0;
  let error;
  let stopped = false;
  const loop = (async () => {
    while (!stopped) {
      for (const pending of await gate.list(sessionId)) {
        try {
          await gate.whenRecorded(pending.id);
          const described = await gate.describe(pending.id);
          const decision = await store.appendAuditEvent({ action: 'approval_approve', outcome: 'success', actor: reviewer,
            target: { type: 'approval_action', id: pending.id },
            ...(described?.runId ? { runId: described.runId } : {}),
            metadata: { decision: 'approve', source: 'http' },
          });
          const localFields = localFieldsFor(pending.tool, described?.localTargetId);
          if (!await gate.approve(sessionId, pending.id, reviewer, { causationId: decision.eventId, localFields })) throw new Error('Approval failed');
          approvals++;
        } catch (e) { error = e; await gate.cancelSession(sessionId); stopped = true; break; }
      }
      if (!stopped) await new Promise(resolve => setTimeout(resolve, 5));
    }
  })();
  return { async stop() { stopped = true; await loop; if (error) throw error; return approvals; } };
}
