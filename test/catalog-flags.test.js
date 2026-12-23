import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createTempStore } from './helpers/app.js';
import { createApp } from '../server.js';
import { serve, call, signIn, clinicEnv, machine, sha256 } from './helpers/audit-history.js';
import { startOidcProvider } from './helpers/oidc-provider.js';
const now = () => Date.parse('2026-12-22T12:00:00Z');
const catalog = {drugs:[{cfr:'21 CFR 520.304',name:'Carprofen',tradeNames:['Rimadyl']},{cfr:'21 CFR 520.1',name:'Other'}]};
const diff = {catalogVersion:'2026-12',previousCatalogVersion:'2026-11',withdrawn:['21 CFR 520.304'],removed:['21 CFR 520.2'],changed:[{cfr:'21 CFR 520.1',fields:{text:{old:'a',new:'b'}}}],notices:{newlyWithdrawn:['21 CFR 520.304'],added:[],unmatched:[]}};
const rx = {name:'Carprofen',fdaReference:'21 CFR 520.304',prescribedBy:'Dr Vet',prescribedAt:'2025-01-01T00:00:00Z'};
const patients = [{id:'p-flag',name:'Flag Dog',species:'dog'},{id:'p-dead',name:'Deceased',species:'dog',isActive:false}];
const visits = [{id:'v-flag',patientId:'p-flag',status:'checked-in',medications:[rx,{...rx,fdaReference:undefined,name:'rIMADYL'}]},
{id:'v-old',patientId:'p-flag',status:'closed',medications:[rx]},
{id:'v-dead',patientId:'p-dead',status:'checked-in',medications:[rx]},
{id:'v-recent',patientId:'p-flag',status:'closed',medications:[{...rx,prescribedAt:'2026-12-01T00:00:00Z',fdaReference:'520.1',name:'Other',prescribedBy:'Dr Other'}]}];
const input = {catalogVersion:'2026-12',catalog,diff,now,activeDays:180};
async function temp(t) {const f=await createTempStore({patients,visits});t.after(()=>f.close());return f;}

test('unit detection: CFR priority, exact trade names, activity and change fields',async()=>{
 const {detectCatalogFlags}=await import('../lib/catalogFlags.js');
 const found=detectCatalogFlags({...input,patients,visits});
 assert.equal(found.length,3);assert.equal(found[0].change,'withdrawn');assert.equal(found[0].confidence,'confirmed');assert.equal(found[1].confidence,'possible');assert.equal(found[2].change,'label-changed');
 assert.equal(detectCatalogFlags({...input,patients,visits:[{...visits[0],medications:[{...rx,name:'Carprofen extra',fdaReference:undefined},{...rx,fdaReference:'520.999'}]}]}).length,0);
 const changed={...diff,withdrawn:[],removed:[],changed:[{cfr:rx.fdaReference,fields:{name:{old:'x',new:'y'}}}]};
 assert.equal(detectCatalogFlags({...input,diff:changed,patients,visits}).length,0);
 for(const field of ['species','prescriptionOnly','text']) assert.equal(detectCatalogFlags({...input,diff:{...changed,changed:[{cfr:rx.fdaReference,fields:{[field]:{old:1,new:2}}}]},patients,visits:[visits[0]]}).length,2);
 assert.equal(detectCatalogFlags({...input,diff:{...changed,removed:[rx.fdaReference]},patients,visits:[visits[0]]})[0].change,'removed');
});
test('unit config rejects invalid active day settings and app validates at construction',async()=>{
 const {catalogFlagsConfig}=await import('../lib/catalogFlags.js');
 assert.equal(catalogFlagsConfig({}).activeDays,180);
 for(const value of ['0','-1','',' 2','1.2','1e2','9007199254740992']) {
 assert.throws(()=>catalogFlagsConfig({RX_ACTIVE_PRESCRIPTION_DAYS:value}),/RX_ACTIVE_PRESCRIPTION_DAYS/);
 assert.throws(()=>createApp({env:{RX_ACTIVE_PRESCRIPTION_DAYS:value}}),/RX_ACTIVE_PRESCRIPTION_DAYS/);}
});
test('SQLite flags are idempotent across restart, audited and preserve prescription bytes',async(t)=>{
 const f=await temp(t);await f.store.checkReady();
 const file=path.join(path.dirname(f.visitsPath),'vetscribe.sqlite');
 const db=new DatabaseSync(file);t.after(()=>db.close());
 const rows=()=>db.prepare("SELECT collection,id,data FROM records ORDER BY collection,id").all();
 const before=rows();const projection=await readFile(f.visitsPath);
 assert.equal((await f.store.processCatalogFlags(input)).length,3);
 assert.deepEqual(await f.store.processCatalogFlags(input),[]);
 assert.equal((await f.store.listCatalogFlags()).length,3);
 assert.equal((await f.store.listAuditEvents({action:'catalog.flagged'})).length,3);
 assert.equal(db.prepare("SELECT value FROM meta WHERE key='catalogFlagsVersion'").get().value,'2026-12');
 assert.deepEqual(rows(),before);assert.deepEqual(await readFile(f.visitsPath),projection);
 await f.store.close();assert.deepEqual(await f.store.processCatalogFlags(input),[]);
 assert.deepEqual(rows(),before);
 await f.store.acknowledgeCatalogFlag((await f.store.listCatalogFlags())[0].id,{actor:{type:"staff",id:"vet-1",role:"veterinarian"}});
 for(const table of ['catalog_flags','catalog_flag_acks']) for(const operation of ['UPDATE','DELETE']) assert.throws(()=>db.exec(operation==='UPDATE'?`UPDATE ${table} SET created_at='x'`:`DELETE FROM ${table}`),/append-only/);
});
test('SQLite invalid diff versions are skipped without marking and acknowledgement is atomic once per vet',async(t)=>{
 const f=await temp(t);
 for(const version of [undefined,'wrong']) assert.deepEqual(await f.store.processCatalogFlags({...input,diff:{...diff,catalogVersion:version}}),[]);
 const [flag]=await f.store.processCatalogFlags(input);
 const actor={type:'staff',id:'vet-1',role:'veterinarian'};
 await f.store.acknowledgeCatalogFlag(flag.id,{actor});
 await assert.rejects(f.store.acknowledgeCatalogFlag(flag.id,{actor}),e=>e.status===409);
 await f.store.acknowledgeCatalogFlag(flag.id,{actor:{...actor,id:'vet-2'}});
 assert.equal((await f.store.listAuditEvents({action:'catalog.flag_acknowledged'})).length,2);
 assert.equal((await f.store.listCatalogFlags({actorId:'vet-1'}))[0].acknowledged,true);
 await assert.rejects(f.store.acknowledgeCatalogFlag('missing',{actor}),e=>e.status===404);
});
async function httpFixture(t,role='veterinarian',id='vet-1') {
 const f=await temp(t); const provider=await startOidcProvider({subject:`oidc|${id}`});t.after(()=>provider.close());
 const token='catalogSyntheticMachine_0123456789abcdefghijkl';
 const env={...clinicEnv({issuer:provider.issuer,members:[{sub:`oidc|${id}`,id,role}]}),VET_API_CLIENTS:JSON.stringify([{id:'flag-machine',sha256:sha256(token),permissions:['chat']}])};
 const roster={list:async()=>[{id:'roster-1',name:'Dr Vet',staffId:'vet-1'}],listSync:()=>[{id:'roster-1',name:'Dr Vet',...(id==='vet-1'?{staffId:'vet-1'}:{})}]};
 const app=createApp({dataStore:f.store,env,veterinarians:roster,catalogFlagsCatalog:catalog,catalogDiff:diff,catalogManifest:{catalogVersion:'2026-12',sources:{ecfr:{asOf:'2026-12-01'}}},now,allowLoopbackOIDCForTests:true});
 const running=await serve(app);t.after(()=>running.close());
 const headers={...await signIn(running.base,provider),'Content-Type':'application/json'};
 return {...f,...running,headers,token};
}
test('HTTP mine resolves roster staff link, whole clinic list and audited duplicate acknowledgement',async(t)=>{
 const f=await httpFixture(t);
 const mine=await call(f.base,'/api/catalog-flags?mine=1',{headers:f.headers});assert.equal(mine.status,200);
 const flags=JSON.parse(mine.body);assert.equal(flags.length,2);assert.equal(flags[0].patientName,'Flag Dog');
 const allFlags=JSON.parse((await call(f.base,'/api/catalog-flags',{headers:f.headers})).body);
 assert.equal(allFlags.length,3);assert.deepEqual(allFlags.find(flag=>flag.change==='label-changed').diffEntry.fields,{text:{old:'a',new:'b'}});
 const post=()=>call(f.base,`/api/catalog-flags/${flags[0].id}/acknowledge`,{method:'POST',headers:f.headers,body:{actor:{id:'spoof'}}});
 assert.equal((await post()).status,200);assert.equal((await post()).status,409);
 assert.equal((await f.store.listAuditEvents({action:'catalog.flag_acknowledged'}))[0].actor.id,'vet-1');
 const other=await httpFixture(t,'veterinarian','vet-2');
 assert.deepEqual(JSON.parse((await call(other.base,'/api/catalog-flags?mine=1',{headers:other.headers})).body),[]);
 assert.equal(JSON.parse((await call(other.base,'/api/catalog-flags',{headers:other.headers})).body).length,3);
});
test('HTTP non-vet cannot acknowledge or view whole clinic and machine cannot read or acknowledge',async(t)=>{
 const f=await httpFixture(t,'staff');
 const all=await call(f.base,'/api/catalog-flags',{headers:f.headers});assert.equal(all.status,403);
 const flag=(await f.store.listCatalogFlags())[0];
 const post=(headers)=>call(f.base,`/api/catalog-flags/${flag.id}/acknowledge`,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:{}});
 assert.equal((await post(f.headers)).status,403);
 assert.equal((await call(f.base,'/api/catalog-flags?mine=1',{headers:machine(f.token)})).status,403);
 assert.equal((await post(machine(f.token))).status,403);
});
test('SQLite failures roll flags/version and acknowledgement back with their audit events',async(t)=>{
 const f=await temp(t);await f.store.checkReady();
 const db=new DatabaseSync(path.join(path.dirname(f.visitsPath),'vetscribe.sqlite'));t.after(()=>db.close());
 db.exec("CREATE TRIGGER fail_catalog_flag BEFORE INSERT ON audit_events WHEN NEW.action='catalog.flagged' BEGIN SELECT RAISE(ABORT, 'test audit failure'); END");
 await assert.rejects(f.store.processCatalogFlags(input));
 assert.equal(db.prepare('SELECT count(*) AS n FROM catalog_flags').get().n,0);
 assert.equal(db.prepare("SELECT value FROM meta WHERE key='catalogFlagsVersion'").get(),undefined);
 db.exec('DROP TRIGGER fail_catalog_flag');
 const [flag]=await f.store.processCatalogFlags(input);
 db.exec("CREATE TRIGGER fail_catalog_ack BEFORE INSERT ON audit_events WHEN NEW.action='catalog.flag_acknowledged' BEGIN SELECT RAISE(ABORT, 'test audit failure'); END");
 await assert.rejects(f.store.acknowledgeCatalogFlag(flag.id,{actor:{type:'staff',id:'vet-1',role:'veterinarian'}}));
 assert.equal(db.prepare('SELECT count(*) AS n FROM catalog_flag_acks').get().n,0);
 assert.equal((await f.store.listAuditEvents({action:'catalog.flag_acknowledged'})).length,0);
});
test('startup missing/mismatched diff logs once, stays unchecked and corrected next startup processes',async(t)=>{
 const f=await temp(t);const diagnostics=[];t.mock.method(console,'error',message=>diagnostics.push(message));
 const options={dataStore:f.store,env:{},catalogFlagsCatalog:catalog,catalogManifest:{catalogVersion:'2026-12',sources:{ecfr:{asOf:'2026-12-01'}}},now};
 for (const catalogDiff of [null,{...diff,catalogVersion:'wrong'}]) {
  const running=await serve(createApp({...options,catalogDiff}));t.after(()=>running.close());
  for(let i=0;i<2;i++) assert.equal((await fetch(`${running.base}/readyz`)).status,200);
  assert.equal((await f.store.listCatalogFlags()).length,0);
  assert.equal(await f.store.getCatalogFlagsVersion(),null);
 }
 assert.equal(diagnostics.filter(line=>line.includes('missing or mismatched catalog diff')).length,2);
 const corrected=await serve(createApp({...options,catalogDiff:diff}));t.after(()=>corrected.close());
 assert.equal((await fetch(`${corrected.base}/readyz`)).status,200);
 assert.equal((await f.store.listCatalogFlags()).length,3);
});
test('startup already checked version does not need a readable replacement catalog',async(t)=>{
 const f=await temp(t);await f.store.processCatalogFlags(input);
 assert.equal(await f.store.getCatalogFlagsVersion(),'2026-12');
 const running=await serve(createApp({dataStore:f.store,env:{},catalogDiff:diff,catalogFlagsCatalog:{},catalogManifest:{catalogVersion:'2026-12',sources:{ecfr:{asOf:'2026-12-01'}}},now}));t.after(()=>running.close());
 assert.equal((await fetch(`${running.base}/readyz`)).status,200);
 assert.equal((await f.store.listAuditEvents({action:'catalog.flagged'})).length,3);
});
test('malformed matching diff cannot silently mark a catalog checked',async(t)=>{
 const f=await temp(t);
 await assert.rejects(f.store.processCatalogFlags({...input,diff:{catalogVersion:input.catalogVersion}}),/catalog diff/i);
 assert.equal(await f.store.getCatalogFlagsVersion(),null);
});
test('unit recent closed prescriptions include exact day boundary and exclude invalid/future dates',async()=>{
 const {detectCatalogFlags}=await import('../lib/catalogFlags.js');
 const at=offset=>new Date(now()-offset*86400000).toISOString();
 const prescriptions=[at(180),at(181),at(-1),undefined,'invalid'].map(prescribedAt=>({...rx,prescribedAt}));
 const found=detectCatalogFlags({...input,patients,visits:[{...visits[0],status:'closed',medications:prescriptions}]});
 assert.equal(found.length,1);assert.equal(found[0].medicationIndex,0);
});

test('unit removed-drug names match exactly and case-insensitively as possible', async () => {
 const { detectCatalogFlags } = await import('../lib/catalogFlags.js');
 const removed = { cfr: '21 CFR 520.2', name: 'Former Drug' };
 const medications = [
  { ...rx, name: 'fORMER dRUG', fdaReference: undefined },
  { ...rx, name: 'Former Drug extra', fdaReference: undefined },
  { ...rx, name: 'Former Drug', fdaReference: '21 CFR 520.999' },
 ];
 const found = detectCatalogFlags({ ...input, diff: { ...diff, removedDrugs: [removed] }, patients,
  visits: [{ ...visits[0], medications }] });
 assert.equal(found.length, 1);
 assert.equal(found[0].cfr, removed.cfr);
 assert.equal(found[0].change, 'removed');
 assert.equal(found[0].confidence, 'possible');
 assert.equal(found[0].medicationIndex, 0);
});

test('unit older diffs without removedDrugs skip unknown names but still match removed references', async () => {
 const { detectCatalogFlags } = await import('../lib/catalogFlags.js');
 const options = { ...input, patients, visits: [{ ...visits[0],
  medications: [{ ...rx, name: 'Former Drug', fdaReference: undefined }] }] };
 assert.deepEqual(detectCatalogFlags(options), []);
 const found = detectCatalogFlags({ ...options, visits: [{ ...visits[0],
  medications: [{ ...rx, name: 'Former Drug', fdaReference: '520.2' }] }] });
 assert.equal(found.length, 1);
 assert.equal(found[0].change, 'removed');
 assert.equal(found[0].confidence, 'confirmed');
});

test('unit present removedDrugs must have valid names and CFR references', async () => {
 const { detectCatalogFlags } = await import('../lib/catalogFlags.js');
 for (const removedDrugs of [null, {}, 'bad', [null], [{}], [{ cfr: '520.2' }],
  [{ cfr: '520.2', name: ' ' }], [{ cfr: '', name: 'Former Drug' }],
  [{ cfr: 123, name: 'Former Drug' }], [{ cfr: '520.2', name: 123 }]]) {
  assert.throws(() => detectCatalogFlags({ ...input, diff: { ...diff, removedDrugs }, patients, visits }), /catalog diff/i);
 }
 assert.doesNotThrow(() => detectCatalogFlags({ ...input, diff: { ...diff, removedDrugs: [] }, patients, visits }));
});

test('SQLite removed name-only prescriptions are flagged and audited without changing prescription bytes', async (t) => {
 const f = await createTempStore({ patients, visits: [{ ...visits[0], medications: [
  { ...rx, name: 'Former Drug', fdaReference: undefined },
 ] }] });
 t.after(() => f.close());
 await f.store.checkReady();
 const db = new DatabaseSync(path.join(path.dirname(f.visitsPath), 'vetscribe.sqlite'));
 t.after(() => db.close());
 const data = () => db.prepare("SELECT data FROM records WHERE collection='visits'").all();
 const before = data();
 const projection = await readFile(f.visitsPath);
 const [flag] = await f.store.processCatalogFlags({ ...input, diff: { ...diff,
  removedDrugs: [{ cfr: '21 CFR 520.2', name: 'Former Drug' }] } });
 assert.ok(flag);
 assert.equal(flag.change, 'removed');
 assert.equal(flag.confidence, 'possible');
 assert.equal((await f.store.listAuditEvents({ action: 'catalog.flagged' })).length, 1);
 assert.equal((await f.store.listCatalogFlags())[0].drug, 'Former Drug');
 assert.deepEqual(data(), before);
 assert.deepEqual(await readFile(f.visitsPath), projection);
});
