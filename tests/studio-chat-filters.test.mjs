import test from 'node:test';
import assert from 'node:assert/strict';
import {compilePredicate,validatePredicate} from '../app/api/studio-chat/filter-predicate.ts';

test('nested conditions retain precedence and parameter order',()=>{
 const params=['2026-11-01'];
 const node={and:[{field:'price',op:'gte',value:100},{or:[{field:'calendar_name',op:'eq',value:'Room A'},{not:{field:'paid_status',op:'eq',value:'yes'}}]}]};
 const result=compilePredicate('acuity',node,params);
 assert.equal(result.sql,'(price >= $2::numeric AND (LOWER(calendar_name) = LOWER($3::text) OR (NOT LOWER(paid_status) = LOWER($4::text))))');
 assert.deepEqual(params,['2026-11-01',100,'Room A','yes']);
 assert.match(result.description,/Room A/);
});
test('dates use Singapore calendar and inclusive bounds',()=>{
 const params=[];
 const result=compilePredicate('acuity',{field:'created_datetime',op:'between',value:['2026-11-01','2026-11-30']},params);
 assert.equal(result.sql,"(created_datetime AT TIME ZONE 'Asia/Singapore')::date BETWEEN $1::date AND $2::date");
 assert.deepEqual(params,['2026-11-01','2026-11-30']);
});
test('untrusted values are bound, wildcard metacharacters escaped',()=>{
 const params=[];
 const result=compilePredicate('bank',{field:'counterparty_name',op:'contains',value:"x%' OR 1=1 --"},params);
 assert.equal(result.sql,"counterparty_name ILIKE $1::text ESCAPE '!'");
 assert.deepEqual(params,["%x!%' OR 1=1 --%"]);
});
test('reject cross-domain fields, SQL identifiers, invalid dates, types and unsupported operators',()=>{
 for(const node of [{field:'price',op:'gt',value:1},{field:'credit;DROP TABLE x',op:'eq',value:1},{field:'transaction_date',op:'eq',value:'2026-02-30'},{field:'credit',op:'gt',value:'100'},{field:'credit',op:'contains',value:1},{or:[]},{field:'constructor',op:'eq',value:'x'}])assert.equal(validatePredicate('bank',node),false);
 assert.equal(validatePredicate('acuity',{field:'package_inferred',op:'eq',value:true}),true);
});
test('legacy date-only queries need no new predicate',()=>{
 assert.equal(validatePredicate('bank',undefined),false);
 const params=[];
 assert.equal(compilePredicate('bank',{field:'credit',op:'between',value:[10,20]},params).sql,'credit BETWEEN $1::numeric AND $2::numeric');
 assert.deepEqual(params,[10,20]);
});
