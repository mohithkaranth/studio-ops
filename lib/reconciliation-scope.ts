import type { ReconciliationRow } from "@/lib/stripe/reconciliation";

export type SavedReconciliationMonth = {
  month: number;
  rows: ReconciliationRow[];
  fingerprint: string;
  checkedAt: string;
};

export function singaporeDay(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Singapore', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const part = (name: string) => parts.find(value => value.type === name)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function elapsedMonths(periods: {year: number; month: number}[], year: number, month: number | null, now = new Date()) {
  const today = singaporeDay(now);
  return [...new Set(periods.filter(p => p.year === year && (month === null || p.month === month)
    && `${p.year}-${String(p.month).padStart(2,'0')}` <= today.slice(0,7)).map(p => p.month))].sort((a,b)=>a-b);
}

export function summarizeSavedScope(months: number[], saved: SavedReconciliationMonth[], fingerprints: ReadonlyMap<number, string>, now = new Date()) {
  const selected = saved.filter(item => months.includes(item.month));
  const missingMonths = months.filter(month => !selected.some(item => item.month === month));
  const changedMonths = months.filter(month => selected.some(item => item.month === month && item.fingerprint !== fingerprints.get(month)));
  const pendingMonths = [...missingMonths, ...changedMonths].sort((a,b)=>a-b);
  const allRows = selected.flatMap(item => item.rows).filter(row => new Date(row.appointmentDate).getTime() <= now.getTime());
  return { allRows, missingMonths: pendingMonths, absentMonths: missingMonths, changedMonths,
    stale: pendingMonths.length > 0, complete: missingMonths.length === 0,
    unchecked: allRows.filter(row => row.bankMatch.bankStatus !== 'Review' && row.status === 'Unable to check').length,
    checkedAt: selected.map(item=>item.checkedAt).sort()[0] ?? null,
    months };
}

// One independently bounded job for each of the most recent 12 calendar months.
export function nightlyPeriod(offset: number, now = new Date()) {
  const [year, month] = singaporeDay(now).split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1 - offset, 1));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth()+1 };
}

export function refreshDue(snapshot: { checkedAt: string | null; stale: boolean; unchecked: number }, offset: number, now = new Date()) {
  if (snapshot.stale || !snapshot.checkedAt || snapshot.unchecked > 0) return true;
  // Check recent months nightly for late payments/refunds even when the local
  // booking data did not change. Older months get a weekly provider recheck.
  const ageDays = Math.round((Date.parse(singaporeDay(now)) - Date.parse(singaporeDay(new Date(snapshot.checkedAt)))) / 86400000);
  return ageDays >= (offset <= 1 ? 1 : 7);
}
