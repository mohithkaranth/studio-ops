import {NextResponse} from 'next/server';
import {sameStudioOrigin,studioRequestOrigin} from '@/lib/studio-origin';
import {revokeStudioSession,sessionToken,SESSION_COOKIE} from '@/lib/studio-auth';
import {validLogoutCsrf} from '@/lib/studio-csrf';
export const runtime='nodejs';
export async function POST(request:Request) {
  const origin=studioRequestOrigin(request);
  if(!origin||!sameStudioOrigin(request))return NextResponse.json({error:'Open Studio Ops to sign out.'},{status:403});
  const session=sessionToken(request.headers.get('cookie'));
  let form: FormData;
  try {form=await request.formData();}catch{return NextResponse.json({error:'Open Studio Ops to sign out.'},{status:403});}
  const tokens=form.getAll('csrf_token');
  if(tokens.length!==1||!validLogoutCsrf(session,tokens[0]))return NextResponse.json({error:'Refresh Studio Ops to sign out.'},{status:403});
  try {await revokeStudioSession(session);}catch{return NextResponse.json({error:'Sign-out could not finish. Please retry.'},{status:503});}
  const response=NextResponse.redirect(new URL('/login',origin),303);
  response.cookies.set(SESSION_COOKIE,'',{httpOnly:true,secure:true,sameSite:'strict',path:'/',maxAge:0});
  response.headers.set('Cache-Control','no-store');response.headers.set('Clear-Site-Data','"cache", "cookies", "storage"');return response;
}
