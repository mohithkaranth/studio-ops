import assert from 'node:assert/strict';
import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {loadTs} from './ts-loader.mjs';
import {fixtureSql} from './sql-fixture.mjs';
import {elapsedMonths, nightlyPeriod, refreshDue, summarizeSavedScope} from '../lib/reconciliation-scope.ts';
import {isReconciliationCronAuthorized} from '../lib/reconciliation-cron-auth.ts';

const now = new Date('2026-12-28T06:00:00Z');
const row = (month, status='Settled full') => ({ appointmentId: String(month), appointmentDate: `2026-${String(month).padStart(2,'0')}-01T04:00:00Z`,status, bankMatch:{bankStatus:'No match',candidates:[]},costCents:1000 });
test('October freshness and unchecked count are not inherited from other months', () => {
  const saved = [
    {month:9, rows:[row(9,'Unable to check')], fingerprint:'old', checkedAt:'2026-10-12T09:31:00Z'},
    {month:10, rows:[row(10)], fingerprint:'fresh', checkedAt:'2026-12-28T05:55:00Z'},
  ];
  const fingerprints = new Map([[9,'changed'],[10,'fresh']]);
  const month = summarizeSavedScope([10],saved,fingerprints,now);
  assert.equal(month.stale,false); assert.equal(month.checkedAt,saved[1].checkedAt);
  assert.equal(month.unchecked,0); assert.equal(month.allRows.length,1);
  const year = summarizeSavedScope([9,10,11],saved,fingerprints,now);
  assert.equal(year.stale,true); assert.deepEqual(year.missingMonths,[9,11]); assert.equal(year.unchecked,1);
  assert.deepEqual(year.absentMonths,[11]); assert.deepEqual(year.changedMonths,[9]);
});
test('Singapore month boundaries, missing month and nightly age policy', () => {
  const midnight = new Date('2026-12-31T16:00:00Z');
  assert.deepEqual(nightlyPeriod(0,midnight),{year:2027,month:1});
  assert.deepEqual(nightlyPeriod(1,midnight),{year:2026,month:12});
  assert.deepEqual(elapsedMonths([{year:2027,month:1},{year:2027,month:2}],2027,null,midnight),[1]);
  const absent = summarizeSavedScope([10],[],new Map(),now);
  assert.equal(absent.stale,true); assert.equal(absent.checkedAt,null); assert.equal(absent.complete,false);
  assert.equal(refreshDue({stale:false,checkedAt:'2026-12-27T06:00:00Z',unchecked:0},0,now),true);
  assert.equal(refreshDue({stale:false,checkedAt:'2026-12-27T06:00:00Z',unchecked:0},2,now),false);
  assert.equal(refreshDue({stale:false,checkedAt:'2026-12-28T05:00:00Z',unchecked:1},2,now),true);
});
test('cron is fail-closed without exact secret', () => {
  const secret='test-only-secret-123456';
  assert.equal(isReconciliationCronAuthorized(new Headers(),secret),false);
  assert.equal(isReconciliationCronAuthorized(new Headers({authorization:'Bearer wrong'}),secret),false);
  assert.equal(isReconciliationCronAuthorized(new Headers({authorization:'Bearer '+secret}),''),false);
  assert.equal(isReconciliationCronAuthorized(new Headers({authorization:'Bearer '+secret}),secret),true);
});
test('manual run saves snapshot used by chat; own allocation does not immediately stale it; external changes do',async()=>{
  const db=new PGlite();
  const sql=fixtureSql(db);
  try {
    await db.exec(`create table bank_statement_uploads(id bigint, file_hash text);
      create table acuity_appointments(acuity_appointment_id text, price numeric, appointment_datetime timestamptz, created_datetime timestamptz, certificate_code text, canceled boolean, raw_json jsonb);
      create table bank_payment_allocations(transaction_key text, appointment_id text, allocated_cents bigint, confirmation_method text, released_at timestamptz);
      insert into bank_statement_uploads values (1,'hash');
      insert into acuity_appointments values ('10',10,'2026-10-01','2026-09-01',null,false,'{}'),('9',10,'2026-09-01','2026-08-01',null,false,'{}');`);
    let mutate='own';
    const cache=loadTs('lib/reconciliation-cache.ts',{
      'server-only':{},'@/lib/db':{sql},
      '@/lib/bank-allocations':{ensureBankAllocationTables:async()=>{}},
      '@/lib/reconciliation-period-data':{getReconciliationPeriods:async()=>[{year:2026,month:9},{year:2026,month:10}]},
      '@/lib/unsettled-totals-data':{getUnsettledTotals:async()=>({})},
      '@/lib/stripe/reconciliation':{reconcileStripeBookings:async(_year,month,onAllocation)=>{
        if(mutate==='own'){
          await db.exec("insert into bank_payment_allocations values ('key','10',1000,'booking_reference',null)");
          onAllocation({transactionKey:'key',appointmentId:'10',cents:1000});
        } else if(mutate==='external') await db.exec(`update acuity_appointments set raw_json='{"updated":true}' where acuity_appointment_id='10'`);
        return [row(month)];
      }}
    });
    // Fix the test clock independently of the runner's date.
    const RealDate=Date;
    globalThis.Date=class extends RealDate{constructor(...args){super(...(args.length?args:[now.getTime()]));} static now(){return now.getTime();}};
    try {
      await cache.loadReconciliationMonth(2026,10,true);
      const monthly=await cache.getSavedReconciliationScope(2026,10,false);
      assert.equal(monthly.stale,false); assert.equal(monthly.allRows.length,1); assert.ok(monthly.checkedAt);
      const yearly=await cache.getSavedReconciliationScope(2026,null,false);
      assert.equal(yearly.stale,true); assert.deepEqual(yearly.missingMonths,[9]);
      mutate='external';
      await cache.loadReconciliationMonth(2026,10,true);
      assert.equal((await cache.getSavedReconciliationScope(2026,10,false)).stale,true);
      mutate='none';
      await cache.loadReconciliationMonth(2026,10,true);
      assert.equal((await cache.getSavedReconciliationScope(2026,10,false)).stale,false);
    } finally { globalThis.Date=RealDate; }
  } finally { await db.close(); }
});

test('Studio Chat uses October only even when other months are overdue', async () => {
  const october=row(10);
  const selected=[];
  const {runStudioTool}=loadTs('app/api/studio-chat/studio-tools.ts',{
    'server-only':{},'@/lib/db':{sql:Object.assign(()=>({then(){throw Error('Unexpected DB read');}}),{array:value=>value})},
    '@/lib/reconciliation-cache':{getSavedReconciliationScope:async(year,month)=>{
      selected.push([year,month]);
      return {allRows:[october],rows:[],checkedAt:'2026-12-28T05:55:00Z',stale:false,missingMonths:[],absentMonths:[],changedMonths:[],unchecked:0,totals:null};
    }}
  });
  const result=await runStudioTool('get_reconciliation_results',{year:2026,month:10,client:null});
  assert.deepEqual(selected,[[2026,10]]);
  assert.equal(result.data.stale,false);assert.equal(result.data.checkedAt,'2026-12-28T05:55:00Z');
  assert.equal(result.data.unchecked,0);assert.equal(result.data.bookingCount,1);
});
