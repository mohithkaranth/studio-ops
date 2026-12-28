import { timingSafeEqual } from 'node:crypto';

export function isReconciliationCronAuthorized(headers: Headers, secret = process.env.CRON_SECRET) {
  if (!secret || secret.length < 16) return false;
  const expected = Buffer.from('Bearer ' + secret);
  const supplied = Buffer.from(headers.get('authorization') ?? '');
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
