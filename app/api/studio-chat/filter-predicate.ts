import type { Domain } from './semantic-query';

export type FilterValue = string | number | boolean;
export type FilterOperator = 'eq'|'ne'|'contains'|'starts_with'|'gt'|'gte'|'lt'|'lte'|'between'|'is_null'|'not_null';
export type FilterNode = {field:string;op:FilterOperator;value?:FilterValue|FilterValue[]} | {and:FilterNode[]} | {or:FilterNode[]} | {not:FilterNode};
type Field = {label:string;type:'text'|'number'|'date'|'boolean'};
const fields=(type:Field['type'], entries:Record<string,string>)=>Object.fromEntries(Object.entries(entries).map(([key,label])=>[key,{label,type}])) as Record<string,Field>;
export const filterFields:Record<Domain,Record<string,Field>>={
 bank:{...fields('date',{transaction_date:'Transaction date',value_date:'Value date'}),...fields('number',{credit:'Credit',debit:'Debit',amount:'Amount',running_balance:'Running balance'}),...fields('text',{description_1:'Description',description_2:'Reference',transaction_type:'Transaction type',payment_channel:'Payment channel',counterparty_name:'Counterparty',reference_text:'Reference text'})},
 acuity:{...fields('date',{appointment_datetime:'Session date',created_datetime:'Booking creation date'}),...fields('number',{price:'Price'}),...fields('text',{calendar_name:'Room',appointment_type_name:'Appointment type',paid_status:'Paid status',client_first_name:'First name',client_last_name:'Last name',client_email:'Email',certificate_code:'Certificate code'}),...fields('boolean',{package_inferred:'Inferred package'})}
};
const operators:Record<Field['type'],FilterOperator[]>={text:['eq','ne','contains','starts_with','is_null','not_null'],number:['eq','ne','gt','gte','lt','lte','between','is_null','not_null'],date:['eq','ne','gt','gte','lt','lte','between','is_null','not_null'],boolean:['eq','ne','is_null','not_null']};
export const filterInstructions=JSON.stringify(Object.fromEntries(Object.entries(filterFields).map(([domain,defs])=>[domain,Object.fromEntries(Object.entries(defs).map(([field,def])=>[field,def.type]))])));
function validValue(value:unknown,type:Field['type']):boolean {
 if(type==='number')return typeof value==='number'&&Number.isFinite(value);
 if(type==='boolean')return typeof value==='boolean';
 if(typeof value!=='string'||!value.length||value.length>250)return false;
 if(type==='text')return true;
 if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
 const parsed=new Date(value);return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===value;
}
export function validatePredicate(domain:Domain,input:unknown):input is FilterNode {
 let count=0;
 function visit(value:unknown,depth:number):boolean {
  if(++count>40||depth>6||!value||typeof value!=='object'||Array.isArray(value))return false;
  const v=value as Record<string,unknown>;const keys=Object.keys(v);
  if(keys.length===1&&('and'in v||'or'in v)){const children=v.and??v.or;return Array.isArray(children)&&children.length>0&&children.every(child=>visit(child,depth+1));}
  if(keys.length===1&&'not'in v)return visit(v.not,depth+1);
  if(keys.some(key=>!['field','op','value'].includes(key))||typeof v.field!=='string'||typeof v.op!=='string'||!Object.hasOwn(filterFields[domain]??{},v.field))return false;
  const def=filterFields[domain][v.field],op=v.op as FilterOperator;
  if(!operators[def.type].includes(op))return false;
  if(op==='is_null'||op==='not_null')return !('value'in v)||v.value===null;
  if(op==='between')return Array.isArray(v.value)&&v.value.length===2&&v.value.every(x=>validValue(x,def.type))&&(def.type==='number'?Number(v.value[0])<=Number(v.value[1]):String(v.value[0])<=String(v.value[1]));
  return validValue(v.value,def.type);
 }
 return visit(input,0);
}
export function compilePredicate(domain:Domain,input:FilterNode,params:(string|number)[]):{sql:string;description:string} {
 if(!validatePredicate(domain,input))throw new Error('Unsupported report filter');
 function visit(node:FilterNode):{sql:string;description:string}{
  if('and'in node||'or'in node){const children='and'in node?node.and:node.or;const join='and'in node?' AND ':' OR ';const compiled=children.map(visit);return {sql:'('+compiled.map(x=>x.sql).join(join)+')',description:'('+compiled.map(x=>x.description).join(join)+')'};}
  if('not'in node){const inner=visit(node.not);return {sql:'(NOT '+inner.sql+')',description:'NOT ('+inner.description+')'};}
  const {field,op,value}=node,def=filterFields[domain][field];
  const column=def.type==='date'&&domain==='acuity'?"("+field+" AT TIME ZONE 'Asia/Singapore')::date":field;
  if(op==='is_null'||op==='not_null')return {sql:column+(op==='is_null'?' IS NULL':' IS NOT NULL'),description:def.label+(op==='is_null'?' is missing':' is present')};
  const bind=(v:FilterValue)=>{params.push(typeof v==='boolean'?String(v):v);return '$'+params.length+(def.type==='date'?'::date':def.type==='boolean'?'::boolean':def.type==='number'?'::numeric':'::text');};
  if(op==='between'){const [a,b]=value as FilterValue[];return {sql:column+' BETWEEN '+bind(a)+' AND '+bind(b),description:def.label+' between '+a+' and '+b+' (inclusive)'};}
  if(op==='contains'||op==='starts_with'){const pattern=String(value).replace(/[!%_]/g,c=>'!'+c);return {sql:column+' ILIKE '+bind((op==='contains'?'%':'')+pattern+'%')+" ESCAPE '!'",description:def.label+' '+op.replace('_',' ')+' '+JSON.stringify(value)};}
  const symbol={eq:'=',ne:'<>',gt:'>',gte:'>=',lt:'<',lte:'<='}[op];
  const placeholder=bind(value as FilterValue);
  const sql=def.type==='text'?'LOWER('+column+') '+symbol+' LOWER('+placeholder+')':column+' '+symbol+' '+placeholder;
  return {sql,description:def.label+' '+symbol+' '+JSON.stringify(value)};
 }
 return visit(input);
}
