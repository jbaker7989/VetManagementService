// Derived conversation summaries. Permanent message content/hash canonicalisation is unchanged.
import { isToken } from './auditEvents.js';

// The second envelope is the pre-MA-24 wording, still present in stored rows.
const REQUEST_ENVELOPES = ['Consultation request from Ask Rx.', 'Consultation request from the clinic agent.', 'Draft request from the clinic workflow.'];

export function conversationSummary(message, context = {}) {
  let patientId = context.patientId ?? null;
  let visitId = context.visitId ?? null;
  // Only the fixed server-generated envelope supplies context; never scan the question/model text.
  if (message.kind === 'request' && REQUEST_ENVELOPES.some((line) => message.content.startsWith(`${line}\n`))) {
    const lines = message.content.split('\n', 5);
    const patient = /^Patient id: (.+)$/.exec(lines[2] ?? '')?.[1];
    const visit = /^Visit id: (.+)$/.exec(lines[3] ?? '')?.[1];
    if (isToken(patient)) patientId = patient;
    if (visit !== 'none given' && isToken(visit)) visitId = visit;
  }
  let outcome = message.kind === 'error' ? 'failure' : message.kind === 'request' ? 'pending' : 'success';
  if (message.kind === 'validation') {
    try { if (JSON.parse(message.content).errors?.length) outcome = 'pending'; } catch { outcome = 'pending'; }
  }
  return { conversationId: message.conversationId, runId: message.runId, fromAgent: message.fromAgent,
    toAgent: message.toAgent, patientId, visitId, initiator: message.initiator, outcome,
    startedAt: message.createdAt, lastSeq: message.seq };
}
