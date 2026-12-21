import assert from 'node:assert/strict';
import test from 'node:test';
import {loadTs} from './ts-loader.mjs';

const {parseBankStatementXls}=loadTs('lib/bank-statements.ts');
const {matchPayNow}=loadTs('lib/bank-reconciliation.ts');

const header='Date,Value Date,Transaction Description 1,Transaction Description 2,Debit,Credit,Running Balance';
const statement=(currency)=>Buffer.from([
  'Account Details,Synthetic Studio 1234567890 '+currency,
  'Statement as at,01-Dec-2026,to,31-Dec-2026',
  'Opening Balance,100','Ledger Balance,150','Available Balance,150',
  header,'02-Dec-2026,02-Dec-2026,Synthetic transfer,,0,50,150'
].join('\n'));

test('bank metadata keeps the account name and treats currency as literal text',()=>{
  for(const currency of ['SGD','S(GD','S.GD']){
    const result=parseBankStatementXls('synthetic.xls',statement(currency));
    assert.equal(result.accountName,'Synthetic Studio');
    assert.equal(result.accountNumber,'1234567890');
    assert.equal(result.currency,currency);
    assert.equal(result.transactions.length,1);
  }
});

test('PayNow matching uses whole booking references rather than partial digits',()=>{
  const booking={appointmentId:'12345',client:'Synthetic Studio',appointmentDate:'2026-12-03T10:00:00+08:00',createdDate:null,costCents:5000,status:'No settlement'};
  const transfer=(id,description)=>({id,transaction_date:'2026-12-03',description_1:description,description_2:null,credit:'50'});
  const result=matchPayNow([booking],[
    transfer('exact','PAYNOW ref:12345'),transfer('partial','PAYNOW ref:9123456')
  ]).get(booking.appointmentId);
  assert.equal(result.bankStatus,'Confirmed');
  assert.equal(result.confirmedCents,5000);
  assert.deepEqual(result.candidates.map(x=>x.transactionId),['exact']);
});

test('uploaded synthetic workbook preserves account and currency fields',async()=>{
  let inserted=[];
  const rows=[
    ['Account Details','Synthetic Studio 1234567890 SGD'],
    ['Statement as at','01-Dec-2026','to','31-Dec-2026'],
    ['Opening Balance','100'],['Ledger Balance','150'],['Available Balance','150'],
    header.split(','),['02-Dec-2026','02-Dec-2026','Synthetic transfer','','0','50','150']
  ];
  const tx=async(strings,...values)=>{
    if(strings.join(' ').includes('insert into bank_statement_uploads')){inserted=values;return [{id:1}];}
    return [];
  };
  const {POST}=loadTs('app/api/bank-statements/upload/route.ts',{
    '@/lib/studio-auth-request':{authorizeApiRequest:async()=>null},
    '@/lib/db':{sql:{begin:async fn=>fn(tx),json:value=>value}},
    'next/server':{NextResponse:{json:(body,options)=>Response.json(body,options)}},
    'xlsx':{read:()=>({SheetNames:['Sheet1'],Sheets:{Sheet1:{}}}),utils:{sheet_to_json:()=>rows}}
  });
  const form=new FormData();
  form.append('file',new Blob([new Uint8Array([0x50,0x4b,0x03,0x04])]),'synthetic.xlsx');
  const r=await POST(new Request('https://studio.test/api/bank-statements/upload',{method:'POST',body:form}));
  assert.equal(r.status,200);
  assert.equal((await r.json()).transactionCount,1);
  assert.deepEqual(inserted.slice(2,5),['Synthetic Studio','1234567890','SGD']);
});
