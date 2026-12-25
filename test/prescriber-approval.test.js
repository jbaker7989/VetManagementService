import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createApp } from '../server.js';
import { createApprovalGate } from '../lib/approvalGate.js';
import { createVeterinarianRoster } from '../lib/veterinarians.js';
import { createSessionRegistry } from '../lib/sessionRegistry.js';
import { createTempStore } from './helpers/app.js';
import { startOidcProvider } from './helpers/oidc-provider.js';

const members = [{ sub:'vet', id:'vet', role:'veterinarian' }, { sub:'other',id:'other',role:'veterinarian' }, { sub:'desk',id:'desk',role:'staff' }];
const rows = [{ id:'v1',name:'Dr. Priya Nair',staffId:'vet' }, { id:'v2',name:'Dr. Mateo Rivera',staffId:'other' }];
const envFor = (issuer='https://issuer.test') => ({ HOST:'127.0.0.1', PORT:'3000', ALLOWED_ORIGINS:'https://clinic.test', VET_CLINIC_ID:'north', VET_OIDC_ISSUER:issuer, VET_OIDC_CLIENT_ID:'vet-test-client',VET_OIDC_REDIRECT_URI:'https://clinic.test/auth/callback', VET_STAFF_MEMBERS:JSON.stringify(members) });
const medication = { name:'Amoxicillin',dosage:'10 mg',frequency:'daily',route:'oral',quantity:'5 tablets',instructions:'With food',fdaReference:'21 CFR 520.88a' };
function call(base, route, {method='GET', headers={}, body}={}) {
  return new Promise((resolve,reject)=>{ const req=request(new URL(route,base),{method,headers:{Host:'clinic.test',...headers}},res=>{const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks).toString()}));});req.on('error',reject);req.end(body===undefined?undefined:JSON.stringify(body)); });
}
async function fixture(t,{subject='vet',rosterRows=rows,local=false,existingMedications=[]}={}) {
  const temp=await createTempStore({patients:[{id:'p',name:'Dog',species:'dog',owner:{name:'Owner'}}],visits:[{id:'visit',patientId:'p',status:'checked-in',assignedVeterinarian:'Dr. Priya Nair',medications:existingMedications}]});
  const rosterPath=path.join(temp.directory,'vets.json'); await writeFile(rosterPath,JSON.stringify(rosterRows));
  const roster=createVeterinarianRoster({path:rosterPath});
  const provider=local?null:await startOidcProvider({subject});
  const env=local?{HOST:'127.0.0.1',PORT:'3000',ALLOWED_ORIGINS:'https://clinic.test'}:envFor(provider.issuer);
  const gate=createApprovalGate({store:temp.store});
  const sessions=createSessionRegistry({idleMs:60000});
  const server=createApp({dataStore:temp.store,approvals:gate,sessions,veterinarians:roster,env,allowLoopbackOIDCForTests:true}).listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{await gate.cancelAll();server.closeAllConnections();await new Promise(r=>server.close(r));await provider?.close();await temp.close();});
  const base=`http://127.0.0.1:${server.address().port}`;
  let headers={Origin:'https://clinic.test','X-Requested-With':'vet-agent','Content-Type':'application/json'};
  if(provider){
    const login=await call(base,'/auth/login');
    const state=/__Host-vet-oidc=([^;]+)/.exec(login.headers['set-cookie'].find(c=>c.startsWith('__Host-vet-oidc=')))[1];
    const authorize=new URL(login.headers.location);const authorized=await call(provider.issuer,authorize.pathname+authorize.search);
    const callback=new URL(authorized.headers.location);const signed=await call(base,callback.pathname+callback.search,{headers:{Cookie:`__Host-vet-oidc=${state}`}});
    assert.equal(signed.status,302);
    headers.Cookie=signed.headers['set-cookie'].find(c=>c.startsWith('__Host-vet-staff=')).split(';')[0];
  }
  const session=await call(base,'/api/session',{method:'POST',headers,body:{}});assert.equal(session.status,200,session.body);
  const sessionId=JSON.parse(session.body).sessionId;
  return {...temp,gate,roster,rosterPath,env,base,headers,sessionId,async propose(med=medication){
    const done=gate.propose(sessionId,'upsert_visit',{id:'visit',medications:[med]},'chat');
    while(!(await gate.list(sessionId)).length)await new Promise(setImmediate);
    const id=(await gate.list(sessionId))[0].id;await gate.whenRecorded(id);return {id,done};
  },decide(id,decision='approve'){return call(base,`/api/actions/${id}/${decision}`,{method:'POST',headers,body:{sessionId}});},queue(){return call(base,`/api/actions?sessionId=${sessionId}`,{headers});}};
}

test('unit: K1 resolves explicit normalized prescriber, assigned fallback, missing and multiple links',async()=>{
  const {prescriberRequirement}=await import('../lib/prescriberGate.js');
  assert.deepEqual(prescriberRequirement({medications:[medication],assignedVeterinarian:' dr.  PRIYA nair '},{roster:rows}),{required:true,prescribedBy:rows[0].name,staffId:'vet',reason:null});
  assert.equal(prescriberRequirement({medications:[{...medication,prescribedBy:rows[1].name}],assignedVeterinarian:rows[0].name},{roster:rows}).staffId,'other');
  assert.equal(prescriberRequirement({medications:[{name:'ordinary'}],assignedVeterinarian:rows[0].name},{roster:rows}).staffId,'vet');
  assert.equal(prescriberRequirement({medications:[medication],assignedVeterinarian:rows[0].name},{roster:[{...rows[0],staffId:undefined}]}).staffId,null);
  assert.equal(prescriberRequirement({medications:[medication,{...medication,prescribedBy:rows[1].name}],assignedVeterinarian:rows[0].name},{roster:rows}).staffId,null);
});
for(const [name,badRows] of [['unknown',[{...rows[0],staffId:'absent'}]],['duplicated',[rows[0],{...rows[1],staffId:'vet'}]]]){
  test(`startup rejects ${name} staffId but local mode skips link validation`,async(t)=>{
    const temp=await createTempStore();t.after(()=>temp.close());const file=path.join(temp.directory,'roster.json');await writeFile(file,JSON.stringify(badRows));
    const roster=createVeterinarianRoster({path:file});
    assert.throws(()=>createApp({dataStore:temp.store,env:envFor(),veterinarians:roster}),/staffId/);
    assert.doesNotThrow(()=>createApp({dataStore:temp.store,env:{},veterinarians:roster}));
  });
}
for(const subject of ['vet','other','desk'])test(`HTTP/OIDC: ${subject} approval enforces linked prescriber and audits denial`,async(t)=>{
  const f=await fixture(t,{subject});const {id,done}=await f.propose();
  const queue=JSON.parse((await f.queue()).body);
  const response=await f.decide(id);assert.equal(response.status,subject==='vet'?200:403,response.body);
  assert.equal(queue[0].prescriberOnly,true);assert.equal(queue[0].prescribedBy,rows[0].name);assert.equal(queue[0].canApprove,subject==='vet');
  const events=await f.store.listAuditEvents();const decision=events.find(e=>e.action==='approval_approve');assert.equal(decision.actor.id,subject);assert.equal(decision.outcome,subject==='vet'?'success':'denied');
  if(subject==='vet'){assert.equal((await done).approved,true);assert.equal(((await f.store.listVisits())[0].medications ?? []).length,1);}
  else{assert.equal(((await f.store.listVisits())[0].medications ?? []).length,0);assert.equal(JSON.parse((await f.queue()).body).length,1);assert.equal((await f.decide(id,'reject')).status,200);assert.equal((await done).approved,false);assert.equal((await f.store.listAuditEvents()).find(e=>e.action==='approval_reject').actor.id,subject);assert.equal((await f.store.listAuditEvents()).find(e=>e.action==='workflow.proposal_terminal').reviewer.id,subject);}
});
test('HTTP: unlinked prescriber explains refusal and keeps rejection available',async(t)=>{
  const f=await fixture(t,{rosterRows:rows.map(({staffId,...r})=>r)});const {id}=await f.propose();const [action]=JSON.parse((await f.queue()).body);
  assert.equal(action.canApprove,false);assert.match(action.approvalMessage,/Dr\. Priya Nair has no linked staff account, so this prescription cannot be approved/);assert.equal((await f.decide(id)).status,403);assert.equal((await f.decide(id,'reject')).status,200);
});
test('integration: roster reload invalidates a previously approvable prescription',async(t)=>{
  const f=await fixture(t);const {id}=await f.propose();await writeFile(f.rosterPath,JSON.stringify([{...rows[0],staffId:'absent'}]));
  assert.equal((await f.decide(id)).status,403);assert.equal(((await f.store.listVisits())[0].medications ?? []).length,0);assert.equal((await f.decide(id,'reject')).status,200);
});
for(const subject of ['desk','other','vet'])test(`MA-23 HTTP/OIDC: a medication with no citation is approved only by its prescriber (${subject})`,async(t)=>{
  const f=await fixture(t,{subject});const {fdaReference,...ordinary}=medication;const {id,done}=await f.propose(ordinary);
  assert.equal(JSON.parse((await f.queue()).body)[0].prescriberOnly,true);
  assert.equal((await f.decide(id)).status,subject==='vet'?200:403);
  if(subject!=='vet'){assert.equal(((await f.store.listVisits())[0].medications??[]).length,0);assert.equal((await f.decide(id,'reject')).status,200);}
  assert.equal((await done).approved,subject==='vet');
});
test('MA-23 integration: staff can still approve visit changes that add no medication',async(t)=>{
  const f=await fixture(t,{subject:'desk',existingMedications:[medication]});
  const done=f.gate.propose(f.sessionId,'upsert_visit',{id:'visit',diagnosis:'Otitis'},'chat');
  while(!(await f.gate.list(f.sessionId)).length)await new Promise(setImmediate);
  const id=(await f.gate.list(f.sessionId))[0].id;await f.gate.whenRecorded(id);
  assert.equal((await f.decide(id)).status,200);assert.equal((await done).approved,true);
});
test('HTTP: local mode retains Rx approval without staff links',async(t)=>{
  const f=await fixture(t,{local:true,rosterRows:rows.map(({staffId,...row})=>row)});const {id,done}=await f.propose();assert.equal((await f.decide(id)).status,200);assert.equal((await done).approved,true);
});

test('integration: direct gate rejects machine, foreign clinic and other vet even with matching submitted actor fields', async(t)=>{
  const f=await fixture(t); const {id,done}=await f.propose();
  for(const actor of [
    {type:'integration',id:'vet',clinicId:'north',role:'veterinarian'},
    {type:'staff',id:'vet',clinicId:'south',role:'veterinarian'},
    {type:'staff',id:'vet',clinicId:'north',role:'staff'},
    {type:'staff',id:'other',clinicId:'north',role:'veterinarian'},
  ]) await assert.rejects(f.gate.approve(f.sessionId,id,actor),{code:'PRESCRIBER_REQUIRED'});
  assert.equal((await f.gate.list(f.sessionId)).length,1);
  assert.equal((await f.decide(id)).status,200);assert.equal((await done).approved,true);
});

test('HTTP: explicit medication prescriber overrides the assigned veterinarian',async(t)=>{
  const f=await fixture(t,{subject:'other'});const {id,done}=await f.propose({...medication,prescribedBy:' dr.  MATEO rivera '});
  const [action]=JSON.parse((await f.queue()).body);assert.equal(action.prescribedBy,rows[1].name);assert.equal(action.canApprove,true);
  assert.equal((await f.decide(id)).status,200);assert.equal((await done).record.medications[0].prescribedBy,rows[1].name);
});

test('HTTP: denied approval fails closed if durable denial evidence is unavailable',async(t)=>{
  const f=await fixture(t,{subject:'desk'});const {id}=await f.propose();
  const append=f.store.appendAuditEvent.bind(f.store);
  f.store.appendAuditEvent=async(event)=>{if(event.action==='approval_approve'&&event.outcome==='denied')throw new Error('audit offline');return append(event);};
  assert.equal((await f.decide(id)).status,503);assert.equal((await f.gate.list(f.sessionId)).length,1);
  f.store.appendAuditEvent=append;assert.equal((await f.decide(id,'reject')).status,200);
});

test('HTTP: proposed null assignment uses the existing visit prescriber like completePrescriptions',async(t)=>{
  const f=await fixture(t);
  const done=f.gate.propose(f.sessionId,'upsert_visit',{id:'visit',assignedVeterinarian:null,medications:[medication]},'chat');
  while(!(await f.gate.list(f.sessionId)).length)await new Promise(setImmediate);
  const id=(await f.gate.list(f.sessionId))[0].id;await f.gate.whenRecorded(id);
  assert.equal((await f.decide(id)).status,200);assert.equal((await done).approved,true);
});

async function proposeFields(f, fields) {
  const done = f.gate.propose(f.sessionId, 'upsert_visit', { id: 'visit', ...fields }, 'chat');
  while (!(await f.gate.list(f.sessionId)).length) await new Promise(setImmediate);
  const id = (await f.gate.list(f.sessionId))[0].id;
  await f.gate.whenRecorded(id);
  return { id, done };
}

const existingRx = { ...medication, prescribedBy: rows[0].name, ownerName: 'Owner',
  prescribedAt: '2026-12-01T12:00:00.000Z', location: 'Original clinic' };

test('review HTTP: Dr. B alone approves a new Rx on a visit already holding Dr. A medication', async (t) => {
  const f = await fixture(t, { subject: 'other', existingMedications: [existingRx] });
  const { id, done } = await proposeFields(f, { medications: [
    { ...medication, name: 'New medication', prescribedBy: rows[1].name }] });
  const [action] = JSON.parse((await f.queue()).body);
  assert.equal(action.prescribedBy, rows[1].name);
  assert.equal(action.canApprove, true);
  await assert.rejects(f.gate.approve(f.sessionId, id,
    { type: 'staff', clinicId: 'north', role: 'veterinarian', id: 'vet' }), { code: 'PRESCRIBER_REQUIRED' });
  assert.equal((await f.decide(id)).status, 200);
  const saved = (await done).record.medications;
  assert.equal(saved.length, 2);
  assert.deepEqual(saved[0], existingRx);
  assert.equal(saved[1].prescribedBy, rows[1].name);
});

test('review unit: each submitted Rx entry counts even when it matches an existing prescription', async () => {
  const { prescriberRequirement } = await import('../lib/prescriberGate.js');
  const requirement = prescriberRequirement({ medications: [existingRx,
    { ...medication, prescribedBy: rows[1].name }] }, { roster: rows });
  assert.equal(requirement.required, true);
  assert.equal(requirement.staffId, null);
  assert.equal(requirement.reason, 'multiple_prescribers');
});

test('review integration: unrelated edit with no medication parameter requires no prescriber', async (t) => {
  const f = await fixture(t, { subject: 'desk', existingMedications: [existingRx] });
  const { id, done } = await proposeFields(f, { reasonForVisit: 'Corrected typo' });
  const [action] = JSON.parse((await f.queue()).body);
  assert.equal(action.prescriberOnly, false);
  assert.equal(action.canApprove, true);
  assert.equal((await f.decide(id)).status, 200);
  const saved = (await done).record;
  assert.equal(saved.reasonForVisit, 'Corrected typo');
  assert.deepEqual(saved.medications, [existingRx]);
});

test('review HTTP: mixed-prescriber proposals tell staff to propose each prescriber separately', async (t) => {
  const f = await fixture(t, { subject: 'other' });
  const { id } = await proposeFields(f, { medications: [existingRx,
    { ...medication, prescribedBy: rows[1].name }] });
  const [action] = JSON.parse((await f.queue()).body);
  assert.equal(action.canApprove, false);
  assert.equal(action.reason, 'multiple_prescribers');
  assert.match(action.approvalMessage, /propose each prescriber's medications separately/i);
  const response = await f.decide(id);
  assert.equal(response.status, 403);
  assert.match(JSON.parse(response.body).error, /propose each prescriber's medications separately/i);
  for (const id of ['vet', 'other']) await assert.rejects(f.gate.approve(f.sessionId, action.id,
    { type: 'staff', clinicId: 'north', role: 'veterinarian', id }), { code: 'PRESCRIBER_REQUIRED' });
  assert.equal((await f.decide(id, 'reject')).status, 200);
});

test('review HTTP: re-submitting an identical stored Rx is a new prescription requiring its prescriber', async (t) => {
  const f = await fixture(t, { subject: 'other', existingMedications: [existingRx] });
  const { id } = await proposeFields(f, { medications: [existingRx] });
  const [action] = JSON.parse((await f.queue()).body);
  assert.equal(action.prescriberOnly, true);
  assert.equal(action.prescribedBy, rows[0].name);
  assert.equal((await f.decide(id)).status, 403);
  assert.equal((await f.store.listVisits())[0].medications.length, 1);
  assert.equal((await f.decide(id, 'reject')).status, 200);
});
