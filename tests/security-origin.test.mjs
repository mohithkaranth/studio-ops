import assert from 'node:assert/strict';
import test from 'node:test';
import {loadTs} from './ts-loader.mjs';
const {sameStudioOrigin,studioRequestOrigin}=loadTs('lib/studio-origin.ts');
const {validLoginCsrf}=loadTs('lib/studio-csrf.ts');
const req=(host,origin,extra={})=>new Request('http://localhost:3000/api/auth/login',{method:'POST',headers:{host,origin,...extra}});
test('browser host remains the expected origin when Next rewrites an internal route URL',()=>{
  const request=req('studio.example:3000','http://studio.example:3000',{'x-forwarded-host':'other.example'});
  assert.equal(studioRequestOrigin(request),'http://studio.example:3000');
  assert.equal(sameStudioOrigin(request),true);
});
test('cross-site, forged forwarding, malformed hosts and absent origins are denied',()=>{
  for(const request of [
    req('studio.example:3000','http://other.example',{'x-forwarded-host':'other.example'}),
    req('studio.example:3000','http://studio.example:3000',{'sec-fetch-site':'cross-site'}),
    req('studio.example:3000@other.example','http://other.example'),
    req('studio.example:3000','https://studio.example:3000'),
    new Request('http://studio.example:3000/',{method:'POST',headers:{host:'studio.example:3000'}})
  ])assert.equal(sameStudioOrigin(request),false);
});
test('login double-submit tokens require matching well-formed values',()=>{
  const token='a'.repeat(64),cookie='__Host-studio_ops_login_csrf='+token;
  assert.equal(validLoginCsrf(cookie,token),true);
  for(const [c,t] of [[null,token],[cookie,null],[cookie,'b'.repeat(64)],[cookie,'a'],['__Host-studio_ops_login_csrf=bad',token]])assert.equal(validLoginCsrf(c,t),false);
});
