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
  const profile = await mkdtemp(path.join(os.tmpdir(), 'vet-ask-rx-browser-'));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const { stdout } = await run(process.env.QA_CHROME, ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, '--virtual-time-budget=8000', '--dump-dom', `http://127.0.0.1:${server.address().port}`], { timeout: 22000 });
  return stdout;
}

const fixture = `
const reply=body=>new Response(JSON.stringify(body));
const flag={id:'flag-1',patientId:'p-flag',visitId:'v-flag',medicationIndex:0,patientName:'Browser Dog',drug:'Carprofen',change:'withdrawn',confidence:'possible',diffEntry:{fields:{text:{old:'old',new:'<img src=x onerror=window.flagXss=1>'}}},catalogVersion:'2026-12',createdAt:'2026-12-22',acknowledged:false,cfr:'21 CFR 520.304'};
const requests=[];
window.fetch=async(url,options={})=>{
 if(url==='/api/me') return reply({role:'veterinarian',capabilities:{}});
 if(url==='/api/session') return reply({sessionId:'flags-session'});
 if(url==='/api/rx/status') return reply({enabled:false});
 if(url.startsWith('/api/patients')) return reply([{id:'p-flag',name:'Browser Dog',species:'dog'}]);
 if(url==='/api/visits') return reply([{id:'v-flag',patientId:'p-flag',status:'checked-in',medications:[{name:'Carprofen'}]}]);
 if(url==='/api/veterinarians'||url.startsWith('/api/actions')) return reply([]);
 if(url.endsWith('/acknowledge')) {requests.push(url);flag.acknowledged=true;return reply({acknowledged:true});}
 if(url.startsWith('/api/catalog-flags')) {requests.push(url);return reply([flag]);}
 return reply([]);
};
`;
test('Catalog flags browser: panel, clinic toggle, prescription badge and acknowledgement', {timeout:30000}, async(t)=>{
 const dom=await browserFixture(t,fixture+`
 let step=0;const timer=setInterval(()=>{
 const panel=document.querySelector('.catalog-flags');
 if(!panel) return;
 if(step===0 && panel.textContent.includes('Browser Dog') && panel.textContent.includes('possible')) {
  if(!panel.textContent.includes('Catalog changes affecting your patients')) return;
  if(panel.querySelector('img,script') || window.flagXss || !panel.querySelector('pre').textContent.includes('<img')) return;
  if(!document.querySelector('.catalog-prescription-badge')?.textContent.includes('Approval withdrawn')) return;
  if(!panel.querySelector('.catalog-visit-link')?.getAttribute('href').includes('v-flag')) return;
  if(!requests.includes('/api/catalog-flags?mine=1')) return;
  panel.querySelector('.catalog-clinic-toggle').click();step++;return;
 }
 if(step===1 && requests.includes('/api/catalog-flags')) {panel.querySelector('.catalog-ack').click();step++;}
 if(step===2 && requests.some(x=>x.endsWith('/acknowledge')) && panel.textContent.includes('Acknowledged')) {
  if(!document.querySelector('.catalog-prescription-badge')) return;
  document.body.dataset.catalogFlags='passed';clearInterval(timer);
 }
 },40);
 `);
 assert.match(dom,/data-catalog-flags="passed"/);
});

test('Catalog flags browser: removed name-only drug remains possible and can be acknowledged', {timeout:30000}, async(t)=>{
 const { detectCatalogFlags } = await import('../../lib/catalogFlags.js');
 const detected = detectCatalogFlags({
  catalogVersion: '2026-12', catalog: { drugs: [] },
  diff: { catalogVersion: '2026-12', withdrawn: [], changed: [], removed: ['21 CFR 520.2'],
   removedDrugs: [{ cfr: '21 CFR 520.2', name: 'Former Drug' }] },
  patients: [{ id: 'p-flag', isActive: true }],
  visits: [{ id: 'v-flag', patientId: 'p-flag', status: 'checked-in', medications: [{ name: 'former drug' }] }],
 });
 assert.equal(detected.length, 1);
 const dom = await browserFixture(t, fixture + `
 Object.assign(flag, ${JSON.stringify(detected[0])}, {drug:'former drug'});
 const baseFetch=window.fetch;
 window.fetch=async(url,options)=>url==='/api/visits'
  ? reply([{id:'v-flag',patientId:'p-flag',status:'checked-in',medications:[{name:'former drug'}]}])
  : baseFetch(url,options);
 let clicked=false;const timer=setInterval(()=>{
  const panel=document.querySelector('.catalog-flags');
  const badge=document.querySelector('.catalog-prescription-badge');
  if(!panel || !badge || !panel.textContent.includes('former drug') || !panel.textContent.includes('possible match')) return;
  if(!badge.textContent.includes('Removed from catalog')) return;
  if(!clicked) {panel.querySelector('.catalog-ack').click();clicked=true;return;}
  if(panel.textContent.includes('Acknowledged') && requests.some(url=>url.endsWith('/acknowledge'))) {
   document.body.dataset.removedFlag='passed';clearInterval(timer);
  }
 },40);
 `);
 assert.match(dom,/data-removed-flag="passed"/);
});
