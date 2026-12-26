import assert from 'node:assert/strict';
import {loadSuite,runCase} from '../../../lib/eval/runner.js';
const before=process.env.VET_MODE;
process.env.VET_MODE='production';
try {
 const [golden]=await loadSuite();
 const result=await runCase(golden,{replay:true});
 assert.equal(process.env.VET_MODE,'production','worker mode must not change parent mode');
 console.log(JSON.stringify({case:golden.id,parentModeAfterReplay:process.env.VET_MODE,caseExecuted:Boolean(result.diagnostics)}));
} finally {if(before===undefined)delete process.env.VET_MODE;else process.env.VET_MODE=before;}
