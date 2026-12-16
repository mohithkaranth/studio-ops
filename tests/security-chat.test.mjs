import assert from 'node:assert/strict';
import test from 'node:test';
import {loadTs} from './ts-loader.mjs';

let denied=null, calls=0, failAgent=false;
const {POST}=loadTs('app/api/studio-chat/route.ts',{
  '@/lib/studio-auth-request':{authorizeApiRequest:async()=>denied},
  './agent':{normalizeChatHistory:value=>Array.isArray(value)?value:[],
    answerStudioQuestion:async()=>{calls++;if(failAgent)throw Error('synthetic confidential detail');return {answer:'Synthetic response',sources:[]};}},
});
const url='https://studio.test/api/studio-chat';
function request(body,extra={}) {
  return new Request(url,{method:'POST',headers:{origin:'https://studio.test','content-type':'application/json',...extra},body});
}
test('chat denies an unauthenticated request without calling its agent',async()=>{
  denied=Response.json({error:'Sign in'},{status:401});
  const n=calls;try{assert.equal((await POST(request('{}'))).status,401);assert.equal(calls,n);}finally{denied=null;}
});
test('chat rejects a cross-origin request',async()=>{
  const n=calls;assert.equal((await POST(request('{}',{origin:'https://untrusted.test'}))).status,403);assert.equal(calls,n);
});
test('chat enforces media type, declared and actual size',async()=>{
  const n=calls;
  assert.equal((await POST(request('{}',{'content-type':'text/plain'}))).status,415);
  assert.equal((await POST(request('{}',{'content-length':'300000'}))).status,413);
  assert.equal((await POST(request(JSON.stringify({question:'x'.repeat(270000)})))).status,413);
  assert.equal(calls,n);
});
test('chat rejects malformed, null and oversized questions',async()=>{
  const n=calls;
  for(const body of ['{','null','[]',JSON.stringify({question:'x'.repeat(4001)})])assert.equal((await POST(request(body))).status,400);
  assert.equal(calls,n);
});
test('chat returns generic error and disables caching',async()=>{
  failAgent=true;
  try{const r=await POST(request(JSON.stringify({question:'test'})));assert.equal(r.status,502);assert.equal(r.headers.get('cache-control'),'no-store');assert.doesNotMatch(JSON.stringify(await r.json()),/synthetic confidential detail/);}finally{failAgent=false;}
});
test('chat accepts a normal request without caching',async()=>{
  const r=await POST(request(JSON.stringify({question:'test'})));assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');assert.equal((await r.json()).answer,'Synthetic response');
});
