// The SDK's exported runToolCall follows the same execution/error conversion as a model-issued call; no provider call.
import assert from 'node:assert/strict';
import {runToolCall} from '@earendil-works/pi-agent-core';
import {createTempStore} from '../../../test/helpers/app.js';
import {createApprovalGate} from '../../../lib/approvalGate.js';
import {createSessionTools} from '../../../lib/tools.js';
import {createWorkflowAudit,agentExecutor} from '../../../lib/workflowAudit.js';
const temp=await createTempStore({patients:[{id:'p-validator',name:'Synthetic',species:'cat'}]});
const secretText='SQLITE_IOERR: /var/lib/vetscribe/clinic.db disk I/O error';
const workflow=createWorkflowAudit({dataStore:temp.store,executor:agentExecutor(null)});
const run=await workflow.startRun({initiator:{type:'anonymous',id:null,clinicId:null,role:null},source:'chat'});
const broken={...temp.store,findPatient:async()=>{throw new Error(secretText);}};
const gate=createApprovalGate({store:broken,workflow});
try {
 const tools=createSessionTools({store:broken,approvals:gate,workflow,sessionId:'validator',context:'chat',currentRun:()=>run});
 const toolCall={type:'toolCall',id:'validator-call',name:'upsert_patient',arguments:{id:'p-validator',breed:'Synthetic breed'}};
 const assistantMessage={role:'assistant',content:[toolCall]};
 const outcome=await runToolCall(toolCall,{tools,assistantMessage,context:{messages:[assistantMessage],tools}});
 console.log(JSON.stringify(outcome));
 assert.equal(outcome.isError,true);
 assert.ok(!JSON.stringify(outcome).includes(secretText),'internal driver text must stay hidden');
 assert.equal(outcome.result.content[0].text,'The upsert_patient tool failed; nothing was saved.');
} finally {await gate.cancelAll();await workflow.endRun(run,{outcome:'failure',reason:'agent_error'});await temp.close();}
