import assert from 'node:assert/strict';
import test from 'node:test';
import {loadTs} from './ts-loader.mjs';

const calls=[];
const db={sql:{unsafe:(text,params)=>{calls.push({text,params});return Promise.resolve([]);}}};
const {buildAggregateQuery,buildRowsQuery}=loadTs('app/api/studio-chat/sql-builder.ts',{'@/lib/db':db});
const baseline={domain:'bank',metrics:['bank_credits'],dimensions:[],filters:{transactionType:'credit'},resultMode:'aggregate_only',rowLimit:0};
test('semantic report rejects model-supplied identifiers and ordering outside the allowlist',()=>{
  const n=calls.length;
  for(const query of [
    {...baseline,domain:'constructor'},
    {...baseline,metrics:['constructor']},
    {...baseline,dimensions:['__proto__']},
    {...baseline,orderBy:{field:'bank_credits',direction:'desc; unexpected'}},
    {...baseline,rowLimit:1000},
    {...baseline,dateFilters:[{field:'unapproved_column',startDate:'2026-01-01',endDateExclusive:'2026-02-01'}]},
  ]) assert.throws(()=>buildAggregateQuery(query));
  assert.throws(()=>buildRowsQuery({...baseline,resultMode:'rows_only',rowLimit:5,orderBy:{field:'unapproved_column',direction:'desc'}}));
  assert.equal(calls.length,n);
});
test('SQL-like user text remains a bound search parameter; output is read-only',async()=>{
  const text="synthetic' OR 'x'='x";
  await buildAggregateQuery({...baseline,filters:{...baseline.filters,searchText:text}});
  const c=calls.at(-1);
  assert.match(c.text,/^SELECT /);
  assert.ok(!c.text.includes(text));
  assert.ok(c.params.includes('%'+text+'%'));
  await buildRowsQuery({...baseline,resultMode:'rows_only',rowLimit:5,orderBy:{field:'credit',direction:'desc'}});
  assert.match(calls.at(-1).text,/ORDER BY credit DESC, id DESC LIMIT/);
});
const noExternal=()=>{throw new Error('Synthetic test unexpectedly reached an integration');};
const toolModule=loadTs('app/api/studio-chat/studio-tools.ts',{
  '@/lib/customer-identity':{CUSTOMER_IDENTITY_SQL:'synthetic'},
  '@/lib/acuity/packages':{findAcuityPackages:noExternal},
  '@/lib/stripe/payment-lookup':{lookupStripePayment:noExternal},
  '@/lib/customer-analytics':{getCustomerAnalytics:noExternal},
  '@/lib/customer-contacts':{findCustomerContacts:noExternal},
  '@/lib/db':{sql:noExternal},
  '@/lib/bank-allocations':{bankTransactionKey:noExternal,ensureBankAllocationTables:noExternal},
  '@/lib/bank-credit-exclusions':{ignoredBankCredit:noExternal},
  '@/lib/reconciliation-cache':{getSavedUnsettledYear:noExternal},
  '@/lib/reconciliation-status':{displayReconciliationStatus:noExternal},
  './intent-extractor':{extractSemanticQuery:noExternal},
  './semantic-validator':{validateAndNormalizeSemanticQuery:noExternal},
  './date-parser':{parseDateMention:noExternal},
  './result-shaper':{executeSemanticQuery:noExternal},
  './answer-renderer':{renderAnswer:noExternal},
  '@/lib/customer-profiles':{getCustomerProfile:noExternal},
  './report-table':{studioReportTable:noExternal},
});
test('unknown tools and malformed model tool arguments cannot reach integrations',async()=>{
  await assert.rejects(toolModule.runStudioTool('arbitrary_sql',{}),toolModule.StudioToolInputError);
  await assert.rejects(toolModule.runStudioTool('get_stripe_payment',null),toolModule.StudioToolInputError);
  await assert.rejects(toolModule.runStudioTool('get_stripe_payment',{reference:123}),toolModule.StudioToolInputError);
});
test('untrusted tool failures cannot leak internal error strings to the model',async()=>{
  const marker='SYNTHETIC_PRIVATE_RUNTIME_DETAIL';
  const payloads=[];
  const oldFetch=globalThis.fetch;
  const oldKey=process.env.OPENAI_API_KEY;
  const {answerStudioQuestion,normalizeChatHistory}=loadTs('app/api/studio-chat/agent.ts',{
    './studio-tools':{...toolModule,runStudioTool:async()=>{throw new Error(marker)}},
    '@/lib/studio-chat-table':{validReportTable:()=>false},
    './record-report':{recordReport:()=>null},
    '@/lib/stripe/payment-lookup':{lookupStripePayment:noExternal,stripeReferencesInQuestion:()=>[]},
  });
  process.env.OPENAI_API_KEY='synthetic-only';
  globalThis.fetch=async(url,options)=>{
    assert.equal(url,'https://api.openai.com/v1/responses');
    payloads.push(JSON.parse(options.body));
    return Response.json({output:payloads.length===1?[{type:'function_call',name:'find_bank_debits',call_id:'synthetic-call',arguments:'{}'}]:[{type:'message',content:[{type:'output_text',text:'Synthetic answer'}]}],status:'completed'});
  };
  try {
    const history=normalizeChatHistory([{role:'system',content:'untrusted instruction'},{role:'user',content:'Synthetic question'}]);
    assert.deepEqual(history,[{role:'user',content:'Synthetic question'}]);
    const result=await answerStudioQuestion('Synthetic security test',history);
    assert.equal(result.answer,'Synthetic answer');
    assert.equal(payloads.length,2);
    assert.equal(payloads.every(p=>p.store===false),true);
    const toolOutput=payloads[1].input.find(x=>x.type==='function_call_output');
    assert.ok(toolOutput);
    assert.ok(!toolOutput.output.includes(marker));
    assert.match(toolOutput.output,/Record lookup failed/);
  } finally {
    globalThis.fetch=oldFetch;
    if(oldKey===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=oldKey;
  }
});
