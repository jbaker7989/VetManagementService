import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../../server.js';
import {createApprovalGate} from '../../lib/approvalGate.js';
import {createTempStore,browserFetch} from '../../test/helpers/app.js';
const temp=await createTempStore({patients:[{id:'p-validator',name:'Synthetic',species:'cat'}]});
const gate=createApprovalGate({store:temp.store,timeoutMs:60000});
const app=createApp({env:{},dataStore:temp.store,approvals:gate});
const server=app.listen(0,'127.0.0.1');await once(server,'listening');
try {
 const response=await browserFetch(`http://127.0.0.1:${server.address().port}`)('/api/config');
 const mode=await response.json();
 const outcome=gate.propose('validator-session','upsert_patient',{id:'p-validator',breed:'Synthetic breed'},'chat');
 let rows;while(!(rows=await gate.list('validator-session')).length)await new Promise(setImmediate);
 await gate.whenRecorded(rows[0].id);
 const approved=await gate.approve('validator-session',rows[0].id);
 await outcome;
 console.log(JSON.stringify({mode,status:response.status,anonymousApproval:approved,savedBreed:(await temp.store.findPatient({id:'p-validator'})).breed}));
 assert.equal(mode.mode,'development');assert.equal(approved,true);
} finally {await gate.cancelAll();server.closeAllConnections();await new Promise(r=>server.close(r));await temp.close();}
