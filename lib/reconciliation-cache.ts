import 'server-only';
import { randomUUID } from 'node:crypto';
import { sql } from '@/lib/db';
import { ensureBankAllocationTables } from '@/lib/bank-allocations';
import { reconcileStripeBookings, type ReconciliationRow, type AutomaticAllocation } from '@/lib/stripe/reconciliation';
import { getReconciliationPeriods } from '@/lib/reconciliation-period-data';
import { displayReconciliationStatus } from '@/lib/reconciliation-status';
import { getUnsettledTotals } from '@/lib/unsettled-totals-data';
import { monthRange } from '@/lib/stripe/reconciliation-model';
import { elapsedMonths, summarizeSavedScope, type SavedReconciliationMonth } from '@/lib/reconciliation-scope';

let setup: Promise<void> | undefined;
export async function ensureReconciliationCache() {
  await ensureBankAllocationTables();
  if (!setup) setup = sql.begin(async tx => {
    await tx`select pg_advisory_xact_lock(681724904)`;
    await tx`create table if not exists reconciliation_month_snapshots (
      year integer not null, month integer not null, fingerprint text not null,
      rows jsonb not null, checked_at timestamptz not null default now(), primary key(year, month)
    )`;
    await tx`create table if not exists reconciliation_month_leases (
      year integer not null, month integer not null, token text not null,
      expires_at timestamptz not null, primary key(year, month)
    )`;
  }).then(() => {}).catch(error => { setup=undefined; throw error; });
  await setup;
}
// Preserve the existing fingerprint format, but distinguish the automatic
// allocations made by this very run from independent concurrent source changes.
async function fingerprintPair(year: number, month: number, own: AutomaticAllocation[] = []) {
  const range = monthRange(year, month);
  const records = await sql<{ current: string; withoutOwn: string }[]>`with source as (
    select 'snapshot-v1-ignored-sources:' ||
      coalesce((select string_agg(id::text || ':' || file_hash, ',' order by id) from bank_statement_uploads), '') || ':' ||
      coalesce((select string_agg(md5(concat_ws('|', acuity_appointment_id::text, price::text, appointment_datetime::text,
        created_datetime::text, certificate_code, canceled::text, raw_json::text)), ',' order by acuity_appointment_id)
        from acuity_appointments where appointment_datetime >= ${range.from}::timestamptz and appointment_datetime < ${range.to}::timestamptz), '') || ':' as value
  ), entries as (
    select transaction_key, appointment_id, concat_ws('|',transaction_key,appointment_id,allocated_cents::text,released_at::text) as value,
      (a.released_at is null and a.confirmation_method='booking_reference' and exists (
        select 1 from jsonb_to_recordset(${sql.json(own)}::jsonb) as o("transactionKey" text,"appointmentId" text,cents bigint)
        where o."transactionKey"=a.transaction_key and o."appointmentId"=a.appointment_id and o.cents=a.allocated_cents
      )) as is_own
    from bank_payment_allocations a
  ), allocation_state as (
    select coalesce(string_agg(value, ',' order by transaction_key,appointment_id),'') as all_entries,
      coalesce(string_agg(value, ',' order by transaction_key,appointment_id) filter (where not is_own),'') as other_entries
    from entries
  )
  select md5(source.value || all_entries) as current, md5(source.value || other_entries) as "withoutOwn" from source cross join allocation_state`;
  return records[0];
}
export async function monthFingerprint(year: number, month: number) {
  return (await fingerprintPair(year, month)).current;
}

export async function loadReconciliationMonth(year: number, month: number, force = false) {
  await ensureReconciliationCache();
  const fingerprint = await monthFingerprint(year, month);
  const saved = await sql<{ rows: ReconciliationRow[]; fingerprint: string }[]>`select rows, fingerprint from reconciliation_month_snapshots where year=${year} and month=${month}`;
  if (!force && saved[0]?.fingerprint === fingerprint) return { rows: saved[0].rows, cached: true };
  const token = randomUUID();
  const lease = await sql`insert into reconciliation_month_leases(year,month,token,expires_at)
    values(${year},${month},${token},now()+interval '6 minutes')
    on conflict(year,month) do update set token=excluded.token,expires_at=excluded.expires_at
    where reconciliation_month_leases.expires_at < now()
    returning token`;
  if (!lease.length) throw new Error('This month is already being checked. Saved results remain available.');
  try {
    // Take the authoritative fingerprint after acquiring the per-month lease.
    const before = await monthFingerprint(year, month);
    const own: AutomaticAllocation[] = [];
    const rows = await reconcileStripeBookings(year, month, allocation => own.push(allocation));
    const after = await fingerprintPair(year, month, own);
    // If anything other than our known inserts changed, preserve the original
    // fingerprint to avoid presenting data changed during the check as fresh.
    const fingerprint = after.withoutOwn === before ? after.current : before;
    await sql`insert into reconciliation_month_snapshots(year,month,fingerprint,rows)
      values(${year},${month},${fingerprint},${sql.json(rows)})
      on conflict(year,month) do update set fingerprint=excluded.fingerprint, rows=excluded.rows, checked_at=now()`;
    return { rows, cached: false };
  } finally {
    await sql`delete from reconciliation_month_leases where year=${year} and month=${month} and token=${token}`;
  }
}
// The report, status pages and chat share the same saved month records.
export async function getSavedReconciliationScope(year: number, month: number | null = null, includeTotals = true) {
  await ensureReconciliationCache();
  const now = new Date();
  const months = elapsedMonths(await getReconciliationPeriods(), year, month, now);
  const saved = months.length ? await sql<SavedReconciliationMonth[]>`select month, rows, fingerprint, to_char(checked_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "checkedAt" from reconciliation_month_snapshots where year=${year} and month=any(${sql.array(months)}::int[])` : [];
  const fingerprints = new Map<number,string>();
  for (const record of saved) fingerprints.set(record.month, await monthFingerprint(year, record.month));
  const scope = summarizeSavedScope(months, saved, fingerprints, now);
  const rows = scope.allRows.filter(row=>displayReconciliationStatus(row)==='No settlement');
  return { ...scope, year, rows, totals: includeTotals && scope.complete && months.length ? await getUnsettledTotals(rows) : null };
}
export async function getSavedUnsettledYear(year: number) {
  const { allRows: _allRows, ...state } = await getSavedReconciliationScope(year);
  return state;
}
