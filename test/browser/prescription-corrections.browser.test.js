// #196 CLN-01 browser test (supplementary to the e2e): the visit view shows each prescription's state badge and linked
// history as text (no markup from stored values), and a veterinarian's "Void or amend" form posts the correction payload.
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
  const names = ['index.html', 'app.js', 'paging.js', 'agents.js', 'history.js', 'rx.js', 'prescriptionHistory.js'];
  const assets = Object.fromEntries(await Promise.all(names.map(async (name) => [name, await readFile(new URL(`../../public/${name}`, import.meta.url), 'utf8')])));
  const server = createServer((req, res) => {
    const name = req.url.slice(1);
    if (name.endsWith('.js')) { res.setHeader('Content-Type', 'text/javascript'); return res.end(assets[name]); }
    if (name === 'styles.css') { res.setHeader('Content-Type', 'text/css'); return res.end('[hidden]{display:none!important}'); }
    res.setHeader('Content-Type', 'text/html');
    res.end(assets['index.html'].replace('<script type="module" src="/app.js"></script>', `<script>${harness}</script><script type="module" src="/app.js"></script>`));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const profile = await mkdtemp(path.join(os.tmpdir(), 'vet-rx196-browser-'));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const { stdout } = await run(process.env.QA_CHROME, ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, '--virtual-time-budget=8000', '--dump-dom', `http://127.0.0.1:${server.address().port}`], { timeout: 22000 });
  return stdout;
}

test('Prescription corrections browser: state badges, linked text history and the correction form', { timeout: 30000 }, async (t) => {
  const dom = await browserFixture(t, `
const reply=body=>new Response(JSON.stringify(body));
const AT='2026-12-20T10:00:00.000Z';
const med=(name,extra)=>Object.assign({name,dosage:'1 tablet',frequency:'q24h',route:'oral',instructions:'Synthetic',prescribedBy:'Dr. A',prescribedAt:AT},extra||{});
const xss='<img src=x onerror=window.rxXss=1> wrong patient';
const visit={id:'v-1',patientId:'p-1',status:'checked-in',medications:[med('Carprofen'),med('Maropitant'),med('Carprofen',{dosage:'2 tablets',prescribedAt:'2026-12-21T09:00:00.000Z'})],
 prescriptionCorrections:[{id:'c1',kind:'amend',index:0,name:'Carprofen',prescribedAt:AT,replacementIndex:2,reason:'Wrong dose',prescribedBy:'Dr. A',signedOffBy:'vet',correctedAt:'2026-12-21T09:00:00.000Z'},
  {id:'c2',kind:'void',index:1,name:'Maropitant',prescribedAt:AT,replacementIndex:null,reason:xss,prescribedBy:'Dr. A',signedOffBy:'vet',correctedAt:'2026-12-21T09:05:00.000Z'}]};
window.posted=null;
window.fetch=async(url,options)=>{
 if(url==='/api/me') return reply({role:'veterinarian',capabilities:{}});
 if(url==='/api/session') return reply({sessionId:'s'});
 if(url==='/api/rx/status') return reply({enabled:false});
 if(url.startsWith('/api/patients')) return reply([{id:'p-1',name:'Rex',species:'dog'}]);
 if(url==='/api/visits') return reply([visit]);
 if(url.includes('/prescriptions/')&&options&&options.method==='POST'){window.posted={url,body:JSON.parse(options.body)};return reply({visitId:'v-1',prescriptions:[]});}
 return reply([]);
};
const timer=setInterval(()=>{
 const lines=[...document.querySelectorAll('.catalog-prescriptions [id^="rx-v-1-"]')];
 if(lines.length!==3) return;
 const badges=lines.map(l=>l.querySelector('.rx-state-badge')?.textContent||'');
 if(badges.join('|')!=='Superseded|Voided|Replacement') return;
 if(!lines[1].querySelector('.rx-history')?.textContent.includes(xss)) return;
 if(document.querySelector('.catalog-prescriptions img')||window.rxXss) return;
 if(lines[0].querySelector('a.rx-history-link')?.getAttribute('href')!=='#rx-v-1-2') return;
 if(lines[2].querySelector('a.rx-history-link')?.getAttribute('href')!=='#rx-v-1-0') return;
 // only the current entry offers the form
 if(lines[0].querySelector('.rx-correct-btn')||lines[1].querySelector('.rx-correct-btn')) return;
 const button=lines[2].querySelector('.rx-correct-btn');
 if(!button) return;
 if(!window.posted){
  if(!lines[2].querySelector('form.rx-correct-form')) { button.click(); return; }
  const form=lines[2].querySelector('form.rx-correct-form');
  form.querySelector('[name=kind]').value='void';
  form.querySelector('[name=reason]').value='Duplicate of earlier entry';
  form.requestSubmit();
  return;
 }
 const b=window.posted.body;
 if(window.posted.url!=='/api/visits/v-1/prescriptions/2/correction') return;
 if(b.kind!=='void'||b.reason!=='Duplicate of earlier entry'||b.expected.name!=='Carprofen'||b.expected.prescribedAt!=='2026-12-21T09:00:00.000Z'||!/^[0-9a-f-]{36}$/.test(b.idempotencyKey)) return;
 document.body.dataset.rxCorrections='passed';clearInterval(timer);
},40);
`);
  assert.match(dom, /data-rx-corrections="passed"/);
});
