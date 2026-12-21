// Isolated live Rx sessions use the same instructions/tool set as the production Rx agent.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager } from '@earendil-works/pi-coding-agent';
import { RX_AGENT_DIR, AGENT_HOME } from '../rxAgent.js';
import { TOOL_NAMES } from '../tools.js';
import { configuredModel } from '../agentModel.js';

export async function createRxEvalSession({ customTools, model, env = process.env }) {
  const pin = configuredModel(env);
  if (!pin || model.provider !== pin.provider || model.id !== pin.id) throw new Error('Rx evaluation requires the currently pinned model');
  const instructions = await Promise.all(['AGENTS.md', 'brain.md'].map(async name => {
    const file = path.join(RX_AGENT_DIR, name); return { path: file, content: await readFile(file, 'utf8') };
  }));
  const loader = new DefaultResourceLoader({ cwd: RX_AGENT_DIR, agentDir: AGENT_HOME,
    agentsFilesOverride: () => ({ agentsFiles: instructions }), skillsOverride: () => ({ skills: [], diagnostics: [] }) });
  await loader.reload();
  const runtime = await ModelRuntime.create();
  const selected = runtime.getModel(pin.provider, pin.id);
  if (!selected) throw new Error('Unknown pinned Rx model');
  await runtime.setRuntimeApiKey(pin.provider, env.VET_EVAL_API_KEY || env.OPENROUTER_API_KEY);
  const { session } = await createAgentSession({ cwd: RX_AGENT_DIR, agentDir: AGENT_HOME, modelRuntime: runtime, resourceLoader: loader,
    sessionManager: SessionManager.inMemory(RX_AGENT_DIR), tools: TOOL_NAMES.rx, customTools });
  await session.setModel(selected);
  return session;
}
