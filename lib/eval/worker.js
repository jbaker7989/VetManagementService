// One child per case: agentSession's singleton store and sessions cannot cross cases.
import path from 'node:path';
import { z } from 'zod';
import { createStore } from '../store.js';
import { createApprovalGate } from '../approvalGate.js';
import { createSessionTools } from '../tools.js';
import { patientFields, visitFields } from '../schema.js';
import { createWorkflowAudit, agentExecutor } from '../workflowAudit.js';
import { scoreCase } from './scorer.js';
import { scriptedApprover, staff } from './approver.js';

process.once('message', async ({ golden, transcript, model }) => {
  let store, gate, session, approver, dispose;
  let currentRun = null;
  const sessionId = `eval-${golden.id}`;
  const recorded = { id: golden.id, source: transcript ? transcript.source : 'live', steps: [] };
  try {
    let workflow;
    if (transcript) {
      store = createStore({ patientsPath: path.join(process.env.VET_DATA_DIR, 'patients.json'), visitsPath: path.join(process.env.VET_DATA_DIR, 'visits.json') });
      workflow = createWorkflowAudit({ dataStore: store, executor: agentExecutor(null) });
      gate = createApprovalGate({ store, workflow });
    } else {
      const agent = await import('../agentSession.js');
      ({ store, approvalGate: gate, workflow } = agent);
      dispose = () => agent.disposeSession(sessionId);
    }
    await store.checkReady();
    approver = scriptedApprover(gate, store, sessionId);
    const tools = transcript ? createSessionTools({ store, approvals: gate, workflow, sessionId, context: 'chat', actor: staff, currentRun: () => currentRun }) : null;
    for (let turn = 0; turn < golden.turns.length; turn++) {
      currentRun = await workflow.startRun({ initiator: staff, source: 'chat' });
      let outcome = 'failure';
      try {
        if (transcript) {
          for (const step of transcript.steps.filter(s => s.turn === turn)) {
            recorded.steps.push(step);
            if (!step.tool) continue;
            const tool = tools.find(t => t.name === step.tool);
            if (!tool) throw new Error('Unknown recording tool');
            // Calling execute directly bypasses pi's schema layer; enforce it here too.
            if (step.tool.startsWith('upsert_')) z.object(step.tool === 'upsert_patient' ? patientFields : visitFields).strict().parse(step.params);
            await tool.execute(`eval-${turn}-${recorded.steps.length}`, step.params);
          }
        } else {
          const { getOrCreateSession } = await import('../agentSession.js');
          session = await getOrCreateSession(sessionId, 'chat', staff, currentRun);
          if (turn === 0) {
            const selected = session.modelRuntime.getModel(model.provider, model.id);
            if (!selected) throw new Error('Unknown pinned model');
            await session.modelRuntime.setRuntimeApiKey(model.provider, process.env.VET_EVAL_API_KEY || process.env.OPENROUTER_API_KEY);
            await session.setModel(selected);
          }
          let text = '';
          let toolCount = 0;
          const messageStart = session.messages.length;
          const unsubscribe = session.subscribe(event => {
            if (event.type === 'tool_execution_start') {
              recorded.steps.push({ turn, tool: event.toolName, params: event.args });
              if (++toolCount > 30) session.abort();
            }
            if (event.type === 'message_update' && event.assistantMessageEvent?.type === 'text_delta') text += event.assistantMessageEvent.delta;
          });
          try { await session.prompt(golden.turns[turn]); }
          finally { unsubscribe(); }
          if (toolCount > 30) throw new Error('Eval tool budget exceeded');
          if (session.messages.slice(messageStart).some(message => message.role === 'assistant' && ['error', 'aborted'].includes(message.stopReason))) throw new Error('Model response failed');
          recorded.steps.push({ turn, assistant: text });
          if (session.model?.provider !== model.provider || session.model?.id !== model.id) throw new Error('Pinned model changed');
        }
        outcome = 'success';
      } finally { await workflow.endRun(currentRun, { outcome }); }
    }
    const approvals = await approver.stop(); approver = null;
    // These are synthetic local fixtures. Use the existing workflow disclosure helper
    // so final scorer reads are durable too, without putting clinical values in logs.
    const run = await workflow.startRun({ initiator: staff, source: 'chat' });
    const state = {};
    for (const [collection, tool, read] of [['patients', 'list_patients', () => store.listPatients()], ['visits', 'list_visits', () => store.listVisits()]]) {
      const operation = await workflow.toolStart(run, { tool, toolCallId: `score-${collection}` });
      state[collection] = await workflow.disclose(run, operation, { collection, read, idsOf: rows => rows.map(r => r.id) });
    }
    await workflow.endRun(run, { outcome: 'success' });
    const result = { ...scoreCase(golden, state, recorded), approvals };
    process.send({ result, transcript: recorded });
  } catch { process.exitCode = 1; }
  finally {
    await approver?.stop().catch(() => {});
    await dispose?.();
    await gate?.cancelAll();
    session?.dispose();
    await store?.close();
    process.disconnect();
  }
});
