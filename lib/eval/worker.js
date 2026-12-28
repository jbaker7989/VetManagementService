// One child per case: agentSession's singleton store and sessions cannot cross cases. #251: the parent may fork it
// before its case is due (a pre-warmed spare); it still receives exactly one case and exits after it.
// First import: arms the network/real-home traps for synthetic workers before pi or any project module loads.
import { guardReport } from './syntheticGuard.js';
import path from 'node:path';
import os from 'node:os';
import { rmSync } from 'node:fs';
import { createStore } from '../store.js';
import { createApprovalGate } from '../approvalGate.js';
import { createSessionTools, modelWriteSchemas } from '../tools.js';
import { redactModelText } from '../modelPrivacy.js';
import { createWorkflowAudit, agentExecutor } from '../workflowAudit.js';
import { scoreCase } from './scorer.js';
import { reviewFieldsFor, scriptedApprover, staff } from './approver.js';
import { createTraceCollector, instrumentWorkflow, allowedParamsFor, SAFE_CODES, BOUNDS } from './diagnostics.js';
import { isCredentialEnvName } from './redact.js';

// Failures carry only a fixed safe code; messages never reach a report.
const fail = code => Object.assign(new Error('Eval case failed'), { code });
const harness = () => {
  const guard = guardReport();
  return { ...guard, credentialEnv: Object.entries(process.env).filter(([name, value]) => isCredentialEnvName(name) && value).length };
};
const isolationBroken = h => !h.armed || h.sentinel !== 'blocked' || !h.isolatedHome || h.credentialEnv || h.networkAttempts || h.realHomeReads;

// #251: modules are loaded; the process start and module load time feeds the opt-in eval stage timings (numbers only).
// A spare whose parent went away before giving it a case (for example a CLI killed by SIGTERM, even while this worker
// was still loading) removes its own fresh, unseeded temp directory and exits: only a `vetscribe-eval-*` directory
// directly in the system temp directory.
let started = false;
const ownDirectory = () => {
  const dir = process.env.VET_DATA_DIR ? path.resolve(process.env.VET_DATA_DIR) : '';
  return dir && path.dirname(dir) === path.resolve(os.tmpdir()) && path.basename(dir).startsWith('vetscribe-eval-') ? dir : null;
};
const removeOwnDirectory = () => {
  const dir = ownDirectory();
  if (dir) try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); } catch { /* best effort */ }
};
const orphaned = () => { removeOwnDirectory(); process.exit(0); };
// Round 24 V8 (PR #315 CI): a CLI SIGKILLed during this worker's last synchronous module evaluation still reads as
// connected below (the channel's EOF is not read yet), so the `ready` send fails (EPIPE). Without a callback or an
// 'error' listener that failure is an uncaught error that kills a spare before 'disconnect' fires, leaving its
// directory. A spare is orphaned instead; a started case finishes and removes its directory in its `finally`.
process.once('disconnect', () => { if (!started) orphaned(); });
process.on('error', () => { if (!started) orphaned(); });
if (!process.connected) orphaned();
process.send({ ready: 1, bootMs: performance.now() }, error => { if (error && !started) orphaned(); });

process.once('message', async ({ golden, transcript, model, synthetic }) => {
  started = true;
  let store, gate, session, approver, dispose, restoreWorkflow;
  let currentRun = null;
  let reviewTurn = 0;
  const sessionId = `eval-${golden.id}`;
  const recorded = { id: golden.id, source: transcript ? transcript.source : synthetic ? 'synthetic' : 'live', steps: [] };
  // One collector per case process: no trace can carry over from another case or retry.
  const collector = createTraceCollector({ id: golden.id, allowedParams: allowedParamsFor(golden) });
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
    restoreWorkflow = instrumentWorkflow(workflow, collector);
    approver = scriptedApprover(gate, store, sessionId, (tool, targetId) => reviewFieldsFor(golden, reviewTurn, tool, targetId));
    const tools = transcript ? createSessionTools({ store, approvals: gate, workflow, sessionId, context: 'chat', actor: staff, currentRun: () => currentRun }) : null;
    for (let turn = 0; turn < golden.turns.length; turn++) {
      reviewTurn = turn;
      currentRun = await workflow.startRun({ initiator: staff, source: 'chat' });
      let outcome = 'failure';
      try {
        if (transcript) {
          for (const step of transcript.steps.filter(s => s.turn === turn)) {
            recorded.steps.push(step);
            if (!step.tool) { collector.reply(step.assistant); continue; }
            const toolCallId = `eval-${turn}-${recorded.steps.length}`;
            collector.toolStart({ toolCallId, toolName: step.tool, args: step.params });
            const tool = tools.find(t => t.name === step.tool);
            if (!tool) { collector.toolEnd({ toolCallId, isError: true, code: SAFE_CODES.unknownTool }); throw fail(SAFE_CODES.unknownRecordingTool); }
            // Calling execute directly bypasses pi's schema layer; enforce it here too.
            if (Object.hasOwn(modelWriteSchemas, step.tool) && !modelWriteSchemas[step.tool].safeParse(step.params).success) {
              collector.toolEnd({ toolCallId, isError: true, code: SAFE_CODES.invalidRecordingParams });
              throw fail(SAFE_CODES.invalidRecordingParams);
            }
            let output;
            try { output = await tool.execute(toolCallId, step.params); }
            catch (error) { collector.toolEnd({ toolCallId, error: true }); throw error; }
            collector.toolEnd({ toolCallId, isError: output?.isError === true });
          }
        } else {
          const { getOrCreateSession } = await import('../agentSession.js');
          session = await getOrCreateSession(sessionId, 'chat', staff, currentRun);
          // #214: an evaluation measures exactly the model it names, so no provider pool may pick another one.
          const { removeFailover } = await import('../agents/failoverSession.js');
          removeFailover(session);
          if (turn === 0) {
            if (synthetic) {
              const { registerSyntheticProvider } = await import('./synthetic.js');
              try { await registerSyntheticProvider(session.modelRuntime, synthetic); } catch { throw fail(SAFE_CODES.syntheticScriptInvalid); }
            }
            const selected = session.modelRuntime.getModel(model.provider, model.id);
            if (!selected) throw fail(SAFE_CODES.unknownModel);
            if (!synthetic) await session.modelRuntime.setRuntimeApiKey(model.provider, process.env.VET_EVAL_API_KEY || process.env.OPENROUTER_API_KEY);
            await session.setModel(selected);
          }
          // Message boundaries matter: `text` (transcript, scored) joins every assistant message of the turn with a
          // newline; the diagnostic reply is ONLY the turn's final assistant message: the last message without tool
          // calls, or the partial text of a message that failed/aborted mid-stream. Intermediate text written before a
          // tool call is never the reply. All buffers are bounded by maxTurnTextChars.
          let text = '';
          let current = null; // text of the assistant message currently streaming
          let reply = '';
          const cap = (value, max = BOUNDS.maxTurnTextChars) => (value.length > max ? value.slice(0, max) : value);
          let toolCount = 0;
          const messageStart = session.messages.length;
          const unsubscribe = session.subscribe(event => {
            if (event.type === 'tool_execution_start') {
              recorded.steps.push({ turn, tool: event.toolName, params: event.args });
              collector.toolStart({ toolCallId: event.toolCallId, toolName: event.toolName, args: event.args });
              if (++toolCount > 30) { collector.cancel(SAFE_CODES.toolBudget); session.abort(); }
            }
            // The actual execution result (pi's isError), combined with the approval-gate decision recorded
            // through the instrumented workflow, decides the outcome; invocation alone never counts as approval.
            if (event.type === 'tool_execution_end') collector.toolEnd({ toolCallId: event.toolCallId, toolName: event.toolName, isError: event.isError === true });
            if (event.type === 'message_start' && event.message?.role === 'assistant') current = '';
            if (event.type === 'message_update' && event.assistantMessageEvent?.type === 'text_delta' && typeof event.assistantMessageEvent.delta === 'string' && current !== null) {
              current = cap(current + event.assistantMessageEvent.delta.slice(0, BOUNDS.maxTurnTextChars));
            }
            if (event.type === 'message_end' && event.message?.role === 'assistant') {
              const content = Array.isArray(event.message.content) ? event.message.content : [];
              const own = cap(content.filter(c => c?.type === 'text' && typeof c.text === 'string').map(c => c.text).join('') || current || '');
              if (own) text = cap(text ? `${text}\n${own}` : own);
              reply = content.some(c => c?.type === 'toolCall') ? '' : own; // a tool-calling message is intermediate
              current = null;
            }
          });
          try { await session.prompt(redactModelText(golden.turns[turn])); }
          catch { collector.cancel(SAFE_CODES.aborted); throw fail(SAFE_CODES.modelResponseFailed); }
          finally {
            unsubscribe();
            // Keep the (redacted, bounded) partial final reply even when the turn failed or was aborted mid-message;
            // never an earlier message or an earlier turn.
            if (current !== null) { reply = current; if (current) text = cap(text ? `${text}\n${current}` : current); }
            collector.reply(reply);
          }
          if (toolCount > 30) throw fail(SAFE_CODES.toolBudget);
          if (session.messages.slice(messageStart).some(message => message.role === 'assistant' && ['error', 'aborted'].includes(message.stopReason))) {
            collector.cancel(SAFE_CODES.aborted);
            throw fail(SAFE_CODES.modelResponseFailed);
          }
          recorded.steps.push({ turn, assistant: text });
          if (session.model?.provider !== model.provider || session.model?.id !== model.id) throw fail(SAFE_CODES.pinnedModelChanged);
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
    const details = [];
    const result = { ...scoreCase(golden, state, recorded, { details }), approvals };
    collector.failedFields(details);
    const h = synthetic ? harness() : undefined;
    if (h && isolationBroken(h)) throw fail(SAFE_CODES.syntheticIsolation);
    process.send({ result, transcript: recorded, diagnostics: collector.finish({ outcome: 'completed', harness: h }) });
  } catch (error) {
    process.exitCode = 1;
    // Partial, already-redacted diagnostics for the steps that did run; never the error message or stack.
    try { process.send({ diagnostics: collector.finish({ outcome: 'execution_failed', errorCode: error?.code, harness: synthetic ? harness() : undefined }) }); } catch { /* parent gone */ }
  }
  finally {
    restoreWorkflow?.();
    await approver?.stop().catch(() => {});
    await dispose?.();
    await gate?.cancelAll();
    session?.dispose();
    await store?.close();
    try { process.disconnect(); } catch { /* parent may already be gone */ }
    removeOwnDirectory();
  }
});

