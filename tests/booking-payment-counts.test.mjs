import assert from 'node:assert/strict';
import {test} from 'node:test';
import {loadTs} from './ts-loader.mjs';

const booking=(id,bankStatus='No match',stripeCents=0,extra={})=>({
  appointmentId:String(id), bankMatch:{bankStatus}, stripeCents, ...extra
});
const scopes={
  7:{allRows:Array.from({length:154},(_,i)=>booking(i,i<112?'Review':'No match',i>=112?1000:0)),checkedAt:'2026-08-01',stale:true,unchecked:0},
  8:{allRows:[booking('a','Confirmed',500),booking('a','Review',500),booking('b','No match',0),booking('c','No match',null,{stripePayments:[{cents:10}]}),booking('d','No match',0,{stripePayments:[{cents:0}]})],checkedAt:'2026-09-01',stale:false,unchecked:1},
  9:{allRows:[],checkedAt:null,stale:true,unchecked:0},
  10:{allRows:[booking('x','No match',1000),booking('y','No match',0)],checkedAt:'2026-11-01',stale:false,unchecked:0}
};
const calls=[];
const unexpected=()=>{throw Error('unexpected data access')};
const {runStudioTool,StudioToolInputError}=loadTs('app/api/studio-chat/studio-tools.ts',{
  'server-only':{},'@/lib/db':{sql:Object.assign(()=>({then:unexpected}),{array:unexpected})},
  '@/lib/reconciliation-cache':{getSavedReconciliationScope:async(year,month,includeTotals)=>{
    calls.push([year,month,includeTotals]);
    return scopes[month];
  }}
});
test('counts all saved bookings past 100, by month, dedupes bookings and handles mixed payment methods',async()=>{
  calls.length=0;
  const {data}=await runStudioTool('get_booking_payment_counts',{fromMonth:'2026-07',toMonth:'2026-10',paymentMethod:'both'});
  assert.deepEqual(calls,[[2026,7,false],[2026,8,false],[2026,9,false],[2026,10,false]]);
  assert.deepEqual(data.report.table.rows,[
    {month:'2026-07',paynow:112,stripe:42},
    {month:'2026-08',paynow:1,stripe:2},
    {month:'2026-09',paynow:null,stripe:null},
    {month:'2026-10',paynow:0,stripe:1}
  ]);
  assert.match(data.report.answer,/not yet refreshed: 2026-07\./);
  assert.match(data.report.answer,/No saved results: 2026-09\./);
  assert.match(data.report.answer,/incomplete: 2026-08\./);
  assert.doesNotMatch(data.report.answer,/2026-10/);
  assert.equal(data.report.table.columns.length,3);
});
test('single-method report and scope validation',async()=>{
  const {data}=await runStudioTool('get_booking_payment_counts',{fromMonth:'2026-10',toMonth:'2026-10',paymentMethod:'stripe'});
  assert.deepEqual(data.report.table.rows,[{month:'2026-10',stripe:1}]);
  assert.deepEqual(data.report.table.columns.map(c=>c.key),['month','stripe']);
  const n=calls.length;
  for(const args of [
    {fromMonth:'2026-13',toMonth:'2026-10',paymentMethod:'both'},
    {fromMonth:'2026-10',toMonth:'2026-09',paymentMethod:'both'},
    {fromMonth:'2026-10',toMonth:'2026-10',paymentMethod:'arbitrary'},
  ]) await assert.rejects(runStudioTool('get_booking_payment_counts',args),StudioToolInputError);
  assert.equal(calls.length,n);
});
