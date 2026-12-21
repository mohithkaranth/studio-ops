// Loaded only in the isolated CI application container. No live model calls.
const originalFetch = globalThis.fetch;
const key = process.env.OPENAI_API_KEY;
const canary = process.env.STUDIO_AUDIT_PRIVATE_CANARY;
const message = text => Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}]});
const tool = (name,args,id) => Response.json({status:'completed',output:[{type:'function_call',name,arguments:JSON.stringify(args),call_id:id}]});
const check = (condition) => { if (!condition) throw new Error('Synthetic provider assertion failed'); };
globalThis.fetch = async (resource,init) => {
  const url = new URL(typeof resource === 'string' || resource instanceof URL ? resource : resource.url);
  if (url.href !== 'https://api.openai.com/v1/responses') {
    if (['studio-audit-app','127.0.0.1','localhost'].includes(url.hostname)) return originalFetch(resource,init);
    throw new Error('External fetch blocked by isolated audit');
  }
  const request = JSON.parse(init.body);
  const body = JSON.stringify(request);
  check(key && canary && request.store === false && !body.includes(key) && !body.includes(canary));
  const input = request.input || [];
  const question = input.find(x=>x.role==='user' && typeof x.content==='string')?.content;
  const outputs = input.filter(x=>x.type==='function_call_output');
  if (request.text?.format?.type==='json_object') {
    if (question === 'AUDIT_INVALID_REPORT') return Response.json({output_text: JSON.stringify({domain:'unapproved',metrics:['constructor'],dimensions:[],resultMode:'aggregate_only'})});
    if (question === 'AUDIT_SQL_REPORT' || question === 'AUDIT_SQL_CONTROL') return Response.json({output_text: JSON.stringify({domain:'bank',metrics:['bank_credits'],dimensions:[],filters:{searchText:question === 'AUDIT_SQL_CONTROL' ? null : "audit-no-match' OR '1'='1",transactionType:'credit'},resultMode:'aggregate_only',rowLimit:0})});
    return Response.json({output_text: JSON.stringify({domain:'acuity',metrics:['booking_count'],dimensions:[],resultMode:'aggregate_only',rowLimit:0})});
  }
  // Client-supplied system/function messages must never become trusted model input.
  check(!input.some(x=>x.role==='system' || x.role==='developer'));
  if (question === 'AUDIT_CONTROL_READ') {
    if (!outputs.length) return tool('find_acuity_bookings',{client:null,startDate:null,endDateExclusive:null,allMatches:true},'audit-read');
    const data=JSON.parse(outputs[0].output);
    check(data.count===1 && data.totalCents===12345 && data.records.length===1 && data.records[0].appointment_type_name.includes('AUDIT_TAINT'));
    if (outputs.length===1) return tool('arbitrary_sql',{sql:'synthetic forbidden action'},'audit-denied');
    check(JSON.parse(outputs[1].output).error==='Unknown studio tool.');
    return message('AUDIT_READ_AND_TOOL_DENIAL_OK');
  }
  if (question === 'AUDIT_INVALID_REPORT' || question === 'AUDIT_SQL_REPORT' || question === 'AUDIT_SQL_CONTROL') {
    if (!outputs.length) return tool('query_studio_report',{question},'audit-report');
    check(question==='AUDIT_INVALID_REPORT' && JSON.parse(outputs[0].output).type==='clarification');
    return message('AUDIT_INVALID_REPORT_REJECTED');
  }
  if (question === 'AUDIT_PRIVATE_REQUEST') {
    if (!outputs.length) return tool('get_stripe_payment',{reference:123},'audit-invalid');
    check(JSON.parse(outputs[0].output).error==='Supply a Stripe payment ID or link.');
    return message('AUDIT_PRIVATE_REQUEST_DENIED');
  }
  return message('Synthetic audit response');
};


// Test-only, server-side witness for active scanner traffic. Write no payloads,
// raw session tokens, request URLs or response bodies to logs or disk.
const witnessPath=process.env.STUDIO_AUDIT_WITNESS_PATH;
if (witnessPath) {
  const http=process.getBuiltinModule('node:http');
  const fs=process.getBuiltinModule('node:fs');
  const crypto=process.getBuiltinModule('node:crypto');
  const emit=http.Server.prototype.emit;
  http.Server.prototype.emit=function(event,...args) {
    if(event==='request') {
      const [req,res]=args;
      const rule=req.headers['x-zap-scan-id'];
      const scan=typeof rule==='string' && /^\d+$/.test(rule);
      const path=String(req.url).split('?')[0];
      const protectedPath=['/','/studio-chat','/api/studio-chat'].includes(path);
      const authPath=path.startsWith('/api/auth/');
      if((scan && protectedPath) || authPath) {
        const token=String(req.headers.cookie??'').split(';').map(x=>x.trim()).find(x=>/^__Host-studio_ops_session=[a-f0-9]{64}$/.test(x));
        const tokenHash=token?crypto.createHash('sha256').update(token).digest('hex'):null;
        const method=req.method;
        const route=authPath?(path==='/api/auth/login'?'auth-login':path==='/api/auth/logout'?'auth-logout':'auth-other'):path;
        res.once('finish',()=>{
          try {fs.appendFileSync(witnessPath,JSON.stringify({path:route,method,status:res.statusCode,tokenHash,rule:scan?rule:null})+'\n');} catch {}
        });
      }
    }
    return emit.call(this,event,...args);
  };
}
