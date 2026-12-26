import assert from 'node:assert/strict';
import express from 'express';
import {once} from 'node:events';
import {createTempStore} from '../../../test/helpers/app.js';
import {startOidcProvider} from './oidc-rotation-fixture.mjs';
import {createDurableState} from '../../../lib/durableState.js';
import {createStaffOidc} from '../../../lib/staffOidc.js';
import {createClinicIdentity} from '../../../lib/clinicIdentity.js';
const temp=await createTempStore();const realNow=Date.now;const epoch=Math.floor(realNow()/1000)*1000;let advance=0;
const claims={iat:epoch/1000,exp:epoch/1000+60};
const provider=await startOidcProvider({subject:'validator',claims});
Date.now=()=>epoch+advance+300000;
const wrap=t=>({...t,now:async()=>epoch+advance});
const authority={clockSource:'database',read:work=>temp.store.authority.read(t=>work(wrap(t))),write:work=>temp.store.authority.write(t=>work(wrap(t)))};
const state=createDurableState({authority});
const app=express();const server=app.listen(0,'127.0.0.1');await once(server,'listening');
const url=`http://127.0.0.1:${server.address().port}`;
const env={VET_CLINIC_ID:'validator',VET_OIDC_ISSUER:provider.issuer,VET_OIDC_CLIENT_ID:'vet-test-client',VET_OIDC_REDIRECT_URI:url+'/auth/callback',VET_STAFF_MEMBERS:JSON.stringify([{sub:'validator',id:'validator',role:'staff'}])};
const oidc=createStaffOidc({env,identity:createClinicIdentity(env),allowLoopbackOIDCForTests:true,state});app.get('/auth/login',oidc.login);app.get('/auth/callback',oidc.callback);
async function signIn(){
 const login=await fetch(url+'/auth/login',{redirect:'manual'});
 const cookie=login.headers.getSetCookie().find(c=>c.startsWith('__Host-vet-oidc=')).split(';')[0];
 const authorized=await fetch(login.headers.get('location'),{redirect:'manual'});
 return fetch(authorized.headers.get('location'),{redirect:'manual',headers:{Cookie:cookie}});
}
try {
 const first=await signIn();assert.equal(first.status,302);const before=provider.counts();
 provider.rotate();advance=65000;claims.iat=(epoch+advance)/1000;claims.exp=claims.iat+60;
 const second=await signIn();const after=provider.counts();
 console.log(JSON.stringify({hostSkewMs:300000,first:first.status,afterKeyRotation:second.status,before,after,advancedMs:advance}));
 assert.equal(second.status,302,'a cached skew configuration must refresh the rotated JWKS');
 assert.ok(after.jwksReads>before.jwksReads);assert.equal(after.discoveryReads,1);
} finally {Date.now=realNow;server.closeAllConnections();await new Promise(r=>server.close(r));await provider.close();await temp.close();}
