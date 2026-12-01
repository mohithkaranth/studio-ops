'use client';
import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import {reportCell,reportTableText,validReportTable,type ReportTable} from '@/lib/studio-chat-table';

type Message = { role:'user'|'assistant'; content:string; sources?:{label:string;href:string}[];exportSources?:{label:string;href:string}[];evidenceCoverage?:{label:string;total:number;included:number}[];audit?:{source:string;metrics:string[];filters:string[];grouping:string[];returnedRows?:number;matchingRows?:number;limit?:number}[];table?:ReportTable };
const STORAGE_KEY = 'studio-chat-conversation-v2';
export default function StudioChatPage() {
  const [messages,setMessages] = useState<Message[]>([]);
  const [question,setQuestion] = useState('');
  const [loading,setLoading] = useState(false);
  const [ready,setReady] = useState(false);
  const [error,setError] = useState('');
  const [exporting,setExporting] = useState(false);
  const [exportNotice,setExportNotice] = useState('');
  async function downloadPdf(index?:number) {
    setExporting(true);setError('');setExportNotice('');
    try {
      const {createStudioChatPdf}=await import('@/lib/studio-chat-pdf');
      const response=await fetch('/fonts/NotoSans-Regular.ttf');
      if(!response.ok) throw new Error('The PDF font could not be loaded. Please retry.');
      const mode=index===undefined?'conversation':'report';
      const question=index===undefined?undefined:messages.slice(0,index).filter(message=>message.role==='user').at(-1)?.content;
      const bytes=await createStudioChatPdf({mode,messages:index===undefined?messages:[messages[index]],question,origin:window.location.origin},new Uint8Array(await response.arrayBuffer()));
      const url=URL.createObjectURL(new Blob([new Uint8Array(bytes)],{type:'application/pdf'}));
      const anchor=document.createElement('a');anchor.href=url;anchor.download=`tonehouse-${mode}-${new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Singapore',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())}.pdf`;
      document.body.appendChild(anchor);anchor.click();anchor.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
      setExportNotice('PDF downloaded.');
    } catch(issue) {setError(issue instanceof Error?issue.message:'PDF export failed. Please retry.');}
    finally {setExporting(false);}
  }
  useEffect(()=>{
    Promise.resolve().then(()=>{
      try { const stored=JSON.parse(localStorage.getItem(STORAGE_KEY)??'[]'); if(Array.isArray(stored)) setMessages(stored.filter(item=>item && (item.role==='user'||item.role==='assistant') && typeof item.content==='string').slice(-24)); } catch { /* Start a fresh conversation if browser storage is unavailable. */ }
      setReady(true);
    });
  },[]);
  useEffect(()=>{ if(ready) { try { localStorage.setItem(STORAGE_KEY,JSON.stringify(messages.slice(-24))); } catch { /* Conversation still works without browser persistence. */ } } },[messages,ready]);
  async function ask(event:FormEvent) {
    event.preventDefault();
    const trimmed=question.trim(); if(!trimmed||loading) return;
    const retry=messages.at(-1)?.role==='user'&&messages.at(-1)?.content===trimmed;
    const history=(retry?messages.slice(0,-1):messages).map(message=>({role:message.role,content:message.content+(validReportTable(message.table)?`\n\nReport table:\n${reportTableText(message.table)}`:'')}));
    if(!retry)setMessages(previous=>[...previous,{role:'user',content:trimmed}]); setQuestion(''); setLoading(true); setError('');setExportNotice('');
    try {
      const response=await fetch('/api/studio-chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({question:trimmed,history}),signal:AbortSignal.timeout(260000)});
      const result=await response.json(); if(!response.ok) throw new Error(result.error??'Studio Chat could not finish.');
      setMessages(previous=>[...previous,{role:'assistant',content:result.answer,sources:result.sources,exportSources:result.exportSources,evidenceCoverage:result.evidenceCoverage,audit:result.audit,table:validReportTable(result.table)?result.table:undefined}]);
    } catch(issue) { setError(issue instanceof Error?issue.message:'The connection failed. Please retry.'); setQuestion(trimmed); }
    finally { setLoading(false); }
  }
  return <main className="min-h-screen w-full bg-zinc-950 text-zinc-100"><div className="mx-auto max-w-5xl space-y-6 px-6 py-10">
    <header className="flex flex-wrap items-start justify-between gap-4"><div><h1 className="text-3xl font-semibold">Studio Chat</h1><p className="mt-2 text-sm text-zinc-400">Ask about bookings, bank payments or reconciliation. Follow-up questions stay in this conversation.</p></div><div className="flex flex-wrap gap-2"><button disabled={loading||exporting||!ready||!messages.length} onClick={()=>downloadPdf()} className="rounded border border-zinc-700 px-3 py-2 text-sm disabled:opacity-50">{exporting?'Creating PDF…':'Download conversation'}</button><button disabled={loading||exporting||!ready} onClick={()=>{setMessages([]);setError('');setQuestion('');setExportNotice('');}} className="rounded border border-zinc-700 px-3 py-2 text-sm disabled:opacity-50">New conversation</button></div></header>
    <div className="space-y-4" aria-live="polite">{messages.map((message,index)=><section key={index} className={`rounded-xl border p-5 ${message.role==='user'?'ml-8 border-zinc-700 bg-zinc-900':'mr-8 border-zinc-800 bg-zinc-900/40'}`}>
      <p className="mb-2 text-xs uppercase text-zinc-500">{message.role==='user'?'You':'Studio Chat'}</p><p className="whitespace-pre-wrap leading-relaxed">{message.content}</p>
      {validReportTable(message.table)?<div className="mt-5 overflow-x-auto rounded-lg border border-zinc-700"><table aria-label="Studio report" className="w-full min-w-[600px] text-left text-sm"><thead className="bg-zinc-800"><tr>{message.table.columns.map(column=><th key={column.key} scope="col" className={`px-4 py-3 font-semibold ${column.format==='text'?'':'text-right'}`}>{column.label}</th>)}</tr></thead><tbody>{message.table.rows.map((row,rowIndex)=><tr key={rowIndex} className="border-t border-zinc-800 even:bg-zinc-900">{message.table!.columns.map(column=><td key={column.key} className={`px-4 py-3 align-top ${column.format==='text'?'whitespace-pre-wrap':'whitespace-nowrap text-right tabular-nums'}`}>{reportCell(row[column.key],column.format)}</td>)}</tr>)}</tbody></table></div>:null}
      {message.audit?.length?<details className="mt-4 rounded border border-zinc-700 p-3 text-sm"><summary className="cursor-pointer text-zinc-300">How this was calculated</summary>{message.audit.map((item,i)=><div key={i} className="mt-3 space-y-1 text-zinc-300"><p>Source: {item.source}</p><p>Metrics: {item.metrics.join(', ')}</p><p>Filters: {item.filters.join('; ')||'None'}</p><p>Grouping: {item.grouping.join(', ')||'None'}</p>{item.matchingRows!==undefined?<p>Matching records: {item.matchingRows}</p>:null}{item.returnedRows!==undefined?<p>Result rows: {item.returnedRows}</p>:null}{item.limit?<p>Query row limit: {item.limit}</p>:null}</div>)}</details>:null}
      {message.role==='assistant'?<button disabled={loading||exporting} onClick={()=>downloadPdf(index)} className="mt-4 rounded border border-zinc-700 px-3 py-2 text-sm disabled:opacity-50">Download report</button>:null}
      {message.sources?.length?<details className="mt-4 text-sm"><summary className="cursor-pointer text-zinc-400">View supporting records (showing {Math.min(message.sources.length,20)} of {message.exportSources?.length??message.sources.length} available)</summary><p className="mt-2 text-zinc-400">Display shows only the first 20 supporting records at most. {message.exportSources?'The downloaded report includes all available supporting records for this response.':'For older responses, download includes only the records originally returned; ask again for updated coverage.'}</p>{message.evidenceCoverage?.filter(item=>item.included<item.total).map((item,i)=><p key={i} className="mt-2 text-amber-300">{item.label}: export contains {item.included} of {item.total} matches. Narrow the date range to export the remainder.</p>)}<ul className="mt-3 space-y-2">{message.sources.slice(0,20).filter(source=>/^\/(acuity\/appointments\/\d+|bank-statements\?|customer-analytics\?|reconciliation\/unsettled\?)/.test(source.href)).map(source=><li key={source.href}><Link className="underline underline-offset-4" href={source.href}>{source.label}</Link></li>)}</ul></details>:null}
    </section>)}</div>
    {loading?<p role="status" className="text-sm text-zinc-400">Checking studio records…</p>:null}
    {error?<p role="alert" className="text-red-300">{error}</p>:null}
    {exportNotice?<p role="status" className="text-sm text-zinc-400">{exportNotice}</p>:null}
    <form onSubmit={ask} className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4"><label htmlFor="studio-chat-question" className="text-sm">Your question</label><textarea id="studio-chat-question" rows={2} maxLength={4000} value={question} onChange={event=>setQuestion(event.target.value)} placeholder="How many payments did Chris Chuah make from January to September?" className="w-full rounded border border-zinc-700 bg-zinc-950 p-3 outline-none focus:border-zinc-400"/><button disabled={loading||!ready||!question.trim()} className="rounded bg-zinc-100 px-5 py-2 text-zinc-950 disabled:opacity-50">{loading?'Checking…':'Ask'}</button></form>
  </div></main>;
}
