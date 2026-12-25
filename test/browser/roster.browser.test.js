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
  const [html, js, paging] = await Promise.all(['roster.html', 'roster.js', 'paging.js'].map((name) => readFile(new URL(`../../public/${name}`, import.meta.url), 'utf8')));
  const server = createServer((req, res) => {
    if (req.url === '/roster.js') { res.setHeader('Content-Type', 'text/javascript'); return res.end(js); }
    if (req.url === '/paging.js') { res.setHeader('Content-Type', 'text/javascript'); return res.end(paging); }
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
const harness = (steps, { count = 1, mode = 'ok' } = {}) => `
 const reply=(body,status=200,headers={})=>new Response(JSON.stringify(body),{status,headers});
 const synthetic=(n)=>({id:'vet-'+n,name:n===1?'Dr. Synthetic':'Dr. Synthetic '+String(n).padStart(3,'0'),specialty:null,staffId:null,deaRegistrationMasked:null,deaExpiresAt:null,active:true,revision:1});
 const rows=Array.from({length:${count}},(_,i)=>synthetic(i+1));
 const posts=[];const pageRequests=[];const updates=[];
 // Like the server's sendPage: 100 rows per response, X-Total-Count and X-Next-Offset.
 const page=(offset)=>{
  const items=rows.slice(offset,offset+100);const next=offset+items.length<rows.length?offset+items.length:null;
  const headers={'X-Total-Count':String(rows.length),...(next===null?{}:{'X-Next-Offset':String(next)})};
  if('${mode}'==='forbidden')return reply({error:'Administrator role required'},403);
  if(offset>0&&'${mode}'==='page-error')return reply({error:'Service temporarily unavailable'},503);
  if(offset>0&&'${mode}'==='page-malformed')return reply({rows:items},200,headers);
  if('${mode}'==='bad-offset'&&next!==null)headers['X-Next-Offset']='abc';
  if('${mode}'==='short-total'){headers['X-Total-Count']=String(rows.length+1);}
  return reply(items,200,headers);
 };
 window.fetch=async(url,options={})=>{
  if(url==='/api/admin/veterinarians'&&options.method==='POST'){const body=JSON.parse(options.body);posts.push(body);const row={...synthetic(rows.length+1),...body};rows.push(row);return reply(row,201);}
  const base='/api/admin/veterinarians/';const tail=url.startsWith(base)?url.slice(base.length):'';const match=tail&&!tail.includes('/')&&!tail.includes('?')?[url,tail]:null;
  if(match&&options.method==='POST'){const body=JSON.parse(options.body);updates.push({id:decodeURIComponent(match[1]),...body});const row=rows.find((r)=>r.id===decodeURIComponent(match[1]));Object.assign(row,{active:body.active??row.active,revision:row.revision+1});return reply(row);}
  if(url.startsWith('/api/admin/veterinarians')&&(options.method??'GET')==='GET'){const offset=Number(new URL(url,location.href).searchParams.get('offset')??0);pageRequests.push(offset);return page(offset);}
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

test('#138 browser: a roster of 105 loads every advertised page, and vet-104 can be edited and deactivated', { timeout: 30000 }, async (t) => {
  const report = await rosterPage(t, harness(`
   for(let i=0;i<100&&!document.querySelector('tr[data-id="vet-105"]');i++)await wait(10);
   report.rows=document.querySelectorAll('#roster-table tbody tr').length;
   report.pageRequests=[...pageRequests];
   report.lastId=[...document.querySelectorAll('#roster-table tbody tr')].at(-1)?.dataset.id;
   document.querySelector('button[data-action="edit"][data-id="vet-104"]').click();
   report.title=document.getElementById('roster-form-title').textContent;
   report.editId=document.getElementById('vet-id').value;
   document.querySelector('button[data-action="deactivate"][data-id="vet-104"]').click();
   for(let i=0;i<100&&!document.querySelector('tr[data-id="vet-104"] button[data-action="reactivate"]');i++)await wait(10);
   report.updates=updates;
   report.rowsAfter=document.querySelectorAll('#roster-table tbody tr').length;
   report.reactivatable=Boolean(document.querySelector('tr[data-id="vet-104"] button[data-action="reactivate"]'));
   report.status=document.getElementById('roster-status').textContent;
  `, { count: 105 }));
  assert.equal(report.error, undefined);
  assert.equal(report.rows, 105, 'every row across both pages is shown');
  assert.deepEqual(report.pageRequests.slice(0, 2), [0, 100], 'the advertised second page was requested');
  assert.equal(report.lastId, 'vet-105', 'server order is kept');
  assert.equal(report.title, 'Edit Dr. Synthetic 104');
  assert.equal(report.editId, 'vet-104');
  assert.deepEqual(report.updates, [{ id: 'vet-104', active: false, expectedRevision: 1 }]);
  assert.equal(report.rowsAfter, 105, 'the reload after the change loads every page again');
  assert.equal(report.reactivatable, true);
  assert.equal(report.status, 'Dr. Synthetic 104 deactivated.');
});

for (const mode of ['page-error', 'page-malformed', 'bad-offset', 'short-total']) {
  test(`#138 browser: a roster whose pages cannot all be loaded (${mode}) fails closed with no partial list`, { timeout: 30000 }, async (t) => {
    const report = await rosterPage(t, harness(`
     for(let i=0;i<100&&!document.getElementById('roster-status').textContent;i++)await wait(10);
     await wait(50);
     report.rows=document.querySelectorAll('#roster-table tbody tr').length;
     report.status=document.getElementById('roster-status').textContent;
     report.editButtons=document.querySelectorAll('button[data-action]').length;
    `, { count: 105, mode }));
    assert.equal(report.error, undefined);
    assert.equal(report.rows, 0, 'no partial roster is shown as if complete');
    assert.equal(report.editButtons, 0);
    assert.match(report.status, /roster could not be loaded completely/i);
  });
}

test('#138 browser: a refused roster (non-admin, 403) shows the server message and no rows', { timeout: 30000 }, async (t) => {
  const report = await rosterPage(t, harness(`
   for(let i=0;i<100&&!document.getElementById('roster-status').textContent;i++)await wait(10);
   report.rows=document.querySelectorAll('#roster-table tbody tr').length;
   report.status=document.getElementById('roster-status').textContent;
   report.pageRequests=[...pageRequests];
  `, { count: 105, mode: 'forbidden' }));
  assert.equal(report.error, undefined);
  assert.equal(report.rows, 0);
  assert.equal(report.status, 'Administrator role required');
  assert.deepEqual(report.pageRequests, [0], 'no further pages are requested after a refusal');
});
