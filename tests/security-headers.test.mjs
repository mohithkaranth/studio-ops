import assert from 'node:assert/strict';
import test from 'node:test';
import {loadTs} from './ts-loader.mjs';
let forwarded;
const {proxy}=loadTs('proxy.ts',{
  'next/server':{NextResponse:{
    next:({request})=>{forwarded=request.headers;return new Response(null)},
    json:(body,options)=>Response.json(body,options),
    redirect:(url)=>Response.redirect(url,307)
  }},
  '@/lib/studio-auth':{getStudioSession:async()=>null,sessionToken:()=>null}
});
const req=(path,headers={})=>Object.assign(new Request('https://studio.test'+path,{headers}),{nextUrl:new URL('https://studio.test'+path)});
test('CSP is forwarded for rendering and sent with a fresh unpredictable response nonce',async()=>{
  const first=await proxy(req('/login',{'x-nonce':'untrusted','content-security-policy':"script-src *"}));
  const csp=first.headers.get('content-security-policy');
  const nonce=csp.match(/'nonce-([^']+)'/)[1];
  assert.notEqual(nonce,'untrusted');
  assert.equal(forwarded.get('x-nonce'),nonce);
  assert.equal(forwarded.get('content-security-policy'),csp);
  assert.match(csp,/object-src 'none'/);
  assert.match(csp,/frame-ancestors 'none'/);
  assert.match(csp,/form-action 'self'/);
  assert.equal(first.headers.get('x-content-type-options'),'nosniff');
  const second=await proxy(req('/login'));
  assert.notEqual(second.headers.get('content-security-policy'),csp);
});
test('security headers do not weaken the authentication gate',async()=>{
  const result=await proxy(req('/api/acuity/test'));
  assert.equal(result.status,401);
  assert.equal(result.headers.get('cache-control'),'no-store');
});
