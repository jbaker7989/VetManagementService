import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { once } from 'node:events';
import { createServer, request as httpRequest } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createTempStore } from './helpers/app.js';
import { createApp } from '../server.js';
import { createApprovalGate } from '../lib/approvalGate.js';
import { createSessionRegistry } from '../lib/sessionRegistry.js';
import { readMachineClients } from '../lib/requestGuard.js';
import { startOidcProvider } from './helpers/oidc-provider.js';
import { createVeterinarianRoster } from '../lib/veterinarians.js';
import { parseUpload, planIntake, commitIntake } from '../lib/intake.js';
import { awaitIntegrationProposal, verifyMcpIdentity, createIntegrationProposals, mcpPermissions, safeIntakeRows } from '../lib/integrationProposals.js';

const token = 'a'.repeat(40), otherToken = 'b'.repeat(40);
const clients = (permissions=['propose']) => JSON.stringify([{id:'mcp',sha256:createHash('sha256').update(token).digest('hex'),permissions}, {id:'other',sha256:createHash('sha256').update(otherToken).digest('hex'),permissions:['propose']}]);
const sleep = ms => new Promise(r=>setTimeout(r,ms));
async function waitFor(fn) { for(let n=0;n<300;n++){const result=await fn();if(result)return result;await sleep(10);} throw new Error('Timed out waiting for proposal'); }
async function mcp(t, temp, env={}) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('VET_') && k!=='OPENAI_API_KEY'));
  const transport=new StdioClientTransport({command:process.execPath,args:[path.resolve('agent-home/mcp/server.js')],cwd:temp.directory,stderr:'pipe',env:{...clean,VET_DATA_DIR:path.dirname(temp.patientsPath),...env}});
  let stderr='';transport.stderr.on('data',c=>{stderr+=c;});
  const client=new Client({name:'approval-test',version:'1'});
  try { await client.connect(transport); } catch (error) { error.stderr = stderr; await client.close(); throw error; }
  t.after(()=>client.close());return {client,stderr:()=>stderr};
}
// Minimal fetch-shaped client over node:http without keep-alive. Unlike fetch (undici), it does not schedule
// work on the global setTimeout, so it keeps working while a test mocks timers.
function nodeFetch(url,{method='GET',headers={},body}={}) {
  return new Promise((resolve,reject)=>{
    const req=httpRequest(url,{method,headers:{...headers,Connection:'close'},agent:false},res=>{
      const chunks=[];res.on('data',c=>chunks.push(c));res.on('error',reject);
      res.on('end',()=>{const text=Buffer.concat(chunks).toString('utf8');resolve({status:res.statusCode,text:async()=>text,json:async()=>JSON.parse(text)});});
    });
    req.on('error',reject);req.end(body);
  });
}
async function httpFixture(t, {timeoutMs=1000, permissions=['propose'], send=fetch, now=Date.now}={}) {
  const temp=await createTempStore({patients:[{id:'p',name:'Dog',species:'dog',owner:{name:'Owner'}}],visits:[{id:'v',patientId:'p',status:'checked-in',assignedVeterinarian:'Dr. Priya Nair'}]});
  const gate=createApprovalGate({store:temp.store,timeoutMs,now});const sessions=createSessionRegistry({idleMs:60000});
  const server=createApp({dataStore:temp.store,approvals:gate,sessions,env:{HOST:'127.0.0.1',VET_API_CLIENTS:clients(permissions)}}).listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{await gate.cancelAll();server.closeAllConnections();await new Promise(r=>server.close(r));await temp.close();});
  const url=`http://127.0.0.1:${server.address().port}`;
  const machine=(route,body,credential=token)=>send(url+route,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${credential}`,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const browser=(route,body)=>send(url+route,{method:body?'POST':'GET',headers:{Origin:url,'X-Requested-With':'vet-agent','Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const sessionId=(await (await browser('/api/session',{})).json()).sessionId;
  return {...temp,gate,sessions,url,machine,browser,sessionId};
}

test('regression e2e: unscoped MCP refuses upserts without explicit development opt-in',async t=>{
  const temp=await createTempStore();t.after(()=>temp.close());const {client}=await mcp(t,temp);
  const result=await client.callTool({name:'upsert_patient',arguments:{name:'Unapproved Dog',species:'dog'}});
  assert.equal(result.isError,true);assert.equal((await temp.store.listPatients()).length,0);
});
test('unit: existing machine credential parser accepts explicit propose and rejects unknown scopes',()=>{
  assert.equal(readMachineClients(clients())[0].permissions.has('propose'),true);
  assert.throws(()=>readMachineClients(clients(['write'])));
});
// Expiry runs on a controlled clock: the gate's real expiry timer and pending-store TTL (setTimeout + Date) are
// mocked from just before the proposal, so the pending-before-expiry reads cannot race a loaded runner. Time
// advances only by explicit ticks: 1 ms before the TTL it is still pending, at the TTL it expires.
const EXPIRE_TTL_MS=100;
const turn=()=>new Promise(r=>setImmediate(r));
async function waitForTurns(fn){for(let n=0;n<2000;n++){const result=await fn();if(result)return result;await turn();}throw new Error('Timed out waiting for proposal');}
for(const decision of ['approve','reject','expire'])test(`integration: medication proposal stays pending until ${decision}, isolated by creator`,async t=>{
  const expire=decision==='expire';
  let clock=Date.now();
  const f=await httpFixture(t,{timeoutMs:expire?EXPIRE_TTL_MS:2000,...(expire?{send:nodeFetch,now:()=>clock}:{})});
  if(expire)t.mock.timers.enable({apis:['setTimeout'],now:clock});
  const response=await f.machine('/api/integrations/proposals',{tool:'upsert_visit',params:{id:'v',medications:[{name:'Routine medication',dosage:'1 tablet',frequency:'daily',route:'oral',quantity:'5 tablets',instructions:'With food'}]}});
  assert.equal(response.status,202);const {id}=await response.json();
  assert.equal(((await f.store.listVisits())[0].medications??[]).length,0);
  assert.equal((await f.machine(`/api/integrations/proposals/${id}`,undefined,otherToken)).status,404);
  const queue=await (await f.browser(`/api/actions?sessionId=${f.sessionId}`)).json();assert.equal(queue[0].source,'integration');
  const status=async()=>(await (await f.machine(`/api/integrations/proposals/${id}`)).json()).status;
  assert.equal(await status(),'pending');
  if(expire){
    clock+=EXPIRE_TTL_MS-1;
    t.mock.timers.tick(EXPIRE_TTL_MS-1);
    assert.equal(await status(),'pending','still pending 1 ms before the TTL');
    assert.equal((await (await f.browser(`/api/actions?sessionId=${f.sessionId}`)).json()).some(a=>a.id===id),true,'still reviewable 1 ms before the TTL');
    clock+=1;
    t.mock.timers.tick(1);
  }
  else assert.equal((await f.browser(`/api/actions/${id}/${decision}`,{sessionId:f.sessionId})).status,200);
  const result=await (expire?waitForTurns:waitFor)(async()=>{const r=await (await f.machine(`/api/integrations/proposals/${id}`)).json();return r.status!=='pending'&&r;});
  if(expire)assert.equal((await (await f.browser(`/api/actions?sessionId=${f.sessionId}`)).json()).some(a=>a.id===id),false,'an expired proposal leaves the review queue');
  assert.equal(result.status,{approve:'approved',reject:'rejected',expire:'expired'}[decision]);
  assert.equal(((await f.store.listVisits())[0].medications??[]).length,decision==='approve'?1:0);
  const disclosures=(await f.store.listAuditEvents()).filter(e=>e.action==='integration_proposal_read');
  assert.ok(disclosures.length>0);
  assert.ok(disclosures.every(e=>e.actor.type==='integration'&&e.actor.id==='mcp'));
  assert.deepEqual(disclosures.at(-1).scope.recordIds,decision==='approve'?['v']:[]);
});
test('integration: machine-only routes deny missing propose and reject invalid schemas',async t=>{
  const f=await httpFixture(t,{permissions:['read']});
  assert.equal((await f.machine('/api/integrations/proposals',{tool:'upsert_patient',params:{name:'Dog'}})).status,403);
  assert.equal((await f.browser('/api/integrations/proposals',{tool:'upsert_patient',params:{name:'Dog'}})).status,403);
  assert.equal((await f.machine('/api/integrations/proposals',{tool:'delete_patient',params:{}},otherToken)).status,400);
  assert.equal((await f.machine('/api/integrations/proposals',{tool:'upsert_patient',params:{isActive:'false'}},otherToken)).status,400);
  assert.ok((await f.store.listAuditEvents()).some(e=>e.outcome==='denied'));
});
test('e2e: MCP permissions deny and durably audit without writes; scoped bulk skips deceased rows',async t=>{
  const temp=await createTempStore();t.after(()=>temp.close());
  const {client}=await mcp(t,temp,{VET_CLINIC_ID:'north',VET_MCP_INTEGRATION_ID:'mcp',VET_MCP_PERMISSIONS:'upload'});
  assert.equal((await client.callTool({name:'upsert_patient',arguments:{name:'Denied'}})).isError,true);
  assert.equal((await client.callTool({name:'list_patients',arguments:{}})).isError,true);
  const bulk=await client.callTool({name:'bulk_intake',arguments:{filename:'rows.json',content:JSON.stringify([{name:'Deceased',isActive:false},{name:'Dog',species:'dog'}])}});
  assert.equal(bulk.isError,undefined);assert.match(JSON.stringify(bulk),/staff proposal/i);
  assert.deepEqual((await temp.store.listPatients()).map(p=>p.name),['Dog']);
  assert.ok((await temp.store.listAuditEvents()).some(e=>e.action==='workflow.tool_result'&&e.outcome==='denied'&&e.metadata.reason==='permission_denied'));
});
test('e2e: scoped API unreachable refuses startup without writing',async t=>{
  const temp=await createTempStore();t.after(()=>temp.close());
  await assert.rejects(mcp(t,temp,{VET_CLINIC_ID:'north',VET_MCP_INTEGRATION_ID:'mcp',VET_MCP_API_URL:'http://127.0.0.1:1',VET_MCP_API_TOKEN:token}), error => {
    assert.match(error.stderr, /refusing to start: MCP approval API identity unavailable/);
    assert.doesNotMatch(error.stderr, new RegExp(token)); return true;
  });
  assert.equal((await temp.store.listPatients()).length,0);
  assert.equal((await temp.store.listAuditEvents({action:'workflow.run_start'})).length,0);
});
// #208 DEP-03: the former local opt-in is removed; it logs the replacement and the write is still refused.
test('e2e: the removed local opt-in no longer allows direct writes and logs the replacement',async t=>{
  const temp=await createTempStore();t.after(()=>temp.close());const f=await mcp(t,temp,{VET_MODE:'development',VET_MCP_DIRECT_WRITES:'true'});
  const result=await f.client.callTool({name:'upsert_patient',arguments:{name:'Dev Dog',species:'dog'}});
  assert.equal(result.isError,true);assert.match(result.content[0].text,/clinic identity/);
  assert.match(f.stderr(),/VET_MCP_DIRECT_WRITES has been removed and is ignored/);assert.equal((await temp.store.listPatients()).length,0);
});

test('unit: permissions validate and intake retains original sensitive row numbers',()=>{
  assert.deepEqual([...mcpPermissions(undefined)],['read','upload','propose']);
  for(const raw of ['', 'read,', 'approval', 'READ'])assert.throws(()=>mcpPermissions(raw));
  const rows=safeIntakeRows([{name:'Safe'}, {isActive:true}, {deathDate:null}, {medications:[]}, {costs:[]}, {'isActive.value':false}]);
  assert.deepEqual(rows.allowed.map(r=>r.row),[1]);
  assert.deepEqual(rows.needsProposal.map(r=>r.row),[2,3,4,5,6]);
});

const disguisedSensitiveKeys = [' isActive', 'isActive ', 'deathDate\u0007', 'medications\t', ' costs.0'];
test('unit: intake filtering normalizes sensitive roots and checks nested objects and arrays',()=>{
  for(const key of disguisedSensitiveKeys) {
    for(const record of [{[key]:false}, {owner:{[key]:false}}, {owner:{notes:[{[key]:false}]}}]) {
      const filtered=safeIntakeRows([record]);
      assert.equal(filtered.allowed.length,0,JSON.stringify(record));
      assert.equal(filtered.needsProposal[0].row,1);
    }
  }
  const safe={name:'Dog',owner:{name:'Owner',address:' isActive '}};
  assert.deepEqual(safeIntakeRows([safe]).allowed,[{record:safe,row:1}]);
});
test('integration: parsed JSON and CSV disguised sensitive rows cannot reach intake commits',async t=>{
  const temp=await createTempStore({patients:[{id:'p',name:'Dog',species:'dog',isActive:true}]});t.after(()=>temp.close());
  for(const format of ['json','csv'])for(const key of disguisedSensitiveKeys) {
    const content=format==='json'?JSON.stringify([{id:'p',[key]:false}]):`id,"${key}"\np,false\n`;
    const {records}=parseUpload(`rows.${format}`,content);
    const filtered=safeIntakeRows(records);
    assert.equal(filtered.allowed.length,0,`${format} ${JSON.stringify(key)}`);
    const summary=await commitIntake(temp.store,await planIntake(temp.store,filtered.allowed.map(r=>r.record)));
    assert.equal(summary.updated,0);assert.equal((await temp.store.findPatient({id:'p'})).isActive,true);
  }
});
for(const format of ['json','csv'])for(const key of disguisedSensitiveKeys)test(`e2e: scoped bulk ${format} skips normalized sensitive key ${JSON.stringify(key)}`,async t=>{
  const temp=await createTempStore({patients:[{id:'p',name:'Dog',species:'dog',isActive:true}]});t.after(()=>temp.close());
  const {client}=await mcp(t,temp,{VET_CLINIC_ID:'north',VET_MCP_INTEGRATION_ID:'mcp',VET_MCP_PERMISSIONS:'upload'});
  const content=format==='json'?JSON.stringify([{id:'p',[key]:false}]):`id,"${key}"\np,false\n`;
  const result=await client.callTool({name:'bulk_intake',arguments:{filename:`rows.${format}`,content}});
  assert.equal(result.isError,undefined);assert.match(JSON.stringify(result),/staff proposal/i);
  assert.equal((await temp.store.findPatient({id:'p'})).isActive,true);
  assert.equal((await temp.store.listAuditEvents()).some(e=>e.action==='patient.update'),false);
});
test('unit: polling has capped backoff, a deadline, and refuses redirects or failed responses',async()=>{
  let clock=0;const delays=[];const calls=[];
  const fake=async(url,options)=>{calls.push({url:String(url),options});return {ok:true,json:async()=>calls.length===1?{id:'proposal-1'}:{status:'pending'}};};
  await assert.rejects(awaitIntegrationProposal({url:'http://localhost',token,tool:'upsert_patient',params:{},fetchImpl:fake,timeoutMs:5000,now:()=>clock,sleep:async ms=>{delays.push(ms);clock+=ms;}}),/timed out/);
  assert.equal(clock,5000);assert.ok(Math.max(...delays)<=2000);assert.ok(calls.every(c=>c.options.redirect==='error'));
  await assert.rejects(awaitIntegrationProposal({url:'http://localhost',token,fetchImpl:async()=>({ok:false})}),/unavailable/);
  await assert.rejects(awaitIntegrationProposal({url:'http://user:secret@localhost',token,fetchImpl:fake}),/Invalid/);
});
test('unit: MCP polling reports every final gate outcome, including expiry and save failure',async()=>{
  for (const status of ['approved','rejected','expired','failed']) {
    let calls=0;
    const result=await awaitIntegrationProposal({url:'http://localhost',token,tool:'upsert_patient',params:{name:'Dog'},fetchImpl:async()=>({ok:true,json:async()=>++calls===1?{id:'proposal-1'}:{status}})});
    assert.equal(result.status,status);assert.equal(calls,2);
  }
});
test('unit: settled outcomes retain creator isolation then prune after retention',async()=>{
  let clock=0,settle;
  const sessions=createSessionRegistry({idleMs:60000});
  const approvals={propose(_s,_t,_p,_source,_actor,trace){return new Promise(resolve=>{settle=resolve;trace.onRecorded({id:'a'});});}};
  const bridge=createIntegrationProposals({approvals,sessions,now:()=>clock,retentionMs:600000,workflow:{startRun:async()=>({}),endRun:async()=>{}}});
  assert.deepEqual(await bridge.propose({clientId:'mcp',tool:'upsert_patient',params:{}}),{id:'a'});
  clock=900000;assert.equal((await bridge.get('a','mcp')).status,'pending');assert.equal((await bridge.get('a','other')),null);
  settle({approved:false,reason:'staff rejected it'});await new Promise(setImmediate);
  clock+=599999;assert.equal((await bridge.get('a','mcp')).status,'rejected');clock++;assert.equal((await bridge.get('a','mcp')),null);
});

// Full system boundary: real SDK subprocess, HTTP bearer authentication, OIDC staff and SQLite.
async function scopedFixture(t,subject='vet') {
  const temp=await createTempStore({patients:[{id:'p',name:'Dog',species:'dog',owner:{name:'Owner'}}],visits:[{id:'v',patientId:'p',status:'checked-in',assignedVeterinarian:'Dr. Priya Nair'}]});
  const provider=await startOidcProvider({subject});const server=createServer().listen(0,'127.0.0.1');await once(server,'listening');
  const url=`http://127.0.0.1:${server.address().port}`;
  const rosterPath=path.join(temp.directory,'vets.json');await writeFile(rosterPath,JSON.stringify([{id:'vet1',name:'Dr. Priya Nair',staffId:'vet'}]));
  const gate=createApprovalGate({store:temp.store,timeoutMs:5000});
  server.on('request',createApp({dataStore:temp.store,approvals:gate,env:{HOST:'127.0.0.1',VET_CLINIC_ID:'north',VET_API_CLIENTS:clients(),VET_OIDC_ISSUER:provider.issuer,VET_OIDC_CLIENT_ID:'vet-test-client',VET_OIDC_REDIRECT_URI:url+'/auth/callback',VET_STAFF_MEMBERS:JSON.stringify([{sub:'vet',id:'vet',role:'veterinarian'},{sub:'desk',id:'desk',role:'staff'}])},veterinarians:createVeterinarianRoster({path:rosterPath}),allowLoopbackOIDCForTests:true}));
  t.after(async()=>{await gate.cancelAll();server.closeAllConnections();await new Promise(r=>server.close(r));await provider.close();await temp.close();});
  const login=await fetch(url+'/auth/login',{redirect:'manual'});const oidcCookie=login.headers.getSetCookie().find(c=>c.startsWith('__Host-vet-oidc=')).split(';')[0];
  const authorized=await fetch(login.headers.get('location'),{redirect:'manual'});
  const signed=await fetch(authorized.headers.get('location'),{redirect:'manual',headers:{Cookie:oidcCookie}});assert.equal(signed.status,302);
  const Cookie=signed.headers.getSetCookie().find(c=>c.startsWith('__Host-vet-staff=')).split(';')[0];
  const browser=(route,body)=>fetch(url+route,{method:body?'POST':'GET',headers:{Origin:url,Cookie,'X-Requested-With':'vet-agent','Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const sessionId=(await (await browser('/api/session',{})).json()).sessionId;
  const processMcp=await mcp(t,temp,{VET_CLINIC_ID:'north',VET_MCP_INTEGRATION_ID:'mcp',VET_MCP_API_URL:url,VET_MCP_API_TOKEN:token});
  return {...temp,...processMcp,url,gate,sessionId,browser};
}
for(const decision of ['approve','reject'])test(`e2e: real scoped MCP prescription ${decision} goes through OIDC staff queue`,async t=>{
  const f=await scopedFixture(t);
  const response=f.client.callTool({name:'upsert_visit',arguments:{id:'v',medications:[{name:'Amoxicillin',dosage:'10 mg',frequency:'daily',route:'oral',quantity:'5 tablets',instructions:'With food',fdaReference:'21 CFR 520.88a'}]}});
  const action=await waitFor(async()=>{const queue=await (await f.browser(`/api/actions?sessionId=${f.sessionId}`)).json();return queue[0];});
  assert.equal(action.source,'integration');assert.equal(action.prescriberOnly,true);assert.equal(action.canApprove,true);
  assert.equal(((await f.store.listVisits())[0].medications??[]).length,0);
  assert.equal((await f.browser(`/api/actions/${action.id}/${decision}`,{sessionId:f.sessionId})).status,200);
  const result=await response;assert.equal(result.isError,undefined);assert.match(JSON.stringify(result),new RegExp(decision==='approve'?'approved':'rejected'));
  assert.equal(((await f.store.listVisits())[0].medications??[]).length,decision==='approve'?1:0);
  const events = await f.store.listAuditEvents({ limit: 1000 });
  const identities = events.flatMap(event => [event.actor, event.initiator]).filter(actor => actor?.type === 'integration');
  assert.ok(identities.length > 3);
  assert.ok(identities.every(actor => actor.id === 'mcp' && actor.clinicId === 'north'));

});
test('e2e: MCP prescription cannot be approved by non-prescribing staff',async t=>{
  const f=await scopedFixture(t,'desk');
  const response=f.client.callTool({name:'upsert_visit',arguments:{id:'v',medications:[{name:'Amoxicillin',dosage:'10 mg',frequency:'daily',route:'oral',quantity:'5 tablets',instructions:'With food',fdaReference:'21 CFR 520.88a'}]}});
  const action=await waitFor(async()=>{const queue=await (await f.browser(`/api/actions?sessionId=${f.sessionId}`)).json();return queue[0];});
  assert.equal(action.canApprove,false);assert.equal((await f.browser(`/api/actions/${action.id}/approve`,{sessionId:f.sessionId})).status,403);
  assert.equal(((await f.store.listVisits())[0].medications??[]).length,0);
  assert.equal((await f.browser(`/api/actions/${action.id}/reject`,{sessionId:f.sessionId})).status,200);assert.match(JSON.stringify(await response),/rejected/);
});

test('#127 unit: MCP startup identity comes from the authenticated API and failures are value-free', async () => {
  const options = { url: 'http://localhost', token, integrationId: 'mcp', clinicId: 'north' };
  let request;
  const fetchImpl = async (url, init) => {
    request = { url: String(url), ...init };
    return { ok: true, json: async () => ({ integration: { id: 'mcp', clinicId: 'north' } }) };
  };
  await verifyMcpIdentity({ ...options, fetchImpl });
  assert.equal(request.url, 'http://localhost/api/me');
  assert.equal(request.headers.Authorization, `Bearer ${token}`);
  assert.equal(request.redirect, 'error');
  assert.ok(request.signal instanceof AbortSignal);
  for (const integration of [{ id: 'other', clinicId: 'north' }, { id: 'mcp', clinicId: 'south' }, null, {}]) {
    await assert.rejects(verifyMcpIdentity({ ...options, fetchImpl: async () => ({ ok: true, json: async () => ({ integration }) }) }),
      error => error.message === 'MCP approval API identity does not match configured integration');
  }
  for (const fetchImpl of [async () => { throw new Error('private token'); }, async () => ({ ok: false }), async () => ({ ok: true, json: async () => { throw new Error('private body'); } })]) {
    await assert.rejects(verifyMcpIdentity({ ...options, fetchImpl }), /MCP approval API identity unavailable/);
  }
  for (const url of ['http://user:secret@localhost', 'http://localhost/path', 'file:///private']) {
    await assert.rejects(verifyMcpIdentity({ ...options, url, fetchImpl }), /Invalid MCP approval API URL/);
  }
});

test('#127 integration: existing me route reports token-backed integration identity only', async t => {
  const f = await httpFixture(t);
  assert.deepEqual((await (await f.machine('/api/me')).json()).integration, { id: 'mcp', clinicId: null });
  assert.equal((await (await f.browser('/api/me')).json()).integration, undefined);
});

test('#127 e2e: scoped MCP refuses mismatched token identity before creating a workflow', async t => {
  const f = await scopedFixture(t);
  const before = await f.store.listAuditEvents({ action: 'workflow.run_start' });
  await assert.rejects(mcp(t, f, { VET_CLINIC_ID: 'north', VET_MCP_INTEGRATION_ID: 'other', VET_MCP_API_URL: f.url, VET_MCP_API_TOKEN: token }), error => {
    assert.match(error.stderr, /refusing to start: MCP approval API identity does not match configured integration/);
    assert.doesNotMatch(error.stderr, new RegExp(`${token}|other|north`)); return true;
  });
  assert.deepEqual(await f.store.listAuditEvents({ action: 'workflow.run_start' }), before);
});


// #208: through the clinic-scoped approval path (direct writes are removed). Invalid costs never reach the queue;
// a valid discount is proposed, saved only on staff approval, and keeps its reason.
test('discount MCP schema rejects negative charges and missing reasons and preserves valid reasons', async t => {
  const f = await scopedFixture(t);
  const fee = { item: 'Exam', type: 'vet-fee', amount: 100 };
  const discount = { item: 'Courtesy', type: 'discount', amount: -20, reason: 'Courtesy adjustment' };
  for (const costs of [[{ ...fee, amount: -400 }], [fee, { ...discount, reason: undefined }], [fee, { ...discount, amount: -111 }]]) {
    const result = await f.client.callTool({ name: 'upsert_visit', arguments: { id: 'v', costs } });
    assert.equal(result.isError, true);
  }
  assert.deepEqual(await (await f.browser(`/api/actions?sessionId=${f.sessionId}`)).json(), []);
  assert.equal((await f.store.listVisits())[0].costs ?? undefined, undefined);
  const response = f.client.callTool({ name: 'upsert_visit', arguments: { id: 'v', costs: [fee, discount] } });
  const action = await waitFor(async () => (await (await f.browser(`/api/actions?sessionId=${f.sessionId}`)).json())[0]);
  assert.equal((await f.browser(`/api/actions/${action.id}/approve`, { sessionId: f.sessionId })).status, 200);
  const result = await response;
  assert.ok(!result.isError, JSON.stringify(result));
  const [saved] = await f.store.listVisits();
  assert.equal(saved.totalCost, 90);
  assert.equal(saved.costs.find(c => c.type === 'discount').reason, discount.reason);
});
