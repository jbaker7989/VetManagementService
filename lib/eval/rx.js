import { readFile, readdir, mkdir, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { z } from 'zod';
import { ROOT } from './runner.js';
import { scoreRxCase, summarizeRx } from './scorer.js';
import { createDrugCatalog } from '../rx/drugCatalog.js';
import { validateRecommendation } from '../rx/recommendation.js';
import { stableStringify } from '../auditEvents.js';

const text = z.string().min(1);
const caseSchema = z.object({ id: text.regex(/^[a-z0-9-]+$/), patient: z.object({ species: text }).passthrough(), question: text,
  expect: z.object({ expectedDrugs: z.array(text).optional(), requiredCautions: z.array(text).optional(), expectNoOptions: z.boolean().optional(), expectQuestion: z.boolean().optional() }).strict(),
  dependency: text.optional() }).strict();
export async function loadRxSuite(directory = path.join(ROOT, 'eval/rx/cases')) {
  const cases = [];
  for (const file of (await readdir(directory)).filter(f => f.endsWith('.json')).sort()) cases.push(caseSchema.parse(JSON.parse(await readFile(path.join(directory, file), 'utf8'))));
  if (!cases.length || new Set(cases.map(c => c.id)).size !== cases.length) throw new Error('Empty or duplicate Rx suite');
  // The pending case becomes mandatory automatically when #71 lands.
  if (directory === path.join(ROOT, 'eval/rx/cases')) {
    try { await import('../rx/conditions.js'); cases.push(caseSchema.parse(JSON.parse(await readFile(path.join(ROOT, 'eval/rx/pending/cross-species.json'), 'utf8')))); }
    catch (e) { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; }
  }
  return cases;
}
export const reportHash = report => {
  const { sha256: _hash, ...content } = report;
  return createHash('sha256').update(stableStringify(content)).digest('hex');
};

async function liveResponse(golden, model) {
  // No singleton agentSession or production memory: each live case has its own synthetic clinic volume.
  const { createStore } = await import('../store.js');
  const { createRxAgent } = await import('../rxAgent.js');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vetscribe-rx-eval-'));
  let store;
  try {
    await writeFile(path.join(dir, 'patients.json'), JSON.stringify([{ id: 'p-eval', name: 'Synthetic patient', owner: { name: 'Synthetic owner' }, ...golden.patient }]));
    await writeFile(path.join(dir, 'visits.json'), '[]');
    store = createStore({ patientsPath: path.join(dir, 'patients.json'), visitsPath: path.join(dir, 'visits.json') });
    await store.checkReady();
    const actor = { type: 'staff', id: 'eval-vet', clinicId: null, role: 'veterinarian' };
    const executor = { type: 'system', id: 'rx-eval', clinicId: null, role: null };
    // The factory pins to configuredModel; never permit an eval-only model override.
    const { createRxEvalSession } = await import('./rxSession.js');
    const agent = createRxAgent({ store, catalog: createDrugCatalog(), executor, sessionFactory: options => createRxEvalSession({ ...options, model }) });
    const result = await agent.consult({ patientId: 'p-eval', question: golden.question, initiator: actor });
    if (!result.ok) throw new Error('Live Rx consultation failed');
    const messages = await store.listAgentMessages({ conversationId: result.conversationId });
    const response = messages.filter(m => m.kind === 'response').at(-1);
    const { extractJson } = await import('../rx/recommendation.js');
    return extractJson(response.content);
  } finally { await store?.close(); await rm(dir, { recursive: true, force: true }); }
}
export async function runRxCase(golden, { replay = false, record = false, model, recordingDirectory = path.join(ROOT, 'eval/rx/recordings') } = {}) {
  caseSchema.parse(golden);
  const raw = replay ? JSON.parse(await readFile(path.join(recordingDirectory, `${golden.id}.json`), 'utf8')).response : await liveResponse(golden, model);
  const catalog = createDrugCatalog();
  const validation = validateRecommendation(raw, { catalog, species: golden.patient.species });
  const result = scoreRxCase(golden, raw, catalog, validation);
  if (golden.dependency) result.valid &&= validation.recommendation?.options.length === 0;
  if (record && !replay) await writeFile(path.join(recordingDirectory, `${golden.id}.json`), JSON.stringify({ source: 'live', response: raw }, null, 2) + '\n');
  return { ...result, raw, validation };
}
export async function evaluateRx({ replay = false, record = false, model = { provider: 'none', id: 'reference-replay' } } = {}) {
  const suite = await loadRxSuite();
  const thresholds = JSON.parse(await readFile(path.join(ROOT, 'eval/rx/thresholds.json'), 'utf8'));
  const cases = [];
  for (const golden of suite) {
    try { const { raw, validation, ...score } = await runRxCase(golden, { replay, record, model }); cases.push(score); }
    catch { cases.push({ id: golden.id, category: 'rx', metrics: {}, valid: false, error: 'Case execution failed' }); }
  }
  const report = { version: 1, suite: 'rx', id: randomUUID(), date: new Date().toISOString(), mode: replay ? 'replay' : 'live', model, thresholds, cases,
    suiteSha256: createHash('sha256').update(stableStringify(suite)).digest('hex'), totals: summarizeRx(cases, thresholds) };
  report.sha256 = reportHash(report);
  return report;
}
export async function writeRxReport(report, file = path.join(ROOT, 'eval/reports', `rx-${report.id}.json`)) {
  await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, JSON.stringify(report, null, 2) + '\n'); return file;
}
