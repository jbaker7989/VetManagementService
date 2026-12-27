// #51 MA-09 browser test (K7): the schedule chip on the visit prescription list and on the approval card,
// with quantity and units, escaped, and absent for ordinary medications.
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
  const profile = await mkdtemp(path.join(os.tmpdir(), 'vet-controlled-browser-'));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const { stdout } = await run(process.env.QA_CHROME, ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, '--virtual-time-budget=8000', '--dump-dom', `http://127.0.0.1:${server.address().port}`], { timeout: 22000 });
  return stdout;
}

test('Controlled substances browser: schedule chip with quantity on prescriptions and the approval card', { timeout: 30000 }, async (t) => {
  const dom = await browserFixture(t, `
const reply=body=>new Response(JSON.stringify(body));
const scheduled={name:'Buprenorphine',deaSchedule:'III',quantityDispensed:5,quantityUnits:'mL',deaRegistration:'AN1234563'};
window.fetch=async(url)=>{
 if(url==='/api/me') return reply({role:'veterinarian',capabilities:{}});
 if(url==='/api/session') return reply({sessionId:'cs-session'});
 if(url==='/api/rx/status') return reply({enabled:false});
 if(url.startsWith('/api/patients')) return reply([{id:'p-cs',name:'Chip Dog',species:'dog'}]);
 if(url==='/api/visits') return reply([{id:'v-cs',patientId:'p-cs',status:'checked-in',medications:[scheduled,{name:'Carprofen'}]}]);
 if(url.startsWith('/api/actions')) return reply([{id:'a-cs',summary:'Update visit (v-cs)',prescriberOnly:true,prescribedBy:'Dr. A',canApprove:true,
   approvalMessage:'Needs approval by Dr. A',changes:[{field:'medications',before:null,appended:true,highRisk:true,
   after:[{name:'Fentanyl patch',deaSchedule:'II',quantityDispensed:2,quantityUnits:'<img src=x onerror=window.chipXss=1>'},{name:'Carprofen'}]}]}]);
 return reply([]);
};
const timer=setInterval(()=>{
 const listChips=[...document.querySelectorAll('.catalog-prescriptions .schedule-chip')].map(c=>c.textContent);
 const card=document.querySelector('.pending-action');
 if(!card) return;
 const cardChips=[...card.querySelectorAll('.schedule-chip')].map(c=>c.textContent);
 if(listChips.join('|')!=='C-III · 5 mL') return;
 if(cardChips.length!==1 || !cardChips[0].startsWith('C-II · 2 ')) return;
 if(card.querySelector('img') || window.chipXss) return;
 if(document.querySelector('.catalog-prescriptions .schedule-chip')?.getAttribute('title')!=='DEA Schedule III controlled substance') return;
 document.body.dataset.scheduleChip='passed';clearInterval(timer);
},40);
`);
  assert.match(dom, /data-schedule-chip="passed"/);
});
