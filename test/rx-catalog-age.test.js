import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';
import { createRxAgent } from '../lib/rxAgent.js';
import { createDrugCatalog } from '../lib/rx/drugCatalog.js';
import { createTempStore, browserFetch, issueSession } from './helpers/app.js';
import { serve } from './helpers/audit-history.js';
const manifest = { catalogVersion: '2026-01', sources: { ecfr: { asOf: '2026-01-01' } } };
const nowAt = (days) => () => Date.parse('2026-01-01T23:59:59Z') + days * 86400000;
const ageModule = () => import('../lib/rx/catalogAge.js');
for (const days of [189,190,191,365,366]) test(`unit age boundary ${days}`, async () => {
  const { catalogAge } = await ageModule();
  assert.deepEqual(catalogAge({ manifest, now: nowAt(days), warnDays:190, blockDays:365 }),
    { version:'2026-01', asOf:'2026-01-01', ageDays:days, stale:days>190, blocked:days>365 });
});
test('unit age configuration defaults and strict validation', async () => {
  const { catalogAgeConfig, catalogAge } = await ageModule();
  assert.deepEqual(catalogAgeConfig({}), {warnDays:190,blockDays:365});
  assert.deepEqual(catalogAgeConfig({RX_CATALOG_WARN_DAYS:'2',RX_CATALOG_BLOCK_DAYS:'3'}), {warnDays:2,blockDays:3});
  for (const bad of ['0','-1','1.5','abc','',' 2','1e2','9007199254740992']) {
    for (const key of ['RX_CATALOG_WARN_DAYS','RX_CATALOG_BLOCK_DAYS']) assert.throws(() => catalogAgeConfig({[key]:bad}), /RX_CATALOG/);
  }
  for (const days of ['365','366']) assert.throws(() => catalogAgeConfig({RX_CATALOG_WARN_DAYS:days}), /RX_CATALOG/);
  for (const asOf of ['2026-02-30',undefined,'not-a-date']) assert.throws(() => catalogAge({manifest:{sources:{ecfr:{asOf}}},now:nowAt(0),warnDays:190,blockDays:365}), /asOf/);
  assert.equal(catalogAge({manifest,now:nowAt(-10),warnDays:190,blockDays:365}).ageDays,0);
});
test('invalid age environment refuses app construction', () => {
  for (const value of ['0','-1','1.5','abc','365']) assert.throws(() => createApp({env:{RX_CATALOG_WARN_DAYS:value}}), /RX_CATALOG/);
});
async function appFixture(t, days) {
  const temp = await createTempStore({patients:[{id:'p-age',name:'Age Test',species:'dog'}],visits:[{id:'v-age',patientId:'p-age',status:'checked-in'}]});
  t.after(()=>temp.close());
  let calls=0;
  const app=createApp({dataStore:temp.store,env:{},catalogManifest:manifest,now:nowAt(days),rxEnablement:{status:async()=>({enabled:true})},rxAgent:{consult:async()=>{calls++;return {ok:true,conversationId:'age-result',recommendation:{options:[],questions:[],catalogAsOf:'2026-01-01'},answer:'No option.'};}}});
  const server=await serve(app);t.after(()=>server.close());
  const fetch=browserFetch(server.base); const sessionId=await issueSession({fetch});
  return {...temp,fetch,sessionId,calls:()=>calls};
}
test('HTTP blocked catalog is audited before any model or A2A row; app stays ready', async(t)=>{
  const f=await appFixture(t,366);
  const response=await f.fetch('/api/visits/v-age/rx-consultations',{method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'vet-agent'},body:JSON.stringify({sessionId:f.sessionId,question:'Options?'})});
  assert.equal(response.status,409);assert.deepEqual(await response.json(),{error:'The FDA drug catalog is out of date',asOf:'2026-01-01'});
  assert.equal(f.calls(),0);assert.deepEqual(await f.store.listAgentMessages({}),[]);
  assert.ok((await f.store.listAuditEvents({})).some(e=>e.action==='request_rejected'&&e.outcome==='denied'&&e.metadata.status===409));
  const status=await (await f.fetch('/api/rx/status')).json();assert.equal(status.catalog.blocked,true);assert.equal(status.error,'The FDA drug catalog is out of date');
  for(const route of ['/health','/readyz']) {const res=await f.fetch(route);assert.equal(res.status,200);assert.equal((await res.json()).catalog.blocked,true);}
});
test('HTTP stale response includes catalog metadata and exact warning text',async(t)=>{
  const f=await appFixture(t,191);
  const res=await f.fetch('/api/visits/v-age/rx-consultations',{method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'vet-agent'},body:JSON.stringify({sessionId:f.sessionId,question:'Options?'})});
  assert.equal(res.status,200);const body=await res.json();
  assert.deepEqual(body.catalog,{version:'2026-01',asOf:'2026-01-01',ageDays:191,stale:true});
  assert.match(body.answer,/The FDA drug catalog is 191 days old \(from 2026-01-01\)\. The scheduled update may have failed\. Check with your administrator\./);
});
test('real agent logs stale validation and blocks standalone use before A2A',async(t)=>{
  const temp=await createTempStore({patients:[{id:'p-age',name:'Age Test',species:'dog'}]});t.after(()=>temp.close());
  const catalog=createDrugCatalog(); let calls=0;
  const factory=async()=>({subscribe(fn){this.fn=fn;return()=>{};},async prompt(){calls++;this.fn({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:JSON.stringify({catalogAsOf:catalog.asOf,species:'dog',options:[],questions:[],noApprovedOption:true,noApprovedOptionReason:'No approved option',rejectedCount:0})}});}});
  const options={store:temp.store,catalog,catalogManifest:manifest,env:{},executor:{type:'system',id:'rx-agent'},sessionFactory:factory};
  const input={patientId:'p-age',question:'Options?',initiator:{type:'anonymous'}};
  const result=await createRxAgent({...options,now:nowAt(191)}).consult(input);
  assert.equal(result.ok,true); assert.equal(result.catalog.stale,true);assert.match(result.answer,/191 days old/);
  const rows=await temp.store.listAgentMessages({});assert.equal(JSON.parse(rows.find(r=>r.kind==='validation').content).stale,true);
  const blocked=await createRxAgent({...options,now:nowAt(366)}).consult(input);
  assert.equal(blocked.code,'catalog_expired');assert.equal(calls,1);assert.equal((await temp.store.listAgentMessages({})).length,rows.length);
});
