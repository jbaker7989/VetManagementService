import { decode } from './ecfrParser.js';

const plain = (xml) => decode(xml.replace(/<[^>]*>/g, ' ')).replace(/\s+/gu, ' ').trim();
const numbers = (text) => [...new Set([...text.matchAll(/\b\d{3}[-–]\d{3}\b/g)].map(([v])=>v.replace('–','-')))].sort();
const applicationNumbers = (text) => [...new Set([...text.matchAll(/\b(?:A?NADA|CNADA)s?\b\s*\)?\s*(?:Nos?\.?\s*)?((?:\d{3}[-–]\d{3})(?:\s*(?:,|and|&)\s*\d{3}[-–]\d{3})*)/gi)].flatMap((m)=>numbers(m[1])))].sort();

function validateXml(xml) {
  if (typeof xml !== 'string') throw Error('Malformed XML: missing text');
  const stack=[];
  let roots=0;
  const tags=xml.match(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<[^>]*>/g)??[];
  for (const tag of tags) {
    if (/^<(!|\?)/.test(tag)) continue;
    const match=/^<(\/?)([A-Za-z_][\w:.-]*)(?:\s[^<>]*?)?\s*\/?\s*>$/.exec(tag);
    if (!match) throw Error('Malformed XML: invalid tag');
    if (match[1]) {
      if(stack.pop()!==match[2]) throw Error('Malformed XML: mismatched tag');
    } else {
      if (!stack.length) roots++;
      if (!/\/\s*>$/.test(tag)) stack.push(match[2]);
    }
  }
  if(roots!==1 || stack.length) throw Error('Malformed XML: incomplete document');
}

// Mixed rules contain approvals and sponsor changes as well as withdrawals. Never
// collect all numbers from such a document: only the explicit withdrawal section.
export function parseSafetyNotice(document, xml) {
  for (const field of ['document_number','title','publication_date','type','abstract','html_url']) {
    if (typeof document?.[field] !== 'string' || !document[field]) throw Error(`Malformed notice: ${field}`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(document.publication_date) || !Array.isArray(document.cfr_references)) throw Error('Malformed notice date/CFR references');
  validateXml(xml);
  const title=document.title;
  let kind;
  if (/withdrawal of approval|withdraw approval/i.test(title)) kind='withdrawal';
  else if (/recall/i.test(title)) kind='recall';
  else if (/safety communication|safety alert|drug safety|proposal to withdraw|opportunity for.*hearing|revocation of approved method/i.test(title)) kind='safety-communication';
  else return null; // Search results can include administrative documents.
  if (/proposal|propos(?:e|ing)/i.test(title)) kind='safety-communication';
  const reviewOnly=kind==='withdrawal' && /partial|part of|correction/i.test(title);
  let scope=xml, apps=[], products=[];
  let unparseable=false;
  if (reviewOnly) unparseable=true;
  else if (kind==='withdrawal' && document.type==='Rule') {
    const sections=[...xml.matchAll(/<HD\b[^>]*SOURCE="HD1"[^>]*>([\s\S]*?)<\/HD>([\s\S]*?)(?=<HD\b[^>]*SOURCE="HD1"|$)/g)];
    const withdrawals=sections.filter((m)=>/withdrawals? of approval/i.test(plain(m[1])));
    if (!withdrawals.length) unparseable=true;
    scope=withdrawals.map((m)=>m[2]).join('\n');
    apps=numbers(plain(scope));
    for (const row of scope.matchAll(/<ROW\b[^>]*>([\s\S]*?)<\/ROW>/g)) {
      const cells=[...row[1].matchAll(/<ENT\b[^>]*>([\s\S]*?)<\/ENT>/g)].map((m)=>plain(m[1]));
      const index=cells.findIndex((cell)=>/^\d{3}-\d{3}$/.test(cell));
      if(index>=0 && cells[index+1]) products.push(cells[index+1]);
    }
  } else apps=applicationNumbers(document.abstract+' '+plain(scope));
  // Unrecognized application formats stay unmatched and hold withdrawal review.
  return { id:document.document_number, kind, date:document.publication_date,
    applicationNumbers:apps, products:[...new Set(products)], citation:`Federal Register ${document.document_number}`,
    url:document.html_url, summary:document.abstract, cfrReferences:document.cfr_references,
    ...(unparseable ? {unparseable:true} : {}) };
}

export function applySafetyNotices(catalog, records, {previousCatalog={drugs:[]}, previousUnmatched=[]}={}) {
  const old=new Map(previousCatalog.drugs.map((d)=>[d.cfr,d]));
  const drugs=catalog.drugs.map((drug)=>{
    const prior=old.get(drug.cfr);
    const notices=new Map([...(prior?.notices??[]),...(drug.notices??[])].map((n)=>[n.id,n]));
    return {...drug, ...(prior?.status==='withdrawn'?{status:'withdrawn',withdrawal:prior.withdrawal}:{}),
      withdrawnApplications:[...new Set([...(prior?.withdrawnApplications??[]),...(drug.withdrawnApplications??[])])].sort(),
      notices:[...notices.values()]};
  });
  const added=[], unmatched=[], sourceDisagreements=[], newlyWithdrawn=[], partialWithdrawals=[];
  for(const record of records) {
    const matched=new Set();
    for(const drug of drugs) {
      const applications=record.applicationNumbers.filter((n)=>(drug.applications??[]).includes(n));
      if(!applications.length) continue;
      applications.forEach((n)=>matched.add(n));
      const newNotice=!drug.notices.some((n)=>n.id===record.id);
      if(newNotice) {
        const {id,kind,date,citation,url,summary}=record;
        drug.notices.push({id,kind,date,citation,url,summary});
        if(!(old.get(drug.cfr)?.notices??[]).some((n)=>n.id===id)) added.push({cfr:drug.cfr,noticeId:id,kind});
      }
      if(record.kind==='withdrawal') {
        drug.withdrawnApplications=[...new Set([...drug.withdrawnApplications,...applications])].sort();
        const remaining=drug.applications.filter((n)=>!drug.withdrawnApplications.includes(n));
        if(drug.applications.length && !remaining.length) {
          if(drug.status!=='withdrawn') newlyWithdrawn.push(drug.cfr);
          drug.status='withdrawn';
          drug.withdrawal={date:record.date,citation:record.citation,url:record.url};
        } else if(newNotice) {
          partialWithdrawals.push({cfr:drug.cfr,noticeId:record.id,applicationNumbers:applications,remaining});
        }
      }
    }
    const missing=record.applicationNumbers.filter((n)=>!matched.has(n));
    if(!record.applicationNumbers.length || missing.length) unmatched.push({noticeId:record.id,kind:record.kind,
      applicationNumbers:missing,citation:record.citation,cfrReferences:record.cfrReferences??[]});
  }
  // Carry unresolved items forward even after they fall outside the incremental window.
  for(const prior of previousUnmatched) if(!records.some((n)=>n.id===prior.noticeId)) unmatched.push(prior);
  for(const row of unmatched) if(row.kind==='withdrawal' && !previousUnmatched.some((p)=>JSON.stringify(p)===JSON.stringify(row))) {
    sourceDisagreements.push({...row,kind:'unmatched-withdrawal',detail:`Unmatched withdrawal ${row.noticeId}; application match required; CFR references ${JSON.stringify(row.cfrReferences)}`});
  }
  return {catalog:{...catalog,drugs},notices:{newlyWithdrawn:[...new Set(newlyWithdrawn)].sort(),added,unmatched,partialWithdrawals},sourceDisagreements};
}
