// #40: deterministic SYNTHETIC provider for exercising the real live worker path (agent session, typed tools,
// approval gate, audited workflow) without any network or paid model call. The script is JSON data only: per case
// id, the ordered assistant messages the scripted model returns. Reports and captures from it are labelled
// mode "synthetic" / source "synthetic"; they are harness evidence, never model-quality evidence.
import { readFile } from 'node:fs/promises';
import { z } from 'zod';

export const SYNTHETIC_MODEL = Object.freeze({ provider: 'eval-synthetic', id: 'scripted' });
const MAX_SCRIPT_BYTES = 1024 * 1024;
const block = z.union([
  z.object({ type: z.literal('text'), text: z.string().max(20000) }).strict(),
  z.object({ type: z.literal('toolCall'), name: z.string().min(1).max(100), arguments: z.record(z.string(), z.unknown()) }).strict(),
]);
const message = z.object({ content: z.array(block).min(1).max(20), stopReason: z.enum(['stop', 'length', 'toolUse', 'error']).optional() }).strict();
const scriptSchema = z.object({ version: z.literal(1), cases: z.record(z.string().regex(/^[a-z0-9][a-z0-9-]*$/), z.array(message).max(100)) }).strict();

export async function loadSyntheticScript(file) {
  const raw = await readFile(file, 'utf8');
  if (Buffer.byteLength(raw) > MAX_SCRIPT_BYTES) throw new Error('Synthetic script too large');
  const script = scriptSchema.parse(JSON.parse(raw));
  return { responsesFor: id => structuredClone(Object.hasOwn(script.cases, id) ? script.cases[id] : []) };
}

// Registers the scripted provider on one session's model runtime (in the per-case worker process only).
export async function registerSyntheticProvider(runtime, responses) {
  const messages = z.array(message).parse(responses ?? []);
  // pi-ai is the provider layer pi-coding-agent itself depends on (same pinned version); loaded only here.
  const { fauxProvider, fauxAssistantMessage, fauxText, fauxToolCall } = await import('@earendil-works/pi-ai');
  const faux = fauxProvider({ provider: SYNTHETIC_MODEL.provider, models: [{ id: SYNTHETIC_MODEL.id, name: 'Synthetic scripted eval model' }] });
  runtime.registerNativeProvider(faux.provider);
  faux.setResponses(messages.map(m => fauxAssistantMessage(m.content.map(b => (b.type === 'text' ? fauxText(b.text) : fauxToolCall(b.name, b.arguments))), m.stopReason ? { stopReason: m.stopReason } : undefined)));
  return faux;
}
