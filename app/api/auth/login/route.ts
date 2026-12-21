import {NextResponse} from 'next/server';
import {sameStudioOrigin,studioRequestOrigin} from '@/lib/studio-origin';
import {LOGIN_CSRF_COOKIE,validLoginCsrf} from '@/lib/studio-csrf';
import {authConfigured,allowLoginAttempt,verifyStudioPassword,createStudioSession,safeLoginDestination,SESSION_COOKIE,SESSION_SECONDS} from '@/lib/studio-auth';
export const runtime='nodejs';
export const dynamic='force-dynamic';
function failure(origin:string,next:string,error:string) {
  const url=new URL('/login',origin);url.searchParams.set('next',next);url.searchParams.set('error',error);
  const response=NextResponse.redirect(url,303);response.headers.set('Cache-Control','no-store');return response;
}
export async function POST(request:Request) {
  const origin=studioRequestOrigin(request);
  if(!origin||!sameStudioOrigin(request))return NextResponse.json({error:'Open Studio Ops to sign in.'},{status:403});
  if(Number(request.headers.get('content-length')??0)>4096)return NextResponse.json({error:'Sign-in request is too large.'},{status:413});
  let next='/';
  try {
    if(!authConfigured())return failure(origin,next,'unavailable');
    if(!request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded'))return NextResponse.json({error:'Use the Studio Ops sign-in form.'},{status:415});
    const reader=request.body?.getReader(),chunks:Uint8Array[]=[];let length=0;
    if(reader)for(;;) {
      const part=await reader.read();if(part.done)break;
      length+=part.value.length;if(length>4096){await reader.cancel();return NextResponse.json({error:'Sign-in request is too large.'},{status:413});}
      chunks.push(part.value);
    }
    const body=new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
    const username=String(body.get('username')??''),password=String(body.get('password')??'');
    next=safeLoginDestination(String(body.get('next')??'/'));
    if(!validLoginCsrf(request.headers.get('cookie'),body.get('csrf_token')))return failure(origin,next,'expired');
    const ip=request.headers.get('x-vercel-forwarded-for')??request.headers.get('x-forwarded-for')?.split(',')[0]??'unknown';
    if(!await allowLoginAttempt(ip))return failure(origin,next,'attempts');
    if(!await verifyStudioPassword(username,password))return failure(origin,next,'invalid');
    const token=await createStudioSession();
    const response=NextResponse.redirect(new URL(next,origin),303);
    response.cookies.set(SESSION_COOKIE,token,{httpOnly:true,secure:true,sameSite:'strict',path:'/',maxAge:SESSION_SECONDS});
    response.cookies.set(LOGIN_CSRF_COOKIE,'',{httpOnly:true,secure:true,sameSite:'strict',path:'/',maxAge:0});
    response.headers.set('Cache-Control','private, no-store');return response;
  }catch{return failure(origin,next,'unavailable');}
}
