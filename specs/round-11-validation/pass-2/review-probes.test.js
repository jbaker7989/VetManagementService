import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createProviderPool, ProviderAttemptError, PROVIDER_UNAVAILABLE_MESSAGE } from '../../../lib/agents/providerPool.js';
import { installFailover } from '../../../lib/agents/failoverSession.js';
import { failureMessage } from '../../../public/rx.js';
import { planIntake, commitIntake } from '../../../lib/intake.js';
import { holdSensitiveUpdates } from '../../../lib/integrationProposals.js';
import { createAgentJobs } from '../../../lib/agents/jobs.js';
import { createDurableState } from '../../../lib/durableState.js';
import { createWorkflowAudit } from '../../../lib/workflowAudit.js';
import { createApprovalGate } from '../../../lib/approvalGate.js';
import { createTempStore } from '../../../test/helpers/app.js';

test('real-pool AC3 corrected fault: an unevaluated draft agent never uses the secondary', async () => {
 const pool=createProviderPool({env:{VET_MODE:'production',VET_AGENT_MODELS:'openrouter/primary,openai/secondary'}});
 for(let n=0;n<5;n++) await pool.run('visit-summary',async()=>{throw new ProviderAttemptError('server_error');}).catch(()=>{});
 assert.deepEqual(await pool.candidates('visit-summary'),[]);
 const used=[];
 await assert.rejects(pool.run('visit-summary',async m=>used.push(m.provider)),{code:'PROVIDER_UNAVAILABLE'});
 assert.deepEqual(used,[]);
 console.log('AC3 real primary open; secondary not used');
});

test('MCP race: a staff weight change after sensitive-update preflight cannot be overwritten', async t=>{
 const f=await createTempStore();t.after(()=>f.close());
 const patient=await f.store.upsertPatient({name:'Synthetic Rex',species:'dog',weightKg:10,owner:{name:'Synthetic Owner',phone:'555-0100'}});
 const plan=await holdSensitiveUpdates(f.store,await planIntake(f.store,[{id:patient.id,weightKg:10,breed:'Collie'}]));
 assert.equal(plan.items.length,1);
 await f.store.upsertPatient({id:patient.id,weightKg:12});
 const result=await commitIntake(f.store,plan,{});
 assert.equal(result.updated,0);assert.equal(result.rejected.length,1);
 assert.equal((await f.store.findPatient({id:patient.id})).weightKg,12);
 console.log('MCP stale high-risk row refused',JSON.stringify(result.rejected));
});

test('MCP race: a new patient appearing after preview does not receive an unchecked weight update',async t=>{
 const f=await createTempStore();t.after(()=>f.close());
 const row={name:'Synthetic Rex',species:'dog',weightKg:10,owner:{name:'Synthetic Owner'}};
 const plan=await holdSensitiveUpdates(f.store,await planIntake(f.store,[row]));
 await f.store.upsertPatient({...row,weightKg:12});
 const result=await commitIntake(f.store,plan,{});
 assert.equal(result.created,0);assert.equal(result.updated,0);assert.equal((await f.store.listPatients()).length,1);
 assert.equal((await f.store.listPatients())[0].weightKg,12);
});

test('finding: Rx UI must retain the provider-unavailable error text',()=>{
 const displayed=failureMessage(Object.assign(new Error(PROVIDER_UNAVAILABLE_MESSAGE),{status:503,code:'PROVIDER_UNAVAILABLE'}));
 console.log('Rx displayed:',displayed);
 assert.equal(displayed,PROVIDER_UNAVAILABLE_MESSAGE);
});

test('finding: documented GitHub VET_AGENT_MODELS setting must be consumed by deployment',async()=>{
 const workflow=await readFile(new URL('../../../.github/workflows/deploy.yml',import.meta.url),'utf8');
 assert.equal(/vars\.VET_AGENT_MODELS/.test(workflow),true,'deploy does not consume vars.VET_AGENT_MODELS');
});

test('fixed N3: empty production pools fail closed across reconstruction and wrapper reinstall',async()=>{
 let called=0;
 const session={prompt:async()=>{called++},agent:{state:{messages:[]}}};
 for(let restart=0;restart<3;restart++) {
  const env={VET_MODE:'production'};
  const pool=createProviderPool({env,eligibility:{clinical:async()=>false}});
  installFailover(session,{pool,agentId:'clinic'});
  await assert.rejects(session.prompt('synthetic'),e=>e.code==='PROVIDER_UNAVAILABLE'&&e.reason==='no_model');
  env.VET_AGENT_MODELS='openai/configured-after-construction';
  pool.refresh(); // refresh reloads eligibility, not the immutable configured model list
  await assert.rejects(session.prompt('after eligibility refresh'),e=>e.reason==='no_model');
  assert.equal((await pool.status()).available,false);
 }
 assert.equal(called,0);
 console.log('Reconstructed production pools and eligibility refresh: zero default-model prompts');
});

test('real pool deferred job: switch-off while deferred prevents any later model call',async t=>{
 const f=await createTempStore();
 const actor={type:'staff',id:'admin',clinicId:null,role:'admin'};
 const workflow=createWorkflowAudit({dataStore:f.store,executor:{type:'system',id:'agent',clinicId:null,role:'service'}});
 const state=createDurableState({authority:f.store.authority});
 const approvals=createApprovalGate({store:f.store,state,workflow});t.after(async()=>{await approvals.cancelAll();await f.close()});
 let at=Date.now(),calls=0;
 const pool=createProviderPool({env:{VET_MODE:'production',VET_AGENT_MODELS:'openrouter/primary,openai/secondary'},now:()=>at});
 for(let n=0;n<5;n++)await pool.run('visit-summary',async()=>{throw new ProviderAttemptError('connection')}).catch(()=>{});
 const jobs=createAgentJobs({store:f.store,state,approvals,workflow,providerPool:pool,roster:{list:async()=>[]},runModel:async()=>{calls++;throw new Error('must not run')}});
 await f.store.setAgentSwitch('visit-summary',true,{actor});
 const patient=await f.store.upsertPatient({name:'Synthetic Dog',species:'dog'});
 const visit=await f.store.upsertVisit({patientId:patient.id,status:'in-treatment',reasonForVisit:'Sore leg',diagnosis:'Synthetic finding',treatmentLog:[{performedBy:'Synthetic Vet',note:'Exam'}]});
 await f.store.upsertVisit({id:visit.id,status:'closed'});
 await jobs.runOnce();
 let rows=await jobs.list(visit.id);
 assert.ok(rows.some(j=>j.agentId==='visit-summary'&&j.status==='deferred'&&j.attempts===0));
 await f.store.setAgentSwitch('visit-summary',false,{actor});
 at+=15000;await jobs.runOnce();rows=await jobs.list(visit.id);
 assert.ok(rows.some(j=>j.agentId==='visit-summary'&&j.status==='skipped'&&j.reason==='agent_off'));
 assert.equal(calls,0);
 console.log('Deferred real-pool job skipped after switch-off, zero model calls');
});
