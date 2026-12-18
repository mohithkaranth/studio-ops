import {randomBytes,timingSafeEqual} from 'node:crypto';
export const LOGIN_CSRF_COOKIE='__Host-studio_ops_login_csrf';
export const LOGIN_CSRF_SECONDS=20*60;
// Encode all 256 random bits in a letter-only alphabet. A generated
// login nonce is data-free and cannot be mistaken for a payment-card number.
export function newLoginCsrf(): string {
  return randomBytes(32).toString('hex').replace(/[0-9a-f]/g,nibble=>String.fromCharCode(97+parseInt(nibble,16)));
}
export function loginCsrfCookie(cookie: string | null): string | null {
  const value=cookie?.split(';').map(part=>part.trim()).find(part=>part.startsWith(LOGIN_CSRF_COOKIE+'='))?.slice(LOGIN_CSRF_COOKIE.length+1);
  return value && /^[a-p]{64}$/.test(value) ? value : null;
}
export function validLoginCsrf(cookie: string | null, form: string | null): boolean {
  const token=loginCsrfCookie(cookie);
  return Boolean(token && form && /^[a-p]{64}$/.test(form) && timingSafeEqual(Buffer.from(token,'ascii'),Buffer.from(form,'ascii')));
}
