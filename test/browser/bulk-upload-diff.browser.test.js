// #88 BROWSER: the bulk upload preview renders each row's before/after diff with high-risk fields flagged and an
// "I've checked these changes" tick box on high-risk rows; confirm sends the ticked rows as checkedRows, and skipped
// rows are listed afterwards. The preview event is built by the real planIntake/previewIntake. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { planIntake, previewIntake } from '../../lib/intake.js';
import { patientMatches } from '../../lib/store.js';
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
  const profile = await mkdtemp(path.join(os.tmpdir(), 'vet-bulk-diff-browser-'));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const { stdout } = await run(process.env.QA_CHROME, ['--headless', '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-sync', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, '--virtual-time-budget=8000', '--dump-dom', `http://127.0.0.1:${server.address().port}`], { timeout: 22000 });
  return stdout;
}

async function previewEvent() {
  const patients = [
    { id: 'p-0001', name: 'Biscuit', species: 'dog', weightKg: 20, isActive: true, deathDate: null, owner: { name: 'Sam Synthetic', address: '1 Test Lane' } },
    { id: 'p-0002', name: 'Moss', species: 'cat', breed: 'tabby', isActive: true, deathDate: null, owner: { name: 'Ann Synthetic' } },
    { id: 'p-0003', name: 'Fern', species: 'cat', isActive: true, deathDate: null, owner: { name: 'Ann Synthetic' } },
  ];
  const store = { findPatient: async ({ id, name, ownerName }) => patients.find((p) => (id ? p.id === id : patientMatches(p, { name, ownerName }))) ?? null };
  const plan = await planIntake(store, [
    { id: 'p-0001', weightKg: '25', 'owner.address': '<img src=x onerror=window.xss=1>' },
    { id: 'p-0002', breed: '=HYPERLINK("https://evil.example")' },
    { id: 'p-0003', isActive: 'false' },
  ]);
  assert.deepEqual([plan.items.length, plan.rejected.length], [2, 1], 'two rows to confirm, one refused');
  return { type: 'preview', pendingId: 'pend-88', ...previewIntake(plan) };
}

test('#88 browser: the upload preview shows the diff, flags high risk, and confirm sends the ticked rows', { timeout: 30000 }, async (t) => {
  const preview = await previewEvent();
  const dom = await browserFixture(t, `
   const reply=(body,status=200)=>new Response(JSON.stringify(body),{status});
   const stream=(events)=>new Response(events.map((e)=>JSON.stringify(e)).join('\\n')+'\\n',{status:200,headers:{'Content-Type':'application/x-ndjson'}});
   const confirms=[];
   window.fetch=async(url,options={})=>{
    if(url==='/api/me')return reply({role:'veterinarian',capabilities:{}});
    if(url==='/api/session')return reply({sessionId:'s'});
    if(url==='/api/upload')return stream([{type:'session',sessionId:'s'},{type:'parsed',count:3},${JSON.stringify(preview)},{type:'done'}]);
    if(url==='/api/upload/confirm'){confirms.push(JSON.parse(options.body));return stream([{type:'session',sessionId:'s'},{type:'summary',created:0,updated:1,rejected:[],skipped:[{row:2,name:'Moss',fields:['breed']}],patients:[]},{type:'done'}]);}
    return reply([]);
   };
   let step=0;const timer=setInterval(()=>{
    const input=document.getElementById('fileInput');
    // app.js is a module that attaches its listeners after this harness runs: wait for its first render, and
    // pick the file again until the upload has started, so a loaded host cannot lose the change event.
    const appReady=document.getElementById('patientsList')?.textContent.trim()!=='Loading…';
    if(step===0&&document.getElementById('uploadStatus').textContent){step++;}
    if(step===0&&input&&appReady){const dt=new DataTransfer();dt.items.add(new File(['id,weightKg\\n'],'patients.csv',{type:'text/csv'}));input.files=dt.files;input.dispatchEvent(new Event('change'));return;}
    const box=document.querySelector('.upload-row-check[data-row="1"]');
    if(step===1&&box){
     const table=document.querySelector('#uploadPreview table.diff');
     const risky=[...document.querySelectorAll('#uploadPreview tr.high-risk th')].map((th)=>th.textContent);
     const refused=document.querySelector('#uploadPreview').textContent;
     if(!table||!risky.some((x)=>x.includes('weightKg'))||!risky.some((x)=>x.includes('owner.address'))||!risky.some((x)=>x.includes('isActive')))return;
     if(document.querySelector('.upload-row-check[data-row="2"]'))return;
     if(!refused.includes("Mark a patient deceased from the patient's record")||!refused.includes('<img src=x'))return;
     if(document.querySelector('#uploadPreview img')||document.querySelector('#uploadPreview a')||window.xss)return;
     if(!document.querySelector('.upload-row[data-row="2"] .diff-notes')?.textContent.includes('looks like a spreadsheet formula'))return;
     box.click();document.getElementById('confirmBtn').click();step++;return;
    }
    if(step===2&&confirms.length===1&&JSON.stringify(confirms[0].checkedRows)==='[1]'&&confirms[0].pendingId==='pend-88'&&document.getElementById('uploadStatus').textContent.includes('Row 2 skipped')){
     document.body.dataset.bulkDiff='passed';clearInterval(timer);
    }
   },40);
  `);
  assert.match(dom, /data-bulk-diff="passed"/);
});
