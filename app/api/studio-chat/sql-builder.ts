import {compilePredicate} from "./filter-predicate";
import {CUSTOMER_IDENTITY_SQL} from '@/lib/customer-identity';
import { sql } from "@/lib/db";
import { semanticModel, type DateBasis } from "./semantic-model";
import type { SemanticQuery } from "./semantic-query";
import { acuityClientSearchTerms } from "./acuity-client-matching";

export type SqlDebugInfo = { sql: string; params: (string | number)[] };
export type BuiltQuery = Promise<Record<string, unknown>[]> & { debugSql: SqlDebugInfo };

type SqlParts = { where: string[]; params: (string | number)[] };

const ACUITY_REPORT_TIME_ZONE = "Asia/Singapore";

function runUnsafe(queryText: string, params: (string | number)[]): BuiltQuery {
  const query = sql.unsafe(queryText, params) as unknown as BuiltQuery;
  query.debugSql = { sql: queryText, params: [...params] };
  return query;
}

export function buildAggregateQuery(query: SemanticQuery): BuiltQuery {
  const model = semanticModel[query.domain];
  const dimensions = query.dimensions ?? [];
  const select: string[] = [];
  const dateBasis = selectedDateBasis(query);
  dimensions.forEach((name) => {
    select.push(query.domain === "acuity" && name === "client_name" ? `(ARRAY_AGG(${dimensionExpression(query, name, dateBasis)} ORDER BY appointment_datetime DESC, acuity_appointment_id))[1] AS ${name}` : `${dimensionExpression(query, name, dateBasis)} AS ${name}`);
  });
  query.metrics.forEach((name) => select.push(`${model.metrics[name].expression} AS ${name}`));
  const parts = buildWhere(query);
  const groupBy = dimensions.length ? ` GROUP BY ${dimensions.map((name, i) => query.domain === "acuity" && name === "client_name" ? CUSTOMER_IDENTITY_SQL : String(i + 1)).join(", ")}` : "";
  const orderBy = aggregateOrderBy(query, dimensions);
  const limit = aggregateLimit(query, parts.params);
  return runUnsafe(`SELECT ${select.join(", ")} FROM ${model.table}${whereSql(parts.where)}${groupBy}${orderBy}${limit}`, parts.params);
}

export function buildRowsQuery(query: SemanticQuery): BuiltQuery {
  if (!query.rowLimit) throw new Error("Rows query requires a LIMIT");
  const model = semanticModel[query.domain];
  const parts = buildWhere(query);
  parts.params.push(query.rowLimit);
  const orderClause = rowOrderBy(query);
  return runUnsafe(`SELECT ${model.rowFields.join(", ")} FROM ${model.table}${whereSql(parts.where)}${orderClause} LIMIT $${parts.params.length}`, parts.params);
}

export function buildRowSummaryQuery(query: SemanticQuery): BuiltQuery {
  if (query.domain === "acuity") {
    const parts = buildWhere(query);
    return runUnsafe(`SELECT COUNT(*) AS total_count FROM acuity_appointments${whereSql(parts.where)}`, parts.params);
  }

  if (query.domain !== "bank") throw new Error("Bank row summary is only supported for bank queries");
  const parts = buildWhere(query);
  return runUnsafe(`SELECT COUNT(*) AS total_count, COALESCE(SUM(ROUND(COALESCE(credit, 0)*100)),0)/100 AS total_credit, COALESCE(SUM(ROUND(COALESCE(debit, 0)*100)),0)/100 AS total_debit, COALESCE(SUM(ROUND(COALESCE(credit, 0)*100)),0)/100 - COALESCE(SUM(ROUND(COALESCE(debit, 0)*100)),0)/100 AS net_movement FROM ${semanticModel.bank.table}${whereSql(parts.where)}`, parts.params);
}

export function buildWhere(query: SemanticQuery): SqlParts {
  const where: string[] = [];
  const params: (string | number)[] = [];
  const dateBasis = selectedDateBasis(query);
  const dateFilters = query.dateFilters?.length ? query.dateFilters : query.dateRange ? [{field:dateBasis,...query.dateRange}] : [];
  for (const filter of dateFilters) {
    if (!semanticModel[query.domain].allowedDateBases.includes(filter.field)) throw new Error("Unsupported date filter field");
    params.push(filter.startDate);
    const startPlaceholder = datePlaceholder(query.domain, params.length);
    where.push(`${filter.field} >= ${startPlaceholder}`);
    params.push(filter.endDateExclusive);
    const endPlaceholder = datePlaceholder(query.domain, params.length);
    where.push(`${filter.field} < ${endPlaceholder}`);
  }
  const metricFilters = defaultMetricFilters(query);
  where.push(...metricFilters);

  if (query.domain === "bank") {
    const transactionType = query.filters?.transactionType;
    if (transactionType === "credit") where.push("credit > 0");
    if (transactionType === "debit") where.push("debit > 0");
    const searchText = query.filters?.searchText?.trim();
    if (searchText) {
      params.push(`%${searchText}%`);
      const placeholder = `$${params.length}`;
      where.push(`(${semanticModel.bank.searchTextFields?.map((field) => `${field} ILIKE ${placeholder}`).join(" OR ")})`);
    }
  }

  if (query.domain === "acuity") {
    if (query.filters?.customerKey) {
      params.push(query.filters.customerKey);
      where.push(`${CUSTOMER_IDENTITY_SQL}=$${params.length}`);
    } else {
      const clientWhere = buildAcuityClientWhere(query.filters?.searchText, params);
      if (clientWhere) where.push(clientWhere);
    }
  }
  if (query.predicate) where.push(compilePredicate(query.domain,query.predicate,params).sql);
  return { where, params };
}
function buildAcuityClientWhere(searchText: string | null | undefined, params: (string | number)[]): string | null {
  const terms = acuityClientSearchTerms(searchText);
  if (!terms.length) return null;

  const expressions: string[] = [];
  if (terms.length > 1) {
    params.push(`%${terms.join(" ")}%`);
    expressions.push(`LOWER(CONCAT_WS(' ', client_first_name, client_last_name)) LIKE $${params.length}`);
  }

  for (const term of terms) {
    params.push(`%${term}%`);
    const placeholder = `$${params.length}`;
    expressions.push(`LOWER(client_first_name) LIKE ${placeholder}`);
    expressions.push(`LOWER(client_last_name) LIKE ${placeholder}`);
    expressions.push(`LOWER(client_email) LIKE ${placeholder}`);
  }

  return `(${expressions.join(" OR ")})`;
}

function datePlaceholder(domain: SemanticQuery["domain"], paramIndex: number): string {
  if (domain !== "acuity") return `$${paramIndex}`;
  return `($${paramIndex}::date::timestamp AT TIME ZONE '${ACUITY_REPORT_TIME_ZONE}')`;
}

function whereSql(where: string[]) { return where.length ? ` WHERE ${where.join(" AND ")}` : ""; }

export function defaultMetricFilters(query: SemanticQuery): string[] {
  const model = semanticModel[query.domain];
  if (query.domain === "bank" && (query.metrics.includes("net_movement") || (query.metrics.includes("bank_credits") && query.metrics.includes("bank_debits")))) return [];
  return [...new Set(query.metrics.map((metric) => model.metrics[metric].defaultFilter).filter((filter): filter is string => Boolean(filter)))];
}


function selectedDateBasis(query: SemanticQuery): DateBasis {
  const model = semanticModel[query.domain];
  const requested = query.filters?.dateBasis;
  return requested && model.allowedDateBases.includes(requested) ? requested : model.defaultDateBasis;
}

function dimensionExpression(query: SemanticQuery, name: string, dateBasis: DateBasis): string {
  const dimension = semanticModel[query.domain].dimensions[name];
  if ((name === "month" || name === "year") && isTemporalDateBasis(dateBasis)) return `date_trunc('${name}', ${query.domain==='acuity'?`${dateBasis} AT TIME ZONE '${ACUITY_REPORT_TIME_ZONE}'`:dateBasis})::date`;
  return dimension.expression ?? dimension.column ?? name;
}

function isTemporalDateBasis(dateBasis: DateBasis): boolean {
  return dateBasis === "transaction_date" || dateBasis === "value_date" || dateBasis === "appointment_datetime" || dateBasis === "created_datetime";
}


function aggregateOrderBy(query: SemanticQuery, dimensions: string[]): string {
  if (query.orderBy?.field && query.metrics.includes(query.orderBy.field)) return ` ORDER BY ${query.orderBy.field} ${query.orderBy.direction.toUpperCase()}`;
  if (dimensions.length) return ` ORDER BY ${dimensions.map((_, i) => i + 1).join(", ")}`;
  return "";
}

function aggregateLimit(query: SemanticQuery, params: (string | number)[]): string {
  if (!query.rowLimit || query.resultMode !== "aggregate_only") return "";
  params.push(query.rowLimit);
  return ` LIMIT $${params.length}`;
}

function rowOrderBy(query: SemanticQuery): string {
  if (query.orderBy?.field && /^[a-z_][a-z0-9_]*$/i.test(query.orderBy.field)) return ` ORDER BY ${query.orderBy.field} ${query.orderBy.direction.toUpperCase()}, id DESC`;
  const orderDate = selectedDateBasis(query);
  return ` ORDER BY ${orderDate} DESC, id DESC`;
}
