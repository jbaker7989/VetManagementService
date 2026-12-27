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
  const profile = await mkdtemp(path.join(os.tmpdir(), 'vet-extra-label-browser-'));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const { stdout } = await run(process.env.QA_CHROME, ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, '--virtual-time-budget=8000', '--dump-dom', `http://127.0.0.1:${server.address().port}`], { timeout: 22000 });
  return stdout;
}

test('extra-label badge: visit medication list and approval card', { timeout: 30000 }, async (t) => {
  const dom = await browserFixture(t, `
 const reply=body=>new Response(JSON.stringify(body));
 const extra={name:'Drug <img src=x onerror=window.xss=1>',dosage:'1 mg/kg',frequency:'daily',route:'oral',instructions:'',extraLabel:true,extraLabelJustification:'No labeled option for goats; documented.',extraLabelDeparture:['species'],withdrawalTime:'Meat 30 days'};
 window.fetch=async(url)=>{
   if(url==='/api/me')return reply({role:'veterinarian',capabilities:{}});
   if(url==='/api/session')return reply({sessionId:'s'});
   if(url==='/api/rx/status')return reply({enabled:false});
   if(url.startsWith('/api/patients'))return reply([{id:'p',name:'Goat',species:'goat'}]);
   if(url==='/api/visits')return reply([{id:'v-extra',patientId:'p',status:'checked-in',medications:[{name:'Labeled drug'},extra]}]);
   if(url.startsWith('/api/actions'))return reply([
     {id:'rx',summary:'Extra-label medication',changes:[{field:'medications',appended:true,before:null,after:[extra]}],prescriberOnly:true,prescribedBy:'Dr. Priya Nair',canApprove:true,approvalMessage:'Needs approval by Dr. Priya Nair'},
     {id:'plain',summary:'Ordinary medication',changes:[{field:'medications',appended:true,before:null,after:[{name:'Plain'}]}],prescriberOnly:false,canApprove:true}]);
   return reply([]);
 };
 const timer=setInterval(()=>{
  const list=document.querySelector('#visit-v-extra');if(!list)return;
  const rows=[...list.children].slice(1);
  if(rows.length!==2)return;
  if(rows[0].querySelector('.extra-label-badge'))return;
  if(rows[1].querySelector('.extra-label-badge')?.textContent!=='Extra-label')return;
  const card=document.querySelector('#pending-rx');const plain=document.querySelector('#pending-plain');
  if(!card||!plain)return;
  if(card.querySelector('.extra-label-badge')?.textContent!=='Extra-label')return;
  if(plain.querySelector('.extra-label-badge'))return;
  if(document.querySelector('img')||window.xss)return;
  document.body.dataset.extraLabel='passed';clearInterval(timer);
 },40);
 `);
  assert.match(dom, /data-extra-label="passed"/);
});
