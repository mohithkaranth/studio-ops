import 'server-only';
import { getReconciliationPeriods } from '@/lib/reconciliation-period-data';
import { getSavedReconciliationScope, loadReconciliationMonth } from '@/lib/reconciliation-cache';
import { nightlyPeriod, refreshDue } from '@/lib/reconciliation-scope';

export async function refreshNightlyReconciliation(slot: number | 'history', now = new Date()) {
  const periods = await getReconciliationPeriods();
  const offsetFor = (period: {year:number;month:number}) => {
    const current = nightlyPeriod(0, now);
    return (current.year - period.year) * 12 + current.month - period.month;
  };
  const eligible = periods.filter(period => slot === 'history' ? offsetFor(period) >= 12 : offsetFor(period) === slot);
  // One month per invocation keeps the existing payment-check budget below
  // Vercel's 300s function limit. Older years are revisited oldest-check first.
  const due = [];
  for (const period of eligible) {
    const snapshot = await getSavedReconciliationScope(period.year, period.month, false);
    if (refreshDue(snapshot, offsetFor(period), now)) due.push({ ...period, snapshot });
  }
  due.sort((a,b) => Number(b.snapshot.stale) - Number(a.snapshot.stale)
    || (a.snapshot.checkedAt ?? '').localeCompare(b.snapshot.checkedAt ?? ''));
  const selected = due[0];
  if (!selected) return { status: 'up-to-date' as const, slot };
  const result = await loadReconciliationMonth(selected.year, selected.month, true);
  return { status: 'checked' as const, year: selected.year, month: selected.month,
    bookings: result.rows.length, unchecked: result.rows.filter(row => row.status === 'Unable to check').length };
}
