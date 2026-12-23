import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { parseSafetyNotice, applySafetyNotices } from '../lib/rx/safetyNotices.js';
import { importSafetyNotices } from '../scripts/importers/safety-notices.js';
import { buildCatalog } from '../scripts/build-catalog.js';
import { createDrugCatalog } from '../lib/rx/drugCatalog.js';
import { validateRecommendation } from '../lib/rx/recommendation.js';
import { diffCatalogs } from '../lib/rx/catalogDiff.js';

const from = path.resolve('test/fixtures/safety-notices');
const now = () => new Date('2026-12-22T00:00:00Z');
const page = JSON.parse(await readFile(path.join(from, 'page-1.json')));
const parsed = async (i) => parseSafetyNotice(page.results[i], await readFile(path.join(from, `${page.results[i].document_number}.xml`), 'utf8'));
const drug = { cfr:'21 CFR 522.2662', name:'Example', species:['dog'], route:'oral', prescriptionOnly:true,
  text:'Conditions of use in dogs—(1) Amount. 1 mg daily. (2) Indications. Relief of pain. (3) Limitations. Use with care.', applications:['141-389'] };
const catalog = { asOf:'2026-12-22', drugs:[drug] };
const source = [{ name:'ecfr', floor:1, run:async()=>({ catalog, provenance:{asOf:catalog.asOf, inputs:[]} }) }];
async function temp(t) { const dir=await mkdtemp(path.join(os.tmpdir(),'safety-notices-')); t.after(()=>rm(dir,{recursive:true,force:true})); return dir; }

test('unit: real FR single and multiple application withdrawals retain exact excerpts', async()=>{
  const single=await parsed(0), multi=await parsed(1);
  assert.equal(single.id,'2024-24106'); assert.deepEqual(single.applicationNumbers,['141-389']);
  assert.ok(page.results[0].abstract.includes(single.summary));
  assert.deepEqual(multi.applicationNumbers,['047-955','200-183','200-188','200-196','200-229','200-408']);
  assert.ok(!multi.applicationNumbers.includes('141-299'));
});
test('unit: real plural heading parses; title-only withdrawal is held unmatched for review',async()=>{
  const documents=JSON.parse(await readFile(path.join(from,'review-cases.json')));
  const notices=await Promise.all(documents.map(async(d)=>parseSafetyNotice(d,await readFile(path.join(from,`${d.document_number}.xml`),'utf8'))));
  assert.deepEqual(notices[0].applicationNumbers,['030-578','042-910','118-877','132-448']);
  assert.deepEqual(notices[1].applicationNumbers,[]);
  assert.equal(notices[1].unparseable,true);
  assert.equal(applySafetyNotices(catalog,[notices[1]]).sourceDisagreements[0].kind,'unmatched-withdrawal');
});
test('unit: truncated XML fails closed',()=>{
  assert.throws(()=>parseSafetyNotice(page.results[0],'<NOTICE><P>Incomplete'),/Malformed XML/);
});
test('integration: application withdrawal blocks search and normal recommendation validation, never CFR alone', async()=>{
  const notice=await parsed(0), result=applySafetyNotices(catalog,[notice]);
  const loaded=createDrugCatalog({catalog:result.catalog});
  assert.equal(loaded.search({query:'Example',species:'dog'}).results.length,0);
  assert.equal(loaded.get(drug.cfr).withdrawal.citation,notice.citation);
  const validated=validateRecommendation({catalogAsOf:catalog.asOf,species:'dog',noApprovedOption:false,noApprovedOptionReason:null,
    options:[{cfr:drug.cfr,name:drug.name,route:'oral',rxOnly:true,species:['dog'],labelAmountQuote:'1 mg daily.',indicationsQuote:'Relief of pain.',cautions:[]}],questions:[],rejectedCount:0}, {catalog:loaded,species:'dog'});
  assert.match(validated.rejected[0].reason,/withdrawn/);
  const unmatched=applySafetyNotices({...catalog,drugs:[{...drug,applications:[]}]},[notice]);
  assert.notEqual(unmatched.catalog.drugs[0].status,'withdrawn');
  assert.equal(unmatched.notices.unmatched[0].noticeId,notice.id);
  assert.equal(unmatched.sourceDisagreements[0].kind,'unmatched-withdrawal');
});
test('unit: synthetic normalized safety and recall records attach exactly and deduplicate', async()=>{
  const withdrawal=await parsed(0);
  const records=['safety-communication','recall'].map((kind)=>({...withdrawal,id:`synthetic-${kind}`,kind,summary:'Exact source excerpt.'}));
  const one=applySafetyNotices(catalog,records);
  assert.equal(one.catalog.drugs[0].notices.length,2);
  assert.equal(one.catalog.drugs[0].notices[0].summary,records[0].summary);
  const two=applySafetyNotices(one.catalog,records,{previousCatalog:one.catalog});
  assert.deepEqual(two.notices.added,[]); assert.equal(two.catalog.drugs[0].notices.length,2);
  assert.deepEqual(createDrugCatalog({catalog}).get(drug.cfr).notices,[]);
});
test('unit: standalone catalog diff exposes K2 notices without an importer',async()=>{
  const record=await parsed(0), applied=applySafetyNotices(catalog,[record]);
  const diff=diffCatalogs(catalog,applied.catalog);
  assert.deepEqual(diff.notices.newlyWithdrawn,[drug.cfr]);
  assert.deepEqual(diff.notices.added,[{cfr:drug.cfr,noticeId:record.id,kind:'withdrawal'}]);
});
test('unit: partial application matches remain reviewable and previous withdrawals survive fresh CFR input',async()=>{
  const notice=await parsed(1);
  const one=applySafetyNotices({...catalog,drugs:[{...drug,applications:['047-955']}]},[notice]);
  assert.equal(one.notices.unmatched.length,1);
  const two=applySafetyNotices(catalog,[],{previousCatalog:one.catalog});
  assert.equal(two.catalog.drugs[0].status,'withdrawn');
  assert.equal(two.catalog.drugs[0].notices.length,1);
});
test('integration: empty source succeeds; unreachable or malformed pages fail closed',async(t)=>{
  const empty=await temp(t); await writeFile(path.join(empty,'page-1.json'),await readFile(path.join(from,'empty.json')));
  assert.equal((await importSafetyNotices({from:empty,now})).records.length,0);
  await assert.rejects(importSafetyNotices({now,fetchImpl:async()=>{throw Error('offline');}}),/offline/);
  await assert.rejects(importSafetyNotices({now,fetchImpl:async()=>({ok:true,text:async()=>'{"results":[]}'})}),/malformed/i);
});
test('integration: FR omits next_page_url on its final page',async()=>{
  const result=await importSafetyNotices({now,fetchImpl:async()=>({ok:true,text:async()=>JSON.stringify({count:0,total_pages:0,results:[]})})});
  assert.equal(result.records.length,0);
});
test('integration: pages use the previous inclusive date and a failed later page fails',async()=>{
  const calls=[];
  await assert.rejects(importSafetyNotices({since:'2026-01-02',now,fetchImpl:async(url)=>{
    calls.push(String(url)); if(calls.length===2) throw Error('page two offline');
    return {ok:true,text:async()=>JSON.stringify({...page,results:[],count:1,total_pages:2,next_page_url:'https://www.federalregister.gov/api/v1/documents.json?page=2'})};
  }}),/page two offline/);
  assert.match(decodeURIComponent(calls[0]),/publication_date\]\[gte\]=2026-01-02/);
});
test('end-to-end: local fixture build twice preserves notices, hashes and diff versions',async(t)=>{
  const outputDir=await temp(t);
  const options={outputDir,sources:source,noticesFrom:from,now,report:()=>{}};
  const first=await buildCatalog(options);
  // Green Book disabled deliberately clears application matches: review, never CFR withdrawal.
  assert.equal(first.diff.notices.unmatched.length,2);
  assert.equal(first.diff.sourceDisagreements.length,2);
  assert.equal(first.diff.previousCatalogVersion,null);
  assert.equal(first.diff.catalogVersion,'2026-12');
  assert.equal(first.manifest.sources.safetyNotices.recordCount,2);
  assert.match(first.manifest.sources.safetyNotices.inputs[0].sha256,/^[a-f0-9]{64}$/);
  const second=await buildCatalog(options);
  assert.equal(second.diff.previousCatalogVersion,'2026-12');
  assert.deepEqual(second.diff.notices.added,[]); assert.deepEqual(second.diff.notices.newlyWithdrawn,[]);
  assert.equal(second.diff.sourceDisagreements.length,0);
  const before=await readFile(path.join(outputDir,'fda-approved-drugs.json'));
  await assert.rejects(buildCatalog({...options,noticesFrom:undefined,safetyNotices:{fetchImpl:async()=>{throw Error('offline');}}}),/offline/);
  assert.deepEqual(await readFile(path.join(outputDir,'fda-approved-drugs.json')),before);
  const cli=JSON.parse(execFileSync(process.execPath,['scripts/importers/safety-notices.js','--from',from,'--as-of','2026-12-22'],{encoding:'utf8'}));
  assert.equal(cli.records.length,2);
});

test('integration: removedDrugs uses previous names and leaves removed unchanged',async(t)=>{
  const outputDir=await temp(t);
  const removedDrug={...drug,cfr:'21 CFR 522.9999',name:'Previous product name'};
  await writeFile(path.join(outputDir,'fda-approved-drugs.json'),JSON.stringify({...catalog,drugs:[drug,removedDrug]}));
  const options={outputDir,sources:source,greenBook:null,now,report:()=>{}};
  const first=await buildCatalog(options);
  assert.deepEqual(first.diff.removed,[removedDrug.cfr]);
  assert.deepEqual(first.diff.removedDrugs,[{cfr:removedDrug.cfr,name:removedDrug.name}]);
  assert.deepEqual(JSON.parse(await readFile(path.join(outputDir,'catalog-diff.json'),'utf8')).removedDrugs,first.diff.removedDrugs);
  const second=await buildCatalog(options);
  assert.deepEqual(second.diff.removed,[]);
  assert.deepEqual(second.diff.removedDrugs,[]);
});

test('unit: shared sections accumulate withdrawn applications across fresh catalogs idempotently',async()=>{
  const firstNotice=await parsed(0);
  const shared={...catalog,drugs:[{...drug,applications:['141-389','141-999']}]};
  const one=applySafetyNotices(shared,[firstNotice,firstNotice]);
  assert.notEqual(one.catalog.drugs[0].status,'withdrawn');
  assert.equal(one.catalog.drugs[0].withdrawal,undefined);
  assert.deepEqual(one.catalog.drugs[0].withdrawnApplications,['141-389']);
  assert.deepEqual(one.notices.partialWithdrawals,[{cfr:drug.cfr,noticeId:firstNotice.id,applicationNumbers:['141-389'],remaining:['141-999']}]);
  assert.deepEqual(one.sourceDisagreements,[]);
  const repeat=applySafetyNotices(shared,[firstNotice],{previousCatalog:one.catalog});
  assert.deepEqual(repeat.catalog,one.catalog);
  assert.deepEqual(repeat.notices.partialWithdrawals,[]);
  assert.deepEqual(repeat.notices.added,[]);
  const secondNotice={...firstNotice,id:'synthetic-second-withdrawal',applicationNumbers:['141-999']};
  const two=applySafetyNotices(shared,[secondNotice],{previousCatalog:one.catalog});
  assert.equal(two.catalog.drugs[0].status,'withdrawn');
  assert.deepEqual(two.catalog.drugs[0].withdrawnApplications,['141-389','141-999']);
  assert.deepEqual(two.notices.newlyWithdrawn,[drug.cfr]);
  const final=applySafetyNotices(shared,[secondNotice],{previousCatalog:two.catalog});
  assert.deepEqual(final.catalog,two.catalog);
  assert.deepEqual(final.notices.newlyWithdrawn,[]);
  assert.deepEqual(final.notices.added,[]);
  assert.deepEqual(final.notices.partialWithdrawals,[]);
  assert.deepEqual(shared.drugs[0].applications,['141-389','141-999']);
  assert.equal(shared.drugs[0].withdrawnApplications,undefined);
});

test('integration: partial withdrawals remain searchable until the last application is withdrawn',async()=>{
  const notice=await parsed(0);
  const shared={...catalog,drugs:[{...drug,applications:['141-389','141-999']}]};
  const one=applySafetyNotices(shared,[notice]);
  assert.equal(createDrugCatalog({catalog:one.catalog}).search({query:'Example',species:'dog'}).results.length,1);
  const two=applySafetyNotices(shared,[{...notice,id:'synthetic-final',applicationNumbers:['141-999']}],{previousCatalog:one.catalog});
  const loaded=createDrugCatalog({catalog:two.catalog});
  assert.equal(loaded.search({query:'Example',species:'dog'}).results.length,0);
  const validated=validateRecommendation({catalogAsOf:catalog.asOf,species:'dog',noApprovedOption:false,noApprovedOptionReason:null,
    options:[{cfr:drug.cfr,name:drug.name,route:'oral',rxOnly:true,species:['dog'],labelAmountQuote:'1 mg daily.',indicationsQuote:'Relief of pain.',cautions:[]}],questions:[],rejectedCount:0}, {catalog:loaded,species:'dog'});
  assert.equal(validated.rejected[0].reason,'drug is withdrawn');
});

test('end-to-end: fixture builds publish partial withdrawals and preserve cumulative state',async(t)=>{
  const outputDir=await temp(t), noticesFrom=await temp(t), greenFrom=path.join(outputDir,'synthetic-green.csv');
  const document=page.results[0];
  await writeFile(path.join(noticesFrom,'page-1.json'),JSON.stringify({count:1,total_pages:1,results:[document]}));
  await writeFile(path.join(noticesFrom,`${document.document_number}.xml`),await readFile(path.join(from,`${document.document_number}.xml`)));
  await writeFile(greenFrom,'Application Number,Application Type,Trade Name,Active Ingredients,Sponsor,Species,Status,CFR\n141-389,NADA,Example,Example,Synthetic Sponsor Inc.,dog,approved,522.2662\n141-999,NADA,Example,Example,Synthetic Sponsor Inc.,dog,approved,522.2662\n');
  const options={outputDir,sources:source,noticesFrom,now,report:()=>{},greenBook:{from:greenFrom,asOf:catalog.asOf,labelersFrom:path.resolve('test/fixtures/green-book-synthetic-labelers.xml')}};
  const first=await buildCatalog(options);
  assert.notEqual(first.catalog.drugs[0].status,'withdrawn');
  assert.deepEqual(first.diff.notices.partialWithdrawals,[{cfr:drug.cfr,noticeId:document.document_number,applicationNumbers:['141-389'],remaining:['141-999']}]);
  assert.deepEqual(first.diff.sourceDisagreements,[]);
  const second=await buildCatalog(options);
  assert.deepEqual(second.catalog.drugs[0].withdrawnApplications,['141-389']);
  assert.deepEqual(second.diff.notices.partialWithdrawals,[]);
  assert.deepEqual(second.diff.notices.added,[]);
  assert.equal(createDrugCatalog({catalogPath:path.join(outputDir,'fda-approved-drugs.json')}).search({query:'Example',species:'dog'}).results.length,1);
  const nextDocument={...document,document_number:'synthetic-final',abstract:document.abstract.replaceAll('141-389','141-999')};
  await writeFile(path.join(noticesFrom,'page-1.json'),JSON.stringify({count:1,total_pages:1,results:[nextDocument]}));
  await writeFile(path.join(noticesFrom,'synthetic-final.xml'),(await readFile(path.join(from,`${document.document_number}.xml`),'utf8')).replaceAll('141-389','141-999'));
  const third=await buildCatalog(options);
  assert.equal(third.catalog.drugs[0].status,'withdrawn');
  assert.deepEqual(third.catalog.drugs[0].withdrawnApplications,['141-389','141-999']);
  assert.deepEqual(third.diff.withdrawn,[drug.cfr]);
  assert.deepEqual(third.diff.notices.newlyWithdrawn,[drug.cfr]);
});
