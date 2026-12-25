// #138 browser regression: the admin roster form resets exactly once after Clear and after a successful save, and
// text typed afterwards is still there 500 ms later (a reset listener that re-resets the form looped forever and
// erased new typing). Real headless Chrome on public/roster.html + roster.js with a synthetic fetch; no server data.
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

async function rosterPage(t, harness) {
  assert.ok(process.env.QA_CHROME, 'Set QA_CHROME to Chromium or Chrome');
  const [html, js] = await Promise.all(['roster.html', 'roster.js'].map((name) => readFile(new URL(`../../public/${name}`, import.meta.url), 'utf8')));
  const server = createServer((req, res) => {
    if (req.url === '/roster.js') { res.setHeader('Content-Type', 'text/javascript'); return res.end(js); }
    if (req.url === '/styles.css') { res.setHeader('Content-Type', 'text/css'); return res.end(''); }
    res.setHeader('Content-Type', 'text/html');
    res.end(html.replace('<script type="module" src="/roster.js"></script>', `<script>${harness}</script><script type="module" src="/roster.js"></script>`));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const profile = await mkdtemp(path.join(os.tmpdir(), 'vet-roster-browser-'));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const { stdout } = await run(process.env.QA_CHROME, ['--headless', '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-sync', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, '--virtual-time-budget=8000', '--dump-dom', `http://127.0.0.1:${server.address().port}/roster.html`], { timeout: 22000 });
  const result = /data-result="([^"]*)"/.exec(stdout);
  assert.ok(result, 'the page reported a result');
  return JSON.parse(result[1].replaceAll('&quot;', '"').replaceAll('&amp;', '&'));
}

// Synthetic API, a reset-event counter, and a step runner that reports into <body data-result>.
const harness = (steps) => `
 const reply=(body,status=200)=>new Response(JSON.stringify(body),{status});
 const rows=[{id:'vet-1',name:'Dr. Synthetic',specialty:null,staffId:null,deaRegistrationMasked:null,deaExpiresAt:null,active:true,revision:1}];
 const posts=[];
 window.fetch=async(url,options={})=>{
  if(url==='/api/admin/veterinarians'&&options.method==='POST'){const body=JSON.parse(options.body);posts.push(body);const row={id:'vet-'+(rows.length+1),specialty:null,staffId:null,deaRegistrationMasked:null,deaExpiresAt:null,active:true,revision:1,...body};rows.push(row);return reply(row,201);}
  if(url==='/api/admin/veterinarians')return reply(rows);
  return reply({error:'unexpected'},404);
 };
 let resets=0;
 document.addEventListener('reset',()=>{resets++;},true);
 const wait=(ms)=>new Promise((resolve)=>setTimeout(resolve,ms));
 const type=(id,value)=>{const input=document.getElementById(id);input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));};
 window.addEventListener('load',async()=>{
  const report={};
  try{
   await wait(50);
   ${steps}
  }catch(error){report.error=String(error);}
  document.body.dataset.result=JSON.stringify(report);
 });
`;

test('#138 browser: Clear (from edit mode) resets the roster form once and keeps text typed afterwards', { timeout: 30000 }, async (t) => {
  const report = await rosterPage(t, harness(`
   for(let i=0;i<50&&!document.querySelector('button[data-action="edit"]');i++)await wait(10);
   document.querySelector('button[data-action="edit"]').click();
   report.editTitle=document.getElementById('roster-form-title').textContent;
   type('vet-name','Dr. Before Clear'); type('vet-specialty','Dentistry');
   document.getElementById('roster-cancel').click();
   await wait(20);
   report.clearedName=document.getElementById('vet-name').value;
   report.clearedSpecialty=document.getElementById('vet-specialty').value;
   type('vet-name','Dr. Typed After Clear');
   await wait(500);
   report.nameAfter=document.getElementById('vet-name').value;
   report.resets=resets;
   report.title=document.getElementById('roster-form-title').textContent;
   report.editId=document.getElementById('vet-id').value;
   report.editRevision=document.getElementById('vet-revision').value;
  `));
  assert.equal(report.error, undefined);
  assert.deepEqual([report.clearedName, report.clearedSpecialty], ['', ''], 'Clear empties the form');
  assert.equal(report.nameAfter, 'Dr. Typed After Clear', 'typing after Clear survives 500 ms');
  assert.equal(report.resets, 1, 'exactly one reset');
  assert.equal(report.editTitle, 'Edit Dr. Synthetic');
  assert.equal(report.title, 'Add a veterinarian', 'Clear leaves edit mode');
  assert.deepEqual([report.editId, report.editRevision], ['', ''], 'the edited row id and revision are cleared');
});

test('#138 browser: a successful save resets the form once and keeps text typed afterwards', { timeout: 30000 }, async (t) => {
  const report = await rosterPage(t, harness(`
   type('vet-name','Dr. New Vet');
   document.getElementById('roster-save').click();
   for(let i=0;i<50&&!document.getElementById('roster-status').textContent;i++)await wait(10);
   report.status=document.getElementById('roster-status').textContent;
   report.posts=posts;
   report.clearedName=document.getElementById('vet-name').value;
   type('vet-name','Dr. Next Vet');
   await wait(500);
   report.nameAfter=document.getElementById('vet-name').value;
   report.resets=resets;
   report.rows=document.querySelectorAll('#roster-table tbody tr').length;
  `));
  assert.equal(report.error, undefined);
  assert.equal(report.status, 'Added.');
  assert.deepEqual(report.posts, [{ name: 'Dr. New Vet' }]);
  assert.equal(report.clearedName, '', 'a successful save clears the form');
  assert.equal(report.nameAfter, 'Dr. Next Vet', 'typing after a save survives 500 ms');
  assert.equal(report.resets, 1, 'exactly one reset');
  assert.equal(report.rows, 2);
});
