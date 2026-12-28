import {NextResponse,type NextRequest} from 'next/server';
import {randomBytes} from 'node:crypto';
import {isReconciliationCronAuthorized} from '@/lib/reconciliation-cron-auth';
import {LOGIN_CSRF_COOKIE,LOGIN_CSRF_SECONDS,loginCsrfCookie,newLoginCsrf} from '@/lib/studio-csrf';
import {getStudioSession,sessionToken} from '@/lib/studio-auth';
export async function proxy(request:NextRequest) {
  const path=request.nextUrl.pathname;
  const publicPath=path==='/login'||path==='/api/auth/login'||path==='/api/auth/logout'||path==='/favicon.ico'||(/^\/api\/cron\/reconciliation\/(?:[0-9]|1[01]|history)$/.test(path)&&request.method==='GET'&&isReconciliationCronAuthorized(request.headers));
  const nonce=randomBytes(16).toString('base64');
  const dev=process.env.NODE_ENV==='development';
  const policy=[
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev?" 'unsafe-eval'":""}`,
    `style-src 'self' 'nonce-${nonce}'`,
    // Charts use style attributes; the public login form does not.
    ...(path==='/login'?["style-src-attr 'none'"]:["style-src-attr 'unsafe-inline'"]),
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
  const forwarded=new Headers(request.headers);
  forwarded.set('x-nonce',nonce);
  forwarded.set('Content-Security-Policy',policy);
  forwarded.delete('x-studio-login-csrf');
  const loginCsrf=path==='/login'&&request.method==='GET'
    ? loginCsrfCookie(request.headers.get('cookie'))??newLoginCsrf() : null;
  if(loginCsrf)forwarded.set('x-studio-login-csrf',loginCsrf);
  forwarded.set('x-studio-path',path+request.nextUrl.search);
  if(!publicPath) {
    let authenticated=false;
    try {authenticated=Boolean(await getStudioSession(sessionToken(request.headers.get('cookie'))));}catch{/* Fail closed when session storage is unavailable. */}
    if(!authenticated) {
      if(path.startsWith('/api/'))return NextResponse.json({error:'Sign in to Studio Ops.'},{status:401,headers:{'Cache-Control':'no-store'}});
      const login=new URL('/login',request.url);login.searchParams.set('next',path+request.nextUrl.search);
      const response=NextResponse.redirect(login);response.headers.set('Cache-Control','private, no-store');return response;
    }
  }
  const response=NextResponse.next({request:{headers:forwarded}});
  if(loginCsrf)response.cookies.set(LOGIN_CSRF_COOKIE,loginCsrf,{httpOnly:true,secure:true,sameSite:'strict',path:'/',maxAge:LOGIN_CSRF_SECONDS});
  response.headers.set('Content-Security-Policy',policy);
  response.headers.set('Cache-Control','private, no-store');
  response.headers.set('X-Robots-Tag','noindex, nofollow, noarchive');
  response.headers.set('X-Content-Type-Options','nosniff');
  response.headers.set('Referrer-Policy','same-origin');
  response.headers.set('X-Frame-Options','DENY');
  return response;
}
export const config={matcher:['/((?!_next/static|_next/image).*)']};
