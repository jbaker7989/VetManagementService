// #74 BROWSER: the real public/app.js and public/rx.js in headless Chrome (QA_CHROME) over a scripted fetch.
// No Ask Rx button for a patient recorded deceased; a live patient keeps it; and a stale page (the patient died
// after the list loaded) shows the server's 409 refusal text, not the "switched off" text. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
const run = promisify(execFile);

async function browserFixture(t, harness) {
  assert.ok(process.env.QA_CHROME, 'Set QA_CHROME to Chromium or Chrome');
  const assets = Object.fromEntries(await Promise.all(['index.html', 'app.js', 'paging.js', 'agents.js', 'history.js', 'prescriptionHistory.js', 'rx.js'].map(async (name) => [name, await readFile(new URL(`../../public/${name}`, import.meta.url), 'utf8')])));
  const server = createServer((req, res) => {
    const name = req.url.slice(1);
    if (name.endsWith('.js')) { res.setHeader('Content-Type', 'text/javascript'); return res.end(assets[name]); }
    if (name === 'styles.css') { res.setHeader('Content-Type', 'text/css'); return res.end('[hidden]{display:none!important}'); }
    res.setHeader('Content-Type', 'text/html');
    res.end(assets['index.html'].replace('<script type="module" src="/app.js"></script>', `<script>${harness}</script><script type="module" src="/app.js"></script>`));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const profile = await mkdtemp(path.join(os.tmpdir(), 'vet-rx-deceased-browser-'));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const { stdout } = await run(process.env.QA_CHROME, ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, '--virtual-time-budget=8000', '--dump-dom', `http://127.0.0.1:${server.address().port}`], { timeout: 22000 });
  return stdout;
}

const fixture = (patients, consult) => `
  const reply = (body, status = 200) => new Response(JSON.stringify(body), {status});
  const patients = ${JSON.stringify(patients)};
  const visits = patients.map((p) => ({id:'v-'+p.id,patientId:p.id,status:'checked-in',medications:[]}));
  const context = {species:'dog',breed:'Collie',weightKg:10,weightRecordedAt:'2026-12-20T00:00:00.000Z',currentMedications:'None',supplements:'None',pregnancyLactation:'Neither',environment:'Indoor'};
  window.consults = 0;
  window.fetch = async (url, options = {}) => {
    if (url === '/api/me') return reply({role:'veterinarian',capabilities:{}});
    if (url === '/api/rx/status') return reply({enabled:true});
    if (url === '/api/session') return reply({sessionId:'staff-rx'});
    if (url.startsWith('/api/patients')) return reply(patients);
    if (url === '/api/visits') return reply(visits);
    if (url === '/api/veterinarians') return reply([]);
    if (url.startsWith('/api/actions')) return reply([]);
    if (url.endsWith('/rx-context')) return reply(context);
    if (url.endsWith('/rx-consultations')) { window.consults++; return ${consult}; }
    return reply([]);
  };
`;

test('#74 browser: no Ask Rx button for a deceased patient; a live patient keeps it', { timeout: 30000 }, async (t) => {
  const dom = await browserFixture(t, fixture([
    { id: 'p-dead', name: 'Deceased Dog', species: 'dog', ownerFirstName: 'Synthetic', flagged: false, isActive: false },
    { id: 'p-live', name: 'Live Dog', species: 'dog', ownerFirstName: 'Synthetic', flagged: false, isActive: true },
  ], "reply({})") + `
    const timer=setInterval(()=>{
      const live=document.querySelector('[data-patient-id="p-live"]');
      const dead=document.querySelector('[data-patient-id="p-dead"]');
      if(!live||!dead||!live.querySelector('.ask-rx-btn')) return;
      if(dead.querySelector('.ask-rx-btn')) { document.body.dataset.rxDeceased='failed-button-shown'; clearInterval(timer); return; }
      if(!dead.textContent.includes('Deceased Dog')) return;
      document.body.dataset.rxDeceased='passed';clearInterval(timer);
    },40);
  `);
  assert.match(dom, /data-rx-deceased="passed"/);
});

test('#74 browser: a stale page that still shows the button shows the 409 deceased message', { timeout: 30000 }, async (t) => {
  const dom = await browserFixture(t, fixture([
    { id: 'p-stale', name: 'Stale Dog', species: 'dog', ownerFirstName: 'Synthetic', flagged: false, isActive: true },
  ], "reply({error:'This patient is recorded as deceased',code:'PATIENT_DECEASED'},409)") + `
    let step=0;
    const timer=setInterval(()=>{
      if(step===0 && document.querySelector('.ask-rx-btn')) {document.querySelector('.ask-rx-btn').click();step++;}
      const form=document.querySelector('.rx-context-form');
      if(step===1 && form) {form.elements.question.value='Options?';form.requestSubmit();step++;}
      const status=document.querySelector('.rx-status');
      if(step===2 && window.consults===1 && status && status.textContent.includes('This patient is recorded as deceased')) {
        if(status.textContent.includes('switched off')) return;
        document.body.dataset.rxStale='passed';clearInterval(timer);
      }
    },40);
  `);
  assert.match(dom, /data-rx-stale="passed"/);
});
