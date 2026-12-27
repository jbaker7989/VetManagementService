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
    res.end(assets['index.html'].replace(/<link[^>]+https:\/\/fonts\.[^>]+>/g, '').replace('<script type="module" src="/app.js"></script>', `<script>${harness}</script><script type="module" src="/app.js"></script>`));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const profile = await mkdtemp(path.join(os.tmpdir(), 'vet-ask-rx-browser-'));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const { stdout } = await run(process.env.QA_CHROME, ['--headless', '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-sync', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, '--virtual-time-budget=8000', '--dump-dom', `http://127.0.0.1:${server.address().port}`], { timeout: 22000 });
  return stdout;
}


import { buildDiff } from '../../lib/approvalGate.js';

const fixture = `
 const reply=(body,status=200)=>new Response(JSON.stringify(body),{status});
 const patient={id:'p-reweigh',name:'Synthetic Dog',species:'dog',weightKg:30};
 const context={patientId:patient.id,species:'dog',breed:'Mixed',weightKg:30,weightRecordedAt:null,weightMaxAgeDays:2};
 const confirmations=[];let proposed=0,consulted=0;
 window.fetch=async(url,options={})=>{
  if(url==='/api/me')return reply({role:'veterinarian',capabilities:{}});
  if(url==='/api/rx/status')return reply({enabled:true});
  if(url==='/api/session')return reply({sessionId:'s'});
  if(url.endsWith('/confirm-weight')){const body=JSON.parse(options.body);confirmations.push(body);context.weightRecordedAt=new Date().toISOString();return reply({weightKg:30,weightRecordedAt:context.weightRecordedAt});}
  if(url.startsWith('/api/patients'))return reply([patient]);
  if(url==='/api/visits')return reply([{id:'v-reweigh',patientId:patient.id,status:'checked-in',medications:[]}]);
  if(url.endsWith('/rx-context'))return reply(context);
  if(url.endsWith('/rx-proposals')){proposed++;return reply({pendingId:'proposal'},202);}
  if(url.endsWith('/rx-consultations')){consulted++;return reply({recommendation:{questions:[],options:[],noApprovedOption:true}});}
  return reply([]);
 };
`;

for(const kind of ['missing','stale']) test(`#76 browser: ${kind} date can be confirmed without retyping or approval`,{timeout:30000},async t=>{
 const dom=await browserFixture(t,fixture+`
  context.weightRecordedAt=${kind === 'missing' ? 'null' : "'2020-01-01T00:00:00.000Z'"};
  let step=0;const timer=setInterval(()=>{
   if(step===0&&document.querySelector('.ask-rx-btn')){document.querySelector('.ask-rx-btn').click();step++;}
   const form=document.querySelector('.rx-context-form');const button=document.querySelector('.rx-confirm-weight');
   if(step===1&&button){button.click();button.click();step++;}
   if(step===2&&form?.elements.weightRecordedAt.value===context.weightRecordedAt&&confirmations.length===1){
    if(confirmations[0].weightKg!==30||Object.keys(confirmations[0]).length!==1||!button.hidden)return;
    form.elements.question.value='Options?';form.requestSubmit();step++;
   }
   if(step===3&&consulted===1&&proposed===0){document.body.dataset.reweigh='passed';clearInterval(timer);}
  },40);
 `);
 assert.match(dom,/data-reweigh="passed"/);
});

test('#76 browser: fresh weight hides confirmation and approval card explains unchanged weight',{timeout:30000},async t=>{
 const diff=buildDiff('upsert_patient',{id:'p-reweigh',weightKg:30},{id:'p-reweigh',weightKg:30});
 const dom=await browserFixture(t,fixture+`
  context.weightRecordedAt=new Date().toISOString();
  const baseFetch=window.fetch;
  window.fetch=async(url,options)=>url.startsWith('/api/actions')?reply([{id:'reweigh',tool:'upsert_patient',...${JSON.stringify(diff)}}]):baseFetch(url,options);
  let opened=false;const timer=setInterval(()=>{
   if(!opened&&document.querySelector('.ask-rx-btn')){opened=true;document.querySelector('.ask-rx-btn').click();}
   const form=document.querySelector('.rx-context-form');const card=document.getElementById('pending-reweigh');
   if(form&&card?.textContent.includes('weight re-confirmed')&&!form.querySelector('.rx-confirm-weight')){document.body.dataset.weightNote='passed';clearInterval(timer);}
  },40);
 `);
 assert.match(dom,/data-weight-note="passed"/);
});
