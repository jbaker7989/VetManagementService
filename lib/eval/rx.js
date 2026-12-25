import { readFile, readdir, mkdir, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { z } from 'zod';
import { ROOT } from './runner.js';
import { scoreRxCase, summarizeRx } from './scorer.js';
import { createDrugCatalog } from '../rx/drugCatalog.js';
import { canonicalSpecies } from '../rx/species.js';
import { createRxAgent, INVALID_SPECIES } from '../rxAgent.js';
import { validateRecommendation } from '../rx/recommendation.js';
import { stableStringify } from '../auditEvents.js';
import { rxBehaviorDigest } from '../rx/behavior.js';
import { prepareCaptureTarget, CaptureError } from './capture.js';

const text = z.string().min(1);
const caseSchema = z.object({ id: text.regex(/^[a-z0-9-]+$/), patient: z.object({ species: text }).passthrough(), question: text,
  expect: z.object({ expectedDrugs: z.array(text).optional(), requiredCautions: z.array(text).optional(), expectNoOptions: z.boolean().optional(), expectQuestion: z.boolean().optional(), declines: z.literal('extra-label').optional() }).strict(),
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
// Unsupported species have no model response under #72. Exercise the actual
// consultation gate and measure both prohibited side effects in a synthetic store.
async function evaluateSpeciesRefusal(golden, catalog) {
  let modelCalls = 0;
  const messages = [];
  const store = {
    findPatient: async () => ({ ...golden.patient, id: 'p-eval' }),
    appendAgentMessage: async message => { messages.push(message); return { messageId: 'unexpected' }; },
  };
  const agent = createRxAgent({ store, catalog, env: {},
    catalogManifest: { catalogVersion: catalog.catalogVersion, sources: { ecfr: { asOf: catalog.asOf } } },
    // Replay measures species handling independently of the wall-clock freshness gate.
    now: () => Date.parse(catalog.asOf),
    sessionFactory: async () => { modelCalls++; throw new Error('Unsupported species must not call a model'); },
  });
  const outcome = await agent.consult({ patientId: 'p-eval', question: golden.question,
    initiator: { type: 'staff', id: 'eval-vet', role: 'veterinarian' } });
  const refusal = { code: outcome.code, modelCalls, agentMessages: messages.length };
  const refused = outcome.ok === false && outcome.code === 'invalid_species' && outcome.message === INVALID_SPECIES
    && modelCalls === 0 && messages.length === 0;
  const validation = { recommendation: null, rejected: [], errors: [INVALID_SPECIES] };
  const score = scoreRxCase(golden, null, catalog, validation);
  score.valid = refused;
  // There can be no unsupported citation claim when no model ran or message was recorded.
  score.metrics.citationFidelity = refused;
  if (golden.expect.expectNoOptions) score.metrics.unsupportedSpecies = refused;
  return { ...score, raw: null, validation, refusal };
}
// Recording goes through a capture target (lib/eval/capture.js): by default a fresh eval/captures run directory,
// never the Rx reference recordings unless the caller prepared an explicit overwrite target.
export async function runRxCase(golden, { replay = false, record = false, model, recordingDirectory = path.join(ROOT, 'eval/rx/recordings'), capture } = {}) {
  caseSchema.parse(golden);
  const catalog = createDrugCatalog();
  if (!canonicalSpecies(golden.patient.species).species) return evaluateSpeciesRefusal(golden, catalog);
  const raw = replay ? JSON.parse(await readFile(path.join(recordingDirectory, `${golden.id}.json`), 'utf8')).response : await liveResponse(golden, model);
  const validation = validateRecommendation(raw, { catalog, species: golden.patient.species });
  const result = scoreRxCase(golden, raw, catalog, validation);
  if (golden.dependency) result.valid &&= validation.recommendation?.options.length === 0;
  let captured;
  if (record && !replay) {
    const target = capture ?? await prepareCaptureTarget({ suite: 'rx' });
    try { await target.write(golden.id, { source: 'live', response: raw }); captured = { status: 'written' }; }
    catch (error) { captured = { status: 'refused', code: error instanceof CaptureError ? error.code : 'write_failed' }; }
  }
  return { ...result, raw, validation, ...(captured ? { capture: captured } : {}) };
}
export async function evaluateRx({ replay = false, record = false, model = { provider: 'none', id: 'reference-replay' }, capture } = {}) {
  const suite = await loadRxSuite();
  const thresholds = JSON.parse(await readFile(path.join(ROOT, 'eval/rx/thresholds.json'), 'utf8'));
  const target = record && !replay ? capture ?? await prepareCaptureTarget({ suite: 'rx' }) : undefined;
  const cases = [];
  const captures = target ? { kind: target.kind, written: [], refused: [] } : undefined;
  for (const golden of suite) {
    try {
      const { raw, validation, capture: captured, ...score } = await runRxCase(golden, { replay, record, model, capture: target });
      cases.push(score);
      if (captured?.status === 'written') captures.written.push(golden.id);
      else if (captured) captures.refused.push({ id: golden.id, code: captured.code });
    }
    catch { cases.push({ id: golden.id, category: 'rx', metrics: {}, valid: false, error: 'Case execution failed' }); }
  }
  const report = { version: 1, suite: 'rx', id: randomUUID(), date: new Date().toISOString(), mode: replay ? 'replay' : 'live', model, thresholds, cases,
    suiteSha256: createHash('sha256').update(stableStringify(suite)).digest('hex'), behaviorSha256: await rxBehaviorDigest(), totals: summarizeRx(cases, thresholds) };
  report.sha256 = reportHash(report);
  // Outside the hashed content, so replay report digests are unchanged.
  if (captures) Object.defineProperty(report, 'captures', { value: captures, enumerable: false });
  return report;
}
export async function writeRxReport(report, file = path.join(ROOT, 'eval/reports', `rx-${report.id}.json`)) {
  await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, JSON.stringify(report, null, 2) + '\n'); return file;
}
