import assert from 'node:assert/strict';
import {createDurableState} from '../../../lib/durableState.js';
import {createRateLimiter} from '../../../lib/rateLimiter.js';
const dbNow=1000000;
const tx={now:async()=>dbNow,hitRateWindow:async({now,windowMs})=>({count:2,resetAt:now+windowMs})};
const authority={clockSource:'database',read:async f=>f(tx),write:async f=>f(tx)};
for(const skew of [-300000,300000]) {
 const state=createDurableState({authority,now:()=>dbNow+skew});
 const limiter=createRateLimiter({state,limit:1,windowMs:60000});
 const result={};const res={set(k,v){result[k]=v;return this;},status(s){result.status=s;return this;},json(body){result.body=body;return this;}};
 await limiter({ip:'127.0.0.1'},res,()=>assert.fail('should be limited'));
 console.log(JSON.stringify({hostSkewMs:skew,expectedRetryAfter:60,...result}));
 assert.equal(result['Retry-After'],'60','Retry-After uses transaction time');
}
