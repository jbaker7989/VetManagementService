// Synthetic OIDC issuer + real staff callback/durable adapter. The transaction clock is controlled to avoid waiting.
import assert from 'node:assert/strict';
import express from 'express';
import {once} from 'node:events';
import {createTempStore} from '../../../test/helpers/app.js';
import {startOidcProvider} from '../../../test/helpers/oidc-provider.js';
import {createStaffOidc} from '../../../lib/staffOidc.js';
import {createClinicIdentity} from '../../../lib/clinicIdentity.js';
import {createDurableState} from '../../../lib/durableState.js';
const temp=await createTempStore();
const issuedAt=Date.now();let dbNow=issuedAt;
const tokenExpiry=Math.floor(issuedAt/1000)*1000+60000;
const provider=await startOidcProvider({subject:'validator',claims:{exp:tokenExpiry/1000}});
const hostNow=()=>issuedAt-300000;
const wrap=t=>({...t,now:async()=>dbNow});
const authority={clockSource:'database',read:work=>temp.store.authority.read(t=>work(wrap(t))),write:work=>temp.store.authority.write(t=>work(wrap(t)))};
const state=createDurableState({authority,now:hostNow});
const app=express();const server=app.listen(0,'127.0.0.1');await once(server,'listening');
const url=`http://127.0.0.1:${server.address().port}`;
const env={VET_CLINIC_ID:'validator',VET_OIDC_ISSUER:provider.issuer,VET_OIDC_CLIENT_ID:'vet-test-client',VET_OIDC_REDIRECT_URI:url+'/auth/callback',VET_STAFF_MEMBERS:JSON.stringify([{sub:'validator',id:'validator',role:'staff'}])};
const oidc=createStaffOidc({env,identity:createClinicIdentity(env),allowLoopbackOIDCForTests:true,state,now:hostNow});
app.get('/auth/login',oidc.login);app.get('/auth/callback',oidc.callback);
try {
 const login=await fetch(url+'/auth/login',{redirect:'manual'});
 const cookie=login.headers.getSetCookie().find(c=>c.startsWith('__Host-vet-oidc=')).split(';')[0];
 const authorized=await fetch(login.headers.get('location'),{redirect:'manual'});
 const callback=await fetch(authorized.headers.get('location'),{redirect:'manual',headers:{Cookie:cookie}});
 assert.equal(callback.status,302);
 const staffCookie=callback.headers.getSetCookie().find(c=>c.startsWith('__Host-vet-staff=')).split(';')[0];
 const [row]=await state.list('staff_sessions');
 dbNow=tokenExpiry+1000;
 const session=await oidc.actorFor({headers:{cookie:staffCookie}});
 console.log(JSON.stringify({hostSkewMs:-300000,tokenExpiry,storedExpiry:row.expiresAt,extensionMs:row.expiresAt-tokenExpiry,dbTimeAtSessionRead:dbNow,stillAuthenticatedAfterTokenExpiry:session.type === "staff"}));
 assert.notEqual(session.type,'staff','the signed token expiry caps authentication');
 assert.equal(row.expiresAt,tokenExpiry);
} finally {server.closeAllConnections();await new Promise(r=>server.close(r));await provider.close();await temp.close();}
