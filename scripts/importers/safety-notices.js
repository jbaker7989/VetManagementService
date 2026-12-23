#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseSafetyNotice } from '../../lib/rx/safetyNotices.js';

const API='https://www.federalregister.gov/api/v1/documents.json';
const fields=['document_number','title','publication_date','type','cfr_references','abstract','full_text_xml_url','html_url'];
export function safetyNoticeQuery(since,asOf,term='"withdrawal of approval" "new animal drug"') {
  const url=new URL(API);
  url.searchParams.set('conditions[agencies][]','food-and-drug-administration');
  url.searchParams.set('conditions[term]',term);
  url.searchParams.set('conditions[publication_date][gte]',since);
  url.searchParams.set('conditions[publication_date][lte]',asOf);
  url.searchParams.set('per_page','1000'); url.searchParams.set('order','oldest');
  fields.forEach((field)=>url.searchParams.append('fields[]',field));
  return url.href;
}
function official(url) {
  const target=new URL(url);
  if(target.protocol!=='https:' || target.hostname!=='www.federalregister.gov' || target.username || target.password) throw Error('Notice URL must be public Federal Register HTTPS');
  return target.href;
}
export async function importSafetyNotices({from,since,asOf,now=()=>new Date(),fetchImpl=fetch}={}) {
  asOf??=now().toISOString().slice(0,10);
  if(!since) {const start=new Date(`${asOf}T00:00:00Z`); start.setUTCFullYear(start.getUTCFullYear()-3); since=start.toISOString().slice(0,10);}
  for(const date of [since,asOf]) if(!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(`${date}T00:00:00Z`).toISOString().slice(0,10)!==date) throw Error('Invalid safety notice as-of date');
  if(since>asOf) throw Error('Safety notice source date is in the future');
  const url=safetyNoticeQuery(since,asOf), inputs=[], records=new Map(), visited=new Set();
  async function input(name,target) {
    let raw;
    if(from) raw=await readFile(path.join(from,name),'utf8');
    else {const response=await fetchImpl(official(target),{redirect:'error',signal:AbortSignal.timeout(60_000)});
      if(!response.ok) throw Error(`Safety notices HTTP ${response.status}`); raw=await response.text();}
    inputs.push({name,sha256:createHash('sha256').update(raw).digest('hex')}); return raw;
  }
  const queries=from ? [{prefix:'',url}] : [
    {prefix:'',url},
    {prefix:'safety-',url:safetyNoticeQuery(since,asOf,'"animal drug" "safety communication"')},
    {prefix:'recall-',url:safetyNoticeQuery(since,asOf,'"animal drug" recall')},
  ];
  for (const query of queries) {
  let next=query.url, pageNumber=0, expectedPages, expectedCount, seen=0;
  while(next) {
    if(visited.has(next)) throw Error('Malformed safety response: pagination cycle'); visited.add(next);
    const page=JSON.parse(await input(`${query.prefix}page-${++pageNumber}.json`,next));
    // The real API returns only description/count for zero hits.
    if (page.count === 0) {
      if (!Object.hasOwn(page, 'results')) page.results=[];
      if (!Object.hasOwn(page, 'total_pages')) page.total_pages=0;
    }
    if(!Array.isArray(page.results) || !Number.isInteger(page.count) || page.count<0 || !Number.isInteger(page.total_pages) || page.total_pages<0 || !(page.next_page_url==null || typeof page.next_page_url==='string')) throw Error('Malformed safety response');
    expectedPages??=page.total_pages; expectedCount??=page.count;
    if(expectedPages!==page.total_pages || expectedCount!==page.count) throw Error('Malformed safety response: changing pagination');
    for(const document of page.results) {
      if(!/^[A-Za-z0-9-]+$/.test(document.document_number??'')) throw Error('Malformed document number');
      const xml=await input(`${document.document_number}.xml`,document.full_text_xml_url);
      const record=parseSafetyNotice(document,xml); if(record) records.set(record.id,record); seen++;
    }
    next=page.next_page_url;
  }
  if(seen!==expectedCount || pageNumber!==Math.max(1,expectedPages)) throw Error('Malformed safety response: incomplete pagination');
  }
  return {records:[...records.values()],unparseable:[...records.values()].filter((r)=>r.unparseable).length,unparseableThreshold:0,
    provenance:{asOf,since,url,queryUrls:queries.map((q)=>q.url),fetchedAt:from?null:now().toISOString(),inputs,recordCount:records.size}};
}
export async function safetyNoticesCli(args=process.argv.slice(2)) {
  const options={}, flags={'--from':'from','--since':'since','--as-of':'asOf'};
  for(let i=0;i<args.length;i+=2) {if(!flags[args[i]] || !args[i+1]) throw Error('Usage: safety-notices.js [--from dir] [--since YYYY-MM-DD] [--as-of YYYY-MM-DD]'); options[flags[args[i]]]=args[i+1];}
  const result=await importSafetyNotices(options); console.log(JSON.stringify(result,null,2)); return result;
}
if(process.argv[1] && import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href) safetyNoticesCli().catch((e)=>{console.error(e.message);process.exitCode=1;});
