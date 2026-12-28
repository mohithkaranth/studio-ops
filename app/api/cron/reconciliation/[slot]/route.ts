import { isReconciliationCronAuthorized } from '@/lib/reconciliation-cron-auth';
import { refreshNightlyReconciliation } from '@/lib/reconciliation-nightly';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(request: Request, { params }: { params: Promise<{slot: string}> }) {
  const headers = { 'Cache-Control': 'no-store' };
  if (!isReconciliationCronAuthorized(request.headers)) return Response.json({ error: 'Unauthorized' }, { status: 401, headers });
  // The production scheduler must never mutate preview data.
  if (process.env.VERCEL_ENV !== 'production') return Response.json({ error: 'Production only' }, { status: 403, headers });
  const { slot: value } = await params;
  if (value !== 'history' && !(value && /^(?:[0-9]|1[01])$/.test(value))) return Response.json({ error: 'Invalid slot' }, { status: 400, headers });
  const slot = value === 'history' ? value : Number(value);
  try {
    const result = await refreshNightlyReconciliation(slot);
    console.log('Nightly reconciliation', result);
    return Response.json(result, { headers });
  } catch {
    console.error('Nightly reconciliation failed', { slot });
    return Response.json({ error: 'Scheduled reconciliation failed; saved results are retained.' }, { status: 502, headers });
  }
}
