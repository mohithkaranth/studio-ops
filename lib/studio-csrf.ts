import {timingSafeEqual} from 'node:crypto';
export const LOGIN_CSRF_COOKIE='__Host-studio_ops_login_csrf';
export const LOGIN_CSRF_SECONDS=20*60;
export function loginCsrfCookie(cookie: string | null): string | null {
  const value=cookie?.split(';').map(part=>part.trim()).find(part=>part.startsWith(LOGIN_CSRF_COOKIE+'='))?.slice(LOGIN_CSRF_COOKIE.length+1);
  return value && /^[a-f0-9]{64}$/.test(value) ? value : null;
}
export function validLoginCsrf(cookie: string | null, form: string | null): boolean {
  const token=loginCsrfCookie(cookie);
  return Boolean(token && form && /^[a-f0-9]{64}$/.test(form) && timingSafeEqual(Buffer.from(token,'hex'),Buffer.from(form,'hex')));
}
