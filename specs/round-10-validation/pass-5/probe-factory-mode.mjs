import assert from 'node:assert/strict';
import {createApp} from '../../../server.js';
import {createApprovalGate} from '../../../lib/approvalGate.js';
import {createTempStore} from '../../../test/helpers/app.js';
assert.equal(process.env.NODE_TEST_CONTEXT,undefined,'probe must run outside the test runner');
const temp=await createTempStore({patients:[{id:'p-validator',name:'Synthetic',species:'cat'}]});
const gate=createApprovalGate({store:temp.store,timeoutMs:60000});
gate.configurePrescribers({env:{},roster:{list:async()=>[]}});
const observed={testRunner:false};
try {
 try {createApp({env:{},dataStore:temp.store,approvals:gate});observed.app='built';}
 catch(error){observed.app='refused';observed.appCode=error.code;observed.appMessage=error.message;}
 const outcome=gate.propose('validator-session','upsert_patient',{id:'p-validator',breed:'Synthetic breed'},'chat');
 let rows;while(!(rows=await gate.list('validator-session')).length)await new Promise(setImmediate);
 await gate.whenRecorded(rows[0].id);
 try {observed.anonymousApproval=await gate.approve('validator-session',rows[0].id);}
 catch(error){observed.approvalCode=error.code;}
 observed.savedBreed=(await temp.store.findPatient({id:'p-validator'})).breed??null;
 assert.equal(observed.app,'refused');assert.equal(observed.appCode,'PRODUCTION_NOT_CONFIGURED');
 assert.equal(observed.approvalCode,'STAFF_REQUIRED');assert.equal(observed.savedBreed,null);
 await gate.cancelAll();await outcome;
 console.log(JSON.stringify(observed));
} finally {await gate.cancelAll();await temp.close();}
