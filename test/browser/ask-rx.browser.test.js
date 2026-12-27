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
  const reply = (body, status = 200) => new Response(JSON.stringify(body), {status});
  const patient = {id:'p-rx',name:'Browser Dog',species:'dog'};
  const visit = {id:'v-rx',patientId:'p-rx',status:'checked-in',medications:[]};
  const context = {species:'dog',breed:'Collie',weightKg:10,weightRecordedAt:'2026-12-20T00:00:00.000Z',currentMedications:'None',supplements:'Fish oil',pregnancyLactation:'Neither',environment:'Indoor'};
  const requests = [];
  const injection = '<img src=x onerror=window.rxXss=1>' + '<scr'+'ipt>window.rxXss=2</scr'+'ipt>';
  const option = {name:injection,cfr:'21 CFR 520.304',route:'oral',rxOnly:true,labelAmountQuote:injection,indicationsQuote:injection,cautions:[{source:'label',text:injection},{source:'clinical-knowledge',text:injection}],dose:{kind:'calculated',phases:[{label:null,minMg:20,maxMg:40,formula:'2–4 mg/kg × 10 kg = 20–40 mg',frequencyText:'once daily'}]},tabletSuggestions:[{strengthMg:20,count:1,deliveredMg:20,differencePct:0}]};
  window.fetch = async (url, options = {}) => {
    if (url === '/api/me') return reply({role:'veterinarian',capabilities:{}});
    if (url === '/api/rx/status') return reply({enabled:true});
    if (url === '/api/session') return reply({sessionId:'staff-rx'});
    if (url.startsWith('/api/patients')) return reply([patient]);
    if (url === '/api/visits') return reply([visit]);
    if (url === '/api/veterinarians') return reply([]);
    if (url.startsWith('/api/actions')) return reply([]);
    if (url.endsWith('/rx-context')) return reply(context);
    if (url.endsWith('/rx-consultations')) { requests.push({url,body:JSON.parse(options.body)}); return reply({recommendation:{catalogAsOf:'2026-12-17',catalogVersion:'2026-12',questions:[injection],options:Array.from({length:7},()=>option)}}); }
    if (url.endsWith('/rx-proposals')) { requests.push({url,body:JSON.parse(options.body)}); return reply({pendingId:'pending-rx'},202); }
    return reply([]);
  };
`;

test('Ask Rx browser: controlled option remains visible with badge and blocked prescription', { timeout: 30000 }, async (t) => {
  const dom = await browserFixture(t, fixture + `
    option.deaSchedule='III';
    let step=0;
    const timer=setInterval(()=>{
      if(step===0 && document.querySelector('.ask-rx-btn')) {document.querySelector('.ask-rx-btn').click();step++;}
      const form=document.querySelector('.rx-context-form');
      if(step===1 && form) {form.elements.question.value='Anesthetic options?';form.requestSubmit();step++;}
      const item=document.querySelector('.rx-option');
      if(step===2 && item) {
        const prescribe=item.querySelector('.rx-prescribe');
        if(!item.textContent.includes('Controlled substance (C-III)') || !prescribe.disabled) return;
        if(!item.textContent.includes('Controlled substances are not prescribed from Rx recommendations. Record them manually for prescriber approval.')) return;
        if(!prescribe.getAttribute('aria-describedby')) return;
        prescribe.click();
        if(document.querySelector('.rx-prescription-form') || requests.some(r=>r.body.kind==='medication')) return;
        document.body.dataset.rxControlled='passed';clearInterval(timer);
      }
    },40);
  `);
  assert.match(dom, /data-rx-controlled="passed"/);
});

test('Ask Rx browser: card injection is literal text, questions come first and options cap at five', { timeout: 30000 }, async (t) => {
  const dom = await browserFixture(t, fixture + `
    let step=0;
    const timer=setInterval(()=>{
      if(step===0 && document.querySelector('.ask-rx-btn')) {document.querySelector('.ask-rx-btn').click();step++;}
      const form=document.querySelector('.rx-context-form');
      if(step===1 && form) {form.elements.question.value='Pain options?';form.requestSubmit();step++;}
      const card=document.querySelector('.rx-recommendation');
      if(step===2 && card) {
        const options=card.querySelectorAll('.rx-option');
        if(card.querySelector('img,script') || window.rxXss || options.length!==5) return;
        if(card.firstElementChild.className!=='rx-questions' || !card.textContent.includes(injection)) return;
        if(!card.textContent.includes('clinical knowledge — verify') || !card.textContent.includes('20–40 mg') || !card.textContent.includes('2026-12')) return;
        if(options[0].querySelector('a').href!=='https://www.ecfr.gov/current/title-21/section-520.304') return;
        document.body.dataset.rxSafe='passed';clearInterval(timer);
      }
    },40);
  `);
  assert.match(dom, /data-rx-safe="passed"/);
  assert.match(dom, /&lt;img src=x/);
});

test('Ask Rx browser: corrections await approval and prescriptions require confirmed fields', { timeout: 30000 }, async (t) => {
  const dom = await browserFixture(t, fixture + `
    let step=0;
    const timer=setInterval(()=>{
      if(step===0 && document.querySelector('.ask-rx-btn')) {document.querySelector('.ask-rx-btn').click();step++;}
      const form=document.querySelector('.rx-context-form');
      if(step===1 && form) {form.elements.breed.value='Mixed';form.elements.question.value='Pain?';form.requestSubmit();step++;}
      if(step===2 && requests.some(r=>r.body.kind==='patient')) {
        if(requests.some(r=>r.url.endsWith('/rx-consultations'))) return;
        if(!document.querySelector('.rx-status').textContent.includes('approval')) return;
        // Simulate the normal approval screen applying the correction, then reopen the visit.
        context.breed='Mixed'; document.querySelector('.ask-rx-btn').click();step++;return;
      }
      if(step===3 && form?.elements.breed.value==='Mixed') {form.elements.question.value='Pain?';form.requestSubmit();step++;}
      if(step===4 && document.querySelector('.rx-prescribe')) {document.querySelector('.rx-prescribe').click();step++;}
      const prescription=document.querySelector('.rx-prescription-form');
      if(step===5 && prescription) {
        if(requests.some(r=>r.body.kind==='medication')) return;
        if(prescription.elements.name.value!==injection || prescription.elements.fdaReference.value!=='21 CFR 520.304' || prescription.elements.route.value!=='oral') return;
        if(!['dosage','frequency','quantity','instructions'].every(k=>prescription.elements[k].required)) return;
        prescription.elements.dosage.value='20 mg';prescription.elements.frequency.value='Once daily';prescription.elements.quantity.value='10 tablets';prescription.elements.instructions.value='Give with food';prescription.requestSubmit();step++;
      }
      if(step===6 && requests.some(r=>r.body.kind==='medication')) {
        const proposal=requests.find(r=>r.body.kind==='medication').body;
        if(proposal.medication.quantity!=='10 tablets' || proposal.medication.fdaReference!=='21 CFR 520.304') return;
        if(!document.querySelector('.rx-prescription-status').textContent.includes('approval')) return;
        document.body.dataset.rxFlow='passed';clearInterval(timer);
      }
    },40);
  `);
  assert.match(dom, /data-rx-flow="passed"/);
});

test('Ask Rx browser: loading, timeout, model/log failures, unverifiable, off and no-option have distinct visible states', { timeout: 30000 }, async (t) => {
  const dom = await browserFixture(t, fixture + `
    const baseFetch=window.fetch;
    const modes=[502,503,422,409,'timeout','no-option'];
    const expected=['model failed','log is unavailable','verify manually','switched off','timed out','No approved option for this species'];
    let index=0, started=false, waiting=false, release, sawLoading=false;
    window.fetch=async (url,options)=>{
      if(!url.endsWith('/rx-consultations')) return baseFetch(url,options);
      await new Promise(resolve=>{release=resolve;});
      const mode=modes[index];
      if(mode==='timeout') throw new DOMException('Timed out','TimeoutError');
      if(mode==='no-option') return reply({recommendation:{questions:[],options:[],noApprovedOption:true,noApprovedOptionReason:injection,catalogAsOf:'2026-12-17'}});
      return reply({error:'Failure'},mode);
    };
    const timer=setInterval(()=>{
      if(!started && document.querySelector('.ask-rx-btn')) {started=true;document.querySelector('.ask-rx-btn').click();return;}
      const form=document.querySelector('.rx-context-form');
      if(!form) return;
      if(!waiting) {form.elements.question.value='Options?';form.requestSubmit();waiting=true;return;}
      if(release && document.querySelector('.rx-status').textContent.includes('Asking Rx')) {sawLoading=true;const resolve=release;release=null;resolve();return;}
      if(document.getElementById('rxPanel').textContent.includes(expected[index])) {
        index++;waiting=false;
        if(index===modes.length && sawLoading && !document.querySelector('.rx-recommendation img')) {document.body.dataset.rxStates='passed';clearInterval(timer);}
      }
    },40);
  `);
  assert.match(dom, /data-rx-states="passed"/);
});

test('Ask Rx browser: stale catalog banner appears on recommendation card', {timeout:30000},async(t)=>{
  const dom=await browserFixture(t,fixture+`
    const baseFetch=window.fetch;
    window.fetch=async(url,options)=>{
      const res=await baseFetch(url,options);
      if(!url.endsWith('/rx-consultations')) return res;
      const body=await res.json();body.catalog={version:'2026-01',asOf:'2026-01-01',ageDays:191,stale:true};return reply(body);
    };
    let step=0;const timer=setInterval(()=>{
      if(step===0&&document.querySelector('.ask-rx-btn')){document.querySelector('.ask-rx-btn').click();step++;}
      const form=document.querySelector('.rx-context-form');
      if(step===1&&form){form.elements.question.value='Options?';form.requestSubmit();step++;}
      const banner=document.querySelector('.rx-recommendation .rx-catalog-warning');
      if(banner?.textContent==='The FDA drug catalog is 191 days old (from 2026-01-01). The scheduled update may have failed. Check with your administrator.') {document.body.dataset.rxStale='passed';clearInterval(timer);}
    },40);
  `);assert.match(dom,/data-rx-stale="passed"/);
});

test('Ask Rx browser: blocked catalog disables button and explains why', {timeout:30000},async(t)=>{
  const dom=await browserFixture(t,fixture+`
    const baseFetch=window.fetch;
    window.fetch=async(url,options)=>url==='/api/rx/status'?reply({enabled:true,error:'The FDA drug catalog is out of date',asOf:'2026-01-01',catalog:{blocked:true,stale:true,ageDays:366,asOf:'2026-01-01'}}):baseFetch(url,options);
    const timer=setInterval(()=>{
      const button=document.querySelector('.ask-rx-btn');
      if(button?.disabled&&document.body.textContent.includes('The FDA drug catalog is out of date')) {button.click();if(document.querySelector('.rx-context-form'))return;document.body.dataset.rxBlocked='passed';clearInterval(timer);}
    },40);
  `);assert.match(dom,/data-rx-blocked="passed"/);
});

test('Ask Rx browser #75: cards show delivered mg, signed differences and closed reasons', { timeout: 30000 }, async (t) => {
  const dom = await browserFixture(t, fixture + `
    option.dose.phases=Array.from({length:5},()=>option.dose.phases[0]);
    option.tabletSuggestions=[{strengthMg:11,count:1,deliveredMg:11,differencePct:10},{strengthMg:9,count:1,deliveredMg:9,differencePct:-10},{reason:'outside-tolerance'},{reason:'below-smallest-strength'},{reason:'no-strengths'}];
    let step=0;const timer=setInterval(()=>{
      if(step===0 && document.querySelector('.ask-rx-btn')) {document.querySelector('.ask-rx-btn').click();step++;}
      const form=document.querySelector('.rx-context-form');
      if(step===1 && form) {form.elements.question.value='Pain?';form.requestSubmit();step++;}
      const item=document.querySelector('.rx-option');
      if(step===2 && item) {
        const text=item.textContent;
        if(!['11 mg (+10% difference)','9 mg (-10% difference)','outside-tolerance','below-smallest-strength','no-strengths'].every(s=>text.includes(s)))return;
        if(text.includes('undefined'))return;
        document.body.dataset.rxTolerance='passed';clearInterval(timer);
      }
    },40);
  `);
  assert.match(dom, /data-rx-tolerance="passed"/);
});

test('Ask Rx browser review #75: labeled maximum is shown as its own closed reason', { timeout: 30000 }, async (t) => {
  const dom = await browserFixture(t, fixture + `
    option.tabletSuggestions=[{reason:'labeled-maximum'}];
    let step=0;const timer=setInterval(()=>{
      if(step===0 && document.querySelector('.ask-rx-btn')) {document.querySelector('.ask-rx-btn').click();step++;}
      const form=document.querySelector('.rx-context-form');
      if(step===1 && form) {form.elements.question.value='Pain?';form.requestSubmit();step++;}
      const item=document.querySelector('.rx-option');
      if(step===2 && item?.textContent.includes('No tablet suggestion because labeled-maximum.')) {
        if(item.textContent.includes('outside-tolerance') || item.textContent.includes('no-strengths'))return;
        document.body.dataset.rxMaximum='passed';clearInterval(timer);
      }
    },40);
  `);
  assert.match(dom, /data-rx-maximum="passed"/);
});
