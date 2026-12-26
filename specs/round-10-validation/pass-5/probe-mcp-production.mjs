import assert from 'node:assert/strict';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createTempStore } from '../../../test/helpers/app.js';
const temp=await createTempStore();
const clean=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('VET_')));
try {
 for(const mode of ['production',undefined]) {
  const transport=new StdioClientTransport({command:process.execPath,args:[path.resolve('agent-home/mcp/server.js')],cwd:temp.directory,stderr:'pipe',env:{...clean,VET_DATA_DIR:path.dirname(temp.patientsPath),...(mode?{VET_MODE:mode}:{})}});
  const client=new Client({name:'validator-synthetic',version:'1'});
  transport.stderr.on('data',()=>{});
  try {
   await client.connect(transport);
   const before=(await temp.store.listPatients()).length;
   const result=await client.callTool({name:'bulk_intake',arguments:{filename:'synthetic.csv',content:`name,species\nSynthetic ${mode??'missing'},cat\n`}});
   const after=(await temp.store.listPatients()).length;
   console.log(JSON.stringify({mode:mode??'missing',result,before,after,unauthenticatedWrite:after>before}));
   assert.equal(after,before,'production intake must not write');
   assert.equal(result.isError,true);
  } finally {await client.close();}
 }
} finally {await temp.close();}
