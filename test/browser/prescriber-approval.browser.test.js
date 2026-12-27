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


for (const scenario of ['other staff', 'unlinked', 'multiple prescribers']) test(`prescriber card: ${scenario} cannot approve but can reject`, {timeout:30000}, async(t)=>{
 const missing = scenario === 'unlinked';
 const multiple = scenario === 'multiple prescribers';
 const dom=await browserFixture(t, `
 const reply=body=>new Response(JSON.stringify(body));
 const name='Dr. X <img src=x onerror=window.xss=1>';
 window.fetch=async(url)=>{
   if(url==='/api/me')return reply({role:'staff',capabilities:{}});
   if(url==='/api/session')return reply({sessionId:'s'});
   if(url.startsWith('/api/actions'))return reply([{id:'rx',summary:'Rx medication',changes:[],prescriberOnly:true,prescribedBy:name,canApprove:false,approvalMessage:${multiple} ? "This proposal contains medications from multiple prescribers. Propose each prescriber's medications separately." : ${missing} ? name+' has no linked staff account, so this prescription cannot be approved' : 'Needs approval by '+name}]);
   if(url==='/api/rx/status')return reply({enabled:false});
   return reply([]);
 };
 const timer=setInterval(()=>{
  const card=document.querySelector('.pending-action');if(!card)return;
  if(!card.querySelector('[data-decision="approve"]').disabled || card.querySelector('[data-decision="reject"]').disabled)return;
  if(!card.textContent.includes(${multiple} ? "Propose each prescriber's medications separately." : ${missing} ? 'has no linked staff account, so this prescription cannot be approved' : 'Needs approval by Dr. X'))return;
  if(card.querySelector('img') || window.xss)return;
  document.body.dataset.prescriber='passed';clearInterval(timer);
 },40);
 `);
 assert.match(dom,/data-prescriber="passed"/);
});
