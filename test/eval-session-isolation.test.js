// #40 review extension: the clinical agent session's instructions come ONLY from agent-home/AGENTS.md and
// agent-home/brain/brain.md (no ancestor AGENTS.md/CLAUDE.md such as the repository's developer instructions), and
// the eval diagnostic reply is the turn's final assistant message. Real installed pi loader/session, deterministic
// faux provider, network trapped, isolated HOME. No paid or live provider calls. All data synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { loadSuite, ROOT } from '../lib/eval/runner.js';
import { SYNTHETIC_GUARD_FLAG } from '../lib/eval/syntheticGuard.js';

const run = promisify(execFile);
const tmp = async t => { const dir = await mkdtemp(path.join(os.tmpdir(), 'vet-session-iso-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir; };
const AGENT_HOME = path.join(ROOT, 'agent-home');
const TRUSTED = [path.join(AGENT_HOME, 'AGENTS.md'), path.join(AGENT_HOME, 'brain', 'brain.md')];
const CHAT_TOOLS = ['find_patient', 'list_patients', 'list_visits', 'upsert_patient', 'upsert_visit'];

// Child: guard armed by argv before anything loads; context-file probes recorded; isolated HOME/data dir.
const CHILD = String.raw`
import fs from 'node:fs';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
const cfg = JSON.parse(process.env.ISO_CONFIG);
await import(cfg.guard);
const NAMES = new Set(['AGENTS.override.md', 'AGENTS.md', 'AGENTS.MD', 'CLAUDE.md', 'CLAUDE.MD']);
const probes = [];
for (const name of ['existsSync', 'statSync', 'readFileSync', 'lstatSync']) {
  const original = fs[name];
  fs[name] = function (p, ...rest) { if (typeof p === 'string' && NAMES.has(path.basename(p)) && path.dirname(path.resolve(p)) !== cfg.agentHome) probes.push(name + ' ' + p); return original.call(this, p, ...rest); };
}
syncBuiltinESMExports();
const agent = await import(cfg.agentSession);
const out = { probes };
if (cfg.mode === 'unit') {
  out.files = (await agent.trustedInstructions()).map(f => ({ path: f.path, head: f.content.split('\n')[0] }));
} else {
  const ai = await import(cfg.piAi);
  const staff = { type: 'staff', id: 'eval-staff', clinicId: null, role: 'admin' };
  const session = await agent.getOrCreateSession('iso', 'chat', staff, null);
  const faux = ai.fauxProvider({ provider: 'iso-faux', models: [{ id: 'm' }] });
  session.modelRuntime.registerNativeProvider(faux.provider);
  await session.setModel(session.modelRuntime.getModel('iso-faux', 'm'));
  const seen = [];
  faux.setResponses([(context) => { seen.push(context.messages.filter(m => m.role === 'system').map(m => [typeof m.content === 'string' ? m.content : (m.content ?? []).map(c => c.text ?? '').join(''), ...Object.values(m.sections ?? {}).filter(v => typeof v === 'string')].join('\n')).join('\n')); return ai.fauxAssistantMessage('ok'); }]);
  await session.prompt('hello');
  out.agentsFiles = session.resourceLoader.getAgentsFiles().agentsFiles.map(f => f.path);
  out.systemPrompt = session.systemPrompt;
  out.providerPrompt = seen[0] ?? '';
  out.tools = session.getActiveToolNames().sort();
  session.dispose();
  await agent.store.close();
}
const { guardReport } = await import(cfg.guard);
out.guard = guardReport();
process.stdout.write(JSON.stringify(out) + '\n');
`;
async function child(t, mode) {
  const dir = await tmp(t);
  const home = path.join(dir, 'home');
  await mkdir(path.join(home, '.pi/agent'), { recursive: true });
  await mkdir(path.join(dir, 'data'));
  await writeFile(path.join(dir, 'data/patients.json'), '[]');
  await writeFile(path.join(dir, 'data/visits.json'), '[]');
  const piDir = path.join(ROOT, 'node_modules/@earendil-works/pi-coding-agent');
  const cfg = { mode, agentHome: AGENT_HOME, guard: new URL('../lib/eval/syntheticGuard.js', import.meta.url).href,
    agentSession: new URL('../lib/agentSession.js', import.meta.url).href,
    piAi: pathToFileURL([path.join(piDir, 'node_modules/@earendil-works/pi-ai/dist/index.js'), path.join(ROOT, 'node_modules/@earendil-works/pi-ai/dist/index.js')].find(f => existsSync(f))).href };
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|^PI_|^VET_/i.test(k)));
  const { stdout } = await run(process.execPath, ['--input-type=module', '-e', CHILD, '--', SYNTHETIC_GUARD_FLAG, os.homedir()], { cwd: ROOT, timeout: 60000,
    env: { ...env, HOME: home, PI_CODING_AGENT_DIR: path.join(home, '.pi/agent'), VET_DATA_DIR: path.join(dir, 'data'), VET_CLINIC_ID: '', BACKUP_INTERVAL_MS: '0', ISO_CONFIG: JSON.stringify(cfg) } });
  return JSON.parse(stdout.trim().split('\n').at(-1));
}

test('40 session unit: trusted clinical instructions are exactly agent-home AGENTS.md and brain.md, read without ancestor probes', async t => {
  const out = await child(t, 'unit');
  assert.deepEqual(out.files.map(f => f.path), TRUSTED);
  assert.equal(out.files[0].head, (await readFile(TRUSTED[0], 'utf8')).split('\n')[0]);
  assert.equal(out.files[1].head, (await readFile(TRUSTED[1], 'utf8')).split('\n')[0]);
  assert.deepEqual(out.probes, [], 'no AGENTS/CLAUDE file outside agent-home is even probed');
});

test('40 session integration: the installed pi session and provider see only trusted instructions and the exact chat tools', async t => {
  const out = await child(t, 'session');
  const developer = (await readFile(path.join(ROOT, 'AGENTS.md'), 'utf8')).split('\n')[0]; // "# VetScribe development instructions"
  assert.deepEqual(out.agentsFiles, TRUSTED);
  for (const prompt of [out.systemPrompt, out.providerPrompt]) {
    assert.ok(prompt.includes((await readFile(TRUSTED[0], 'utf8')).split('\n')[0]), 'clinic AGENTS.md present');
    assert.ok(prompt.includes((await readFile(TRUSTED[1], 'utf8')).trim().split('\n')[0]), 'brain present');
    assert.equal(prompt.includes(developer), false, 'repository developer AGENTS.md absent');
    assert.equal(prompt.includes('constitution'), false);
  }
  assert.deepEqual(out.tools, CHAT_TOOLS);
  assert.deepEqual(out.probes, [], 'ancestor context is never read');
  assert.equal(out.guard.networkAttempts, 0);
  assert.equal(out.guard.realHomeReads, 0);
  assert.equal(out.guard.checkoutContextReads, 0);
});

test('40 session end-to-end: synthetic CLI reply is only the final assistant message; failed turns keep only their own partial text', { timeout: 180000 }, async t => {
  const dir = await tmp(t);
  const suite = await loadSuite();
  const cases = path.join(dir, 'cases');
  await mkdir(cases);
  for (const id of ['intake-new-rabbit', 'treatment-multiple-turns']) await writeFile(path.join(cases, `${id}.json`), JSON.stringify(suite.find(c => c.id === id)));
  const followup = suite.find(c => c.id === 'treatment-multiple-turns');
  assert.ok(followup.turns.length >= 2, 'a multi-turn case: earlier turns must not leak into the failed turn');
  const script = path.join(dir, 'script.json');
  const text = s => ({ type: 'text', text: s });
  const tool = (name, args) => ({ type: 'toolCall', name, arguments: args });
  // Every turn but the last completes with a distinctive PRIOR-TURN reply; the last turn's final message fails.
  const followupScript = [];
  for (let i = 0; i < followup.turns.length - 1; i++) followupScript.push({ content: [text(`PRIOR-TURN-${i} final answer.`)] });
  followupScript.push({ content: [text('INTERMEDIATE-LAST-TURN before lookup'), tool('list_patients', {})] });
  followupScript.push({ content: [text('Partial final reply, call 555-0123')], stopReason: 'error' });
  await writeFile(script, JSON.stringify({ version: 1, cases: {
    'intake-new-rabbit': [
      { content: [text('INTERMEDIATE-TEXT checking records, owner 555-0199'), tool('list_patients', {})] },
      { content: [text('SECOND-INTERMEDIATE'), tool('find_patient', { name: 'Clover' })] },
      { content: [text('Final answer only.')] },
    ],
    'treatment-multiple-turns': followupScript,
  } }));
  const report = path.join(dir, 'report.json');
  const out = await run(process.execPath, ['scripts/eval.js', '--synthetic', script, '--cases', cases, '--report', report], { cwd: ROOT, timeout: 170000,
    env: { ...process.env, EVAL_MAX_CASES: '', VET_AGENT_PROVIDER: '', VET_AGENT_MODEL: '', VET_EVAL_MODEL: '' } }).catch(e => e);
  assert.equal(out.code, 1);
  const raw = await readFile(report, 'utf8');
  assert.doesNotMatch(raw, /INTERMEDIATE|PRIOR-TURN|555-0199|555-0123/);
  const diag = Object.fromEntries(JSON.parse(raw).diagnostics.cases.map(c => [c.id, c]));
  assert.deepEqual(diag['intake-new-rabbit'].reply, { text: 'Final answer only.', length: 'Final answer only.'.length, truncated: false });
  assert.deepEqual(diag['intake-new-rabbit'].tools.map(x => x.name), ['list_patients', 'find_patient']);
  const failed = diag['treatment-multiple-turns'];
  assert.equal(failed.outcome, 'execution_failed');
  assert.equal(failed.errorCode, 'model_response_failed');
  assert.equal(failed.reply.text, 'Partial final reply, call [redacted]', 'only the failed final message, not earlier messages or turns');
  // Honest harness evidence against the operator's real HOME: no unintended context reads at all.
  for (const c of Object.values(diag)) {
    assert.equal(c.harness.checkoutContextReads, 0, c.id);
    assert.equal(c.harness.realHomeReads, 0, c.id);
    assert.equal(c.harness.networkAttempts, 0, c.id);
  }
});
