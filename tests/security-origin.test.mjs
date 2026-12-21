import assert from 'node:assert/strict';
import test from 'node:test';
import {loadTs} from './ts-loader.mjs';
const {sameStudioOrigin,studioRequestOrigin}=loadTs('lib/studio-origin.ts');
const {validLoginCsrf,newLoginCsrf,logoutCsrfToken,validLogoutCsrf}=loadTs('lib/studio-csrf.ts');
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

test('generated login tokens retain 256 random bits in an alphabet without numeric identifiers',()=>{
  const tokens=Array.from({length:100},()=>newLoginCsrf());
  assert.equal(new Set(tokens).size,100);
  assert.ok(tokens.every(token=>/^[a-p]{64}$/.test(token)));
});

test('logout token is domain separated, session bound and validated strictly',()=>{
  const a='a'.repeat(64), b='b'.repeat(64), token=logoutCsrfToken(a);
  assert.ok(/^[a-p]{64}$/.test(token));
  assert.notEqual(token,a);
  assert.equal(logoutCsrfToken(a),token);
  assert.notEqual(logoutCsrfToken(b),token);
  assert.equal(validLogoutCsrf(a,token),true);
  for(const [session,form] of [[b,token],[null,token],['not a session',token],[a,null],[a,''],[a,'a'],[a,a],[a,{}]])assert.equal(validLogoutCsrf(session,form),false);
});
