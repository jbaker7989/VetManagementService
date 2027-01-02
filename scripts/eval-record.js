// #214 HA-10 (K2): the trusted command that records a saved live evaluation report as evidence that its model may serve.
//   npm run eval:record -- --suite clinical|rx|<draft agent id> <report.json>
// It opens the operator-selected clinic store (absolute VET_DATA_DIR, the configured storage, VET_CLINIC_ID when bound),
// verifies the report (lib/eval/clinicalReport.js recordClinicalReport, lib/rx/enablement.js recordRxReport) and appends
// it to the clinic's protected agent-message log. There is no HTTP route for this. Recording a report enables nothing
// by itself for Rx: the clinic admin's switch still decides (#156). Output names the suite, report id and model only.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = 'Usage: npm run eval:record -- --suite clinical|rx|bill-draft|visit-summary|owner-reminder|triage <report.json>';
// #163 MA-32: a draft agent's suite id is its agent id; only registered suites (lib/eval/specialists/index.js) record.
const SPECIALIST_IDS = ['bill-draft', 'visit-summary', 'owner-reminder', 'triage'];

export async function main(args = process.argv.slice(2), env = process.env) {
  let suite;
  let file;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--suite' && args[i + 1]) suite = args[++i];
    else if (!file && !args[i].startsWith('--')) file = args[i];
    else throw new Error(USAGE);
  }
  if (![...SPECIALIST_IDS, 'clinical', 'rx'].includes(suite) || !file) throw new Error(USAGE);
  const report = JSON.parse(await readFile(path.resolve(file), 'utf8'));
  const dir = env.VET_DATA_DIR;
  if (!dir || !path.isAbsolute(dir)) throw new Error('Recording requires absolute VET_DATA_DIR');
  const { createStore } = await import('../lib/store.js');
  const { configuredAuthority } = await import('../lib/storage/select.js');
  const { createClinicIdentity } = await import('../lib/clinicIdentity.js');
  const store = createStore({ patientsPath: path.join(dir, 'patients.json'), visitsPath: path.join(dir, 'visits.json'), authority: configuredAuthority(env) });
  try {
    await store.checkReady();
    const clinicId = createClinicIdentity(env).clinicId;
    if (clinicId) await store.bindClinic(clinicId);
    const actor = { type: 'system', id: `${suite}-eval`, clinicId, role: null };
    if (suite === 'clinical') {
      const { recordClinicalReport } = await import('../lib/eval/clinicalReport.js');
      await recordClinicalReport({ store, report, actor });
    } else if (SPECIALIST_IDS.includes(suite)) {
      // Recording enables nothing by itself: the clinic admin still switches the agent on (#163).
      const { recordSpecialistReport } = await import('../lib/eval/specialistReport.js');
      if (report?.agentId !== suite) throw new Error('A complete passing live specialist report is required');
      await recordSpecialistReport({ store, report, actor });
    } else {
      const { recordRxReport } = await import('../lib/rx/enablement.js');
      await recordRxReport({ store, report, actor });
    }
  } finally { await store.close?.(); }
  console.log(`Recorded ${suite} report ${report.id} for ${report.model.provider}/${report.model.id}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.join(ROOT, 'scripts/eval-record.js')) {
  main().catch(error => {
    // Fixed text only: no paths, report content or provider detail.
    const known = error?.message === USAGE || /^Recording requires|passing live/.test(error?.message ?? '');
    console.error(known ? error.message : 'Recording failed; check the report file, VET_DATA_DIR and the storage configuration.');
    process.exitCode = 1;
  });
}
