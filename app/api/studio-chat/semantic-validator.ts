import {validatePredicate} from "./filter-predicate";
import { semanticModel, type DateBasis } from "./semantic-model";
import type { ParsedDateMention } from "./date-parser";
import { isComparisonQuery, normalizeRowLimit, type ComparisonQuery, type SemanticQuery, type SemanticQueryPayload } from "./semantic-query";
import { normalizeAcuityClientSearchText } from "./acuity-client-matching";

type Clarification = { type: "clarification"; question: string; options?: string[] };
type ValidationResult = { type: "query"; query: SemanticQueryPayload } | Clarification;

const REVENUE_CLARIFICATION = { type: "clarification" as const, question: "For revenue, do you mean bank revenue, Acuity booking value, or both?", options: ["Bank revenue", "Acuity booking value", "Both"] };
const SHARED_COMPARISON_DIMENSIONS = new Set(["month", "year"]);

export function validateAndNormalizeSemanticQuery(raw: SemanticQueryPayload, question: string, parsedDate: ParsedDateMention): ValidationResult {
  if (!raw || typeof raw !== "object") return { type: "clarification", question: "Which report should I run?" };
  if (parsedDate.dateMentioned && !parsedDate.parseable && !hasExplicitDateFilters(raw)) return { type: "clarification", question: "What exact date range should I use?" };
  if (isComparisonQuery(raw)) return validateComparisonQuery(raw, question, parsedDate);
  if (raw?.clarification?.needed) return { type: "clarification", question: raw.clarification.question, options: raw.clarification.options };
  if (isUnsourcedRevenue(question)) return REVENUE_CLARIFICATION;
  return validateSingleQuery(raw, question, parsedDate);
}

function hasExplicitDateFilters(raw: SemanticQueryPayload): boolean {
  return isComparisonQuery(raw) ? Array.isArray(raw.queries) && raw.queries.some(child => child?.dateFilters !== undefined || child?.predicate !== undefined) : raw.dateFilters !== undefined || raw.predicate !== undefined;
}

function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function validateDateFilters(raw: SemanticQuery): boolean {
  if (raw.dateFilters === undefined) return true;
  return Array.isArray(raw.dateFilters) && raw.dateFilters.length > 0 && raw.dateFilters.length <= 8 &&
    raw.dateFilters.every(filter => filter && semanticModel[raw.domain]?.allowedDateBases.includes(filter.field) &&
      validDate(filter.startDate) && validDate(filter.endDateExclusive) && filter.startDate < filter.endDateExclusive);
}

function validateComparisonQuery(raw: ComparisonQuery, question: string, parsedDate: ParsedDateMention): ValidationResult {
  if (raw.clarification?.needed) return { type: "clarification", question: raw.clarification.question, options: raw.clarification.options };
  if (!Array.isArray(raw.queries) || raw.queries.length < 2) return { type: "clarification", question: "Which bank and Acuity metrics should I compare?" };

  const requestedJoinBy = (raw.joinBy ?? []).filter((dimension) => dimension === "month" || dimension === "year");
  const childDimensions = raw.queries.flatMap((query) => query.dimensions ?? []).filter((dimension) => dimension === "month" || dimension === "year");
  const sharedDimensions = [...new Set([...requestedJoinBy, ...childDimensions])];
  const unsupportedDimensions = raw.queries.flatMap((query) => query.dimensions ?? []).filter((dimension) => !SHARED_COMPARISON_DIMENSIONS.has(dimension));
  if (unsupportedDimensions.length > 0) {
    return { type: "clarification", question: "For side-by-side comparisons, should I group both sides by month or by year?", options: ["By month", "By year", "No grouping"] };
  }

  const queries: SemanticQuery[] = [];
  for (const child of raw.queries) {
    if (!child || (child.predicate !== undefined && !validatePredicate(child.domain,child.predicate)) || !validateDateFilters(child)) return { type: "clarification", question: "Please specify supported fields, operators and valid filter values." };
    const normalized = normalizeSingleQuery(child, parsedDate, "aggregate_only", sharedDimensions, question);
    if (!normalized || normalized.metrics.length === 0) return { type: "clarification", question: "Which metrics should I compare?" };
    queries.push(normalized);
  }

  return {
    type: "query",
    query: {
      kind: "comparison",
      label: raw.label,
      queries,
      joinBy: sharedDimensions.length ? sharedDimensions : raw.joinBy,
      resultMode: "aggregate_only",
    },
  };
}

function validateSingleQuery(raw: SemanticQuery, question: string, parsedDate: ParsedDateMention): ValidationResult {
  if ((raw.predicate !== undefined && !validatePredicate(raw.domain,raw.predicate)) || !validateDateFilters(raw)) return { type: "clarification", question: "Please specify supported fields, operators and valid filter values." };
  const query = normalizeSingleQuery(raw, parsedDate, undefined, undefined, question);
  if (!query) return { type: "clarification", question: "Should I look at bank transactions or Acuity bookings?", options: ["Bank", "Acuity"] };
  if (!query.dateFilters?.length && !query.predicate) applyDeterministicRouting(query, question);
  if (!query.dateFilters?.length && !query.predicate) applyGroupedReportIntent(query, question);
  if (query.metrics.length === 0) return { type: "clarification", question: `Which ${query.domain === "bank" ? "bank" : "Acuity"} metric should I use?` };
  if (query.domain === "bank" && isCombinedBankMovement(query.metrics) && !hasBankRowWording(question)) query.resultMode = "aggregate_only";
  if (!query.dateFilters?.length && !query.predicate) applyAdvancedAggregateIntent(query, question);
  if (query.resultMode === "aggregate_only" && !isTopQuestion(question)) query.rowLimit = 0;
  else query.rowLimit = query.resultMode === "aggregate_only" ? Math.min(Math.max(Math.trunc(Number(query.rowLimit ?? raw.rowLimit ?? 10)), 1), 100) : normalizeRowLimit(query.resultMode, query.rowLimit ?? raw.rowLimit);
  return { type: "query", query };
}

function normalizeSingleQuery(raw: SemanticQuery, parsedDate: ParsedDateMention, forcedResultMode?: SemanticQuery["resultMode"], forcedDimensions?: string[], question?: string): SemanticQuery | null {
  if (!raw || (raw.domain !== "bank" && raw.domain !== "acuity")) return null;
  const model = semanticModel[raw.domain];
  const metrics = Array.isArray(raw.metrics) ? raw.metrics.filter((metric) => Object.prototype.hasOwnProperty.call(model.metrics,metric)) : [];
  if (raw.domain === "bank" && metrics.includes("bank_credits") && metrics.includes("bank_debits") && !metrics.includes("net_movement")) metrics.push("net_movement");
  const requestedDimensions = forcedDimensions ?? raw.dimensions ?? [];
  const dimensions = Array.isArray(requestedDimensions) ? requestedDimensions.filter((dimension) => Object.prototype.hasOwnProperty.call(model.dimensions,dimension)) : [];
  if (!dimensions.length && shouldImplyMonthlyDateGrouping(raw.domain, question, parsedDate)) dimensions.push("month");

  const query: SemanticQuery = {
    domain: raw.domain,
    metrics,
    dimensions,
    filters: { ...raw.filters, dateBasis: inferredDateBasis(raw.domain, question) ?? raw.filters?.dateBasis ?? model.defaultDateBasis as NonNullable<SemanticQuery["filters"]>["dateBasis"] },
    dateRange: raw.dateFilters?.length || (raw.predicate && !raw.dateRange) ? null : parsedDate.parseable ? parsedDate.dateRange : raw.dateRange ?? null,
    predicate: raw.predicate,
    dateFilters: raw.dateFilters?.map(({field,startDate,endDateExclusive}) => ({field,startDate,endDateExclusive})),
    resultMode: forcedResultMode ?? (raw.resultMode === "rows_only" || raw.resultMode === "aggregate_with_rows" ? raw.resultMode : "aggregate_only"),
  };

  query.filters = { ...query.filters, dateBasis: normalizeDateBasis(query.domain, query.filters?.dateBasis) };
  if (query.domain === "bank") query.filters.transactionType = normalizeTransactionType(query.metrics, query.filters.transactionType);
  else delete query.filters.transactionType;
  query.rowLimit = normalizeRowLimit(query.resultMode, raw.rowLimit);
  return query;
}

function normalizeDateBasis(domain: SemanticQuery["domain"], dateBasis: unknown): DateBasis {
  const model = semanticModel[domain];
  return typeof dateBasis === "string" && model.allowedDateBases.includes(dateBasis as DateBasis) ? dateBasis as DateBasis : model.defaultDateBasis;
}
function inferredDateBasis(domain: SemanticQuery["domain"], question?: string): DateBasis | null {
  if (!question) return null;
  const q = question.toLowerCase();
  if (domain === "bank") return /\bvalue date\b/.test(q) ? "value_date" : null;
  if (/\b(?:appointment date|session date|appointments? happening|sessions? happening|bookings? happening)\b/.test(q)) return "appointment_datetime";
  if (/\b(?:booking date|booked date|created date|created_datetime|booking created date|bookings? created|bookings? made|new bookings?|when bookings? were made|booked in)\b/.test(q)) return "created_datetime";
  return null;
}
function shouldImplyMonthlyDateGrouping(domain: SemanticQuery["domain"], question: string | undefined, parsedDate: ParsedDateMention): boolean {
  if (domain !== "acuity" || !question || parsedDate.dateRange?.label?.length !== 4) return false;
  return /\bby\s+(?:booking|booked|created|appointment|session)\s+date\b/i.test(question);
}
function normalizeTransactionType(metrics: string[], transactionType: unknown) {
  if (transactionType === "credit" || transactionType === "debit" || transactionType === "both") return transactionType;
  if (metrics.includes("net_movement") || (metrics.includes("bank_credits") && metrics.includes("bank_debits"))) return "both";
  if (metrics.includes("bank_credits")) return "credit";
  if (metrics.includes("bank_debits")) return "debit";
  return "both";
}
function isCombinedBankMovement(metrics: string[]) { return metrics.includes("net_movement") || (metrics.includes("bank_credits") && metrics.includes("bank_debits")); }
function applyAdvancedAggregateIntent(query: SemanticQuery, question: string) {
  const q = question.toLowerCase();
  const topLimit = topN(q);
  const aggregate = aggregatePrefix(q);

  if (query.domain === "acuity") {
    if (/\b(?:booking|appointment)\s+(?:price|value)|\bprice\b/.test(q) && aggregate) query.metrics = [`${aggregate}_booking_price`];
    if (/(?:by|top)\s+(?:clients?|customers?)/.test(q)) query.dimensions = ["client_name"];
    if (/(?:by|top)\s+(?:rooms?|calendars?)/.test(q)) query.dimensions = ["calendar_name"];
    if (/(?:by|top)\s+(?:appointment|booking)\s+types?/.test(q)) query.dimensions = ["appointment_type_name"];
    if (topLimit && (query.dimensions ?? []).length) {
      query.resultMode = "aggregate_only";
      query.rowLimit = topLimit;
      if(!query.metrics.includes('booking_count')||!query.metrics.includes('booking_value')) query.metrics = /\b(?:revenue|value|price|cost)\b/.test(q) ? ["booking_value"] : ["booking_count"];
      query.orderBy = { field: /\bby\s+(?:acuity\s+|booking\s+)?(?:revenue|value|price|cost)\b/.test(q)?'booking_value':query.metrics.includes('booking_count')?'booking_count':query.metrics[0], direction: "desc" };
    }
  }

  if (query.domain === "bank") {
    const subject = /\bdebits?\b/.test(q) ? "debit" : /\b(?:net movement|movement)\b/.test(q) ? "net_movement" : "credit";
    if (aggregate && subject === "credit") query.metrics = [`${aggregate}_bank_credit`];
    if (aggregate && subject === "debit") query.metrics = [`${aggregate}_bank_debit`];
    if (aggregate && subject === "net_movement") query.metrics = [`${aggregate}_net_movement`];
    if (topLimit && /\b(?:credits?|debits?)\b/.test(q)) {
      query.resultMode = "rows_only";
      query.rowLimit = topLimit;
      query.filters = { ...query.filters, transactionType: subject === "debit" ? "debit" : "credit" };
      query.metrics = subject === "debit" ? ["bank_debits"] : ["bank_credits"];
      query.orderBy = { field: subject === "debit" ? "debit" : "credit", direction: "desc" };
    }
  }

  if (/\b(?:by month|monthly)\b/.test(q) && !(query.dimensions ?? []).includes("month")) query.dimensions = [ ...(query.dimensions ?? []), "month" ];
}

// Grouped reports must aggregate records, not search for invented status filters.
function applyGroupedReportIntent(query:SemanticQuery,question:string) {
  const q=question.toLowerCase();
  const dimensions:string[]=[];
  if(/\b(?:by|per|each)\s+months?\b|\bmonthly\b/.test(q))dimensions.push('month');
  if(/\b(?:by|per|each)\s+years?\b|\byearly\b/.test(q))dimensions.push('year');
  if(/\b(?:by|per|each)\s+(?:rooms?|calendars?)\b/.test(q))dimensions.push('calendar_name');
  if(/\b(?:by|per|each)\s+(?:booking|appointment|session)\s+types?\b/.test(q))dimensions.push('appointment_type_name');
  if(/\b(?:by|per|each)\s+(?:clients?|customers?)\b/.test(q))dimensions.push('client_name');
  if(!dimensions.length)return;
  const acuity=/\bacuity\b|\bbooking\s+(?:counts?|value|cost)|\b(?:bookings?|appointments?|sessions?|rooms?|calendars?|clients?|customers?)\b/.test(q);
  const bank=/\bbank\b|\b(?:credits?|debits?|expenses?|inflows?|outflows?|paynow)\b/.test(q);
  if(acuity&&!bank) {
    query.domain='acuity';
    const metrics:string[]=[];
    if(/\b(?:booking|appointment|session)s?\s+counts?\b|\b(?:number|count|counts)\s+(?:of\s+)?(?:bookings?|appointments?|sessions?)\b/.test(q))metrics.push('booking_count');
    if(/\b(?:revenue|value|cost)\b/.test(q)&&!aggregatePrefix(q))metrics.push('booking_value');
    if(/\b(?:number|count)\s+(?:of\s+)?(?:clients?|customers?)\b/.test(q))metrics.push('client_count');
    query.metrics=metrics.length?metrics:query.metrics.filter(metric=>metric in semanticModel.acuity.metrics);
    if(!query.metrics.length)query.metrics=['booking_count'];
    query.filters={...query.filters,dateBasis:normalizeDateBasis('acuity',query.filters?.dateBasis)};
    delete query.filters.transactionType;
  }
  if(query.domain==='bank') {
    const metrics:string[]=[];
    if(/\b(?:credits?|income|inflows?)\b/.test(q))metrics.push('bank_credits');
    if(/\b(?:debits?|expenses?|outflows?)\b/.test(q))metrics.push('bank_debits');
    if(metrics.length===2||/\b(?:net|movement)\b/.test(q))metrics.push('net_movement');
    if(metrics.length&&!aggregatePrefix(q))query.metrics=[...new Set(metrics)];
    query.filters={...query.filters,transactionType:normalizeTransactionType(query.metrics,null)};
  }
  query.dimensions=dimensions.filter(dimension=>dimension in semanticModel[query.domain].dimensions);
  query.resultMode='aggregate_only';query.rowLimit=0;
  const search=query.filters?.searchText?.trim();
  if(search&&(/[!=<>]|\b(?:status|cancelled|canceled|non-cancelled|non-canceled|exclude|excluding|true|false)\b/i.test(search)||/^(all|none|null)$/i.test(search)))query.filters={...query.filters,searchText:null};
}

function aggregatePrefix(question: string): "average" | "highest" | "lowest" | null {
  if (/\b(?:average|avg|mean)\b/.test(question)) return "average";
  if (/\b(?:maximum|max|highest|largest|biggest)\b/.test(question)) return "highest";
  if (/\b(?:minimum|min|lowest|smallest)\b/.test(question)) return "lowest";
  return null;
}
function topN(question: string): number | null {
  if (!/\btop\b/.test(question)) return null;
  const match = /\btop\s+(\d{1,3})\b/.exec(question);
  return Math.min(Math.max(match ? Number(match[1]) : 10, 1), 100);
}
function isTopQuestion(question: string) { return /\btop\b/i.test(question); }

function applyDeterministicRouting(query: SemanticQuery, question: string) {
  if (hasAcuityDetailWording(question)) {
    query.domain = "acuity";
    query.metrics = query.metrics.filter((metric) => metric in semanticModel.acuity.metrics);
    if (!query.metrics.length) query.metrics = ["booking_count"];
    query.dimensions = (query.dimensions ?? []).filter((dimension) => dimension in semanticModel.acuity.dimensions);
    query.resultMode = "aggregate_with_rows";
    query.filters = {
      searchText: inferAcuitySearchText(question) ?? normalizeAcuityClientSearchText(query.filters?.searchText),
      dateBasis: inferredDateBasis("acuity", question) ?? "appointment_datetime",
    };
    return;
  }

  if (query.domain === "bank" && hasGenericRowWording(question) && !hasBankWording(question)) {
    query.resultMode = "aggregate_only";
  }
}
function hasGenericRowWording(question: string) { return /\b(data|rows?|lists?|details?|show(?: me)?|show all|tell me all)\b/i.test(question); }
function hasBankRowWording(question: string) { return hasBankWording(question) && /\b(show all|list|details?|transactions?|payments?|tell me all|rows?)\b/i.test(question); }
function hasBankWording(question: string) { return /\b(bank|statement|credits?|debits?|inflows?|outflows?|paynow|transactions?|running balance|net movement|money in|money out)\b/i.test(question); }
function hasAcuityDetailWording(question: string) {
  return /\b(?:booking|appointment)s?\s+(?:data|rows?|lists?|details?)\b/i.test(question)
    || /\b(?:data|rows?|lists?|details?)\s+(?:of\s+)?(?:booking|appointment)s?\b/i.test(question)
    || /\blist of (?:booking|appointment)s?\b/i.test(question)
    || /\bshow(?: me)? (?:all )?(?:booking|appointment)s?\b/i.test(question);
}
function inferAcuitySearchText(question: string): string | null {
  const withoutDates = question
    .replace(/\b(?:for|in|during)?\s*(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{4}\b/gi, " ")
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ");
  const beforeIntent = withoutDates.split(/\b(?:booking|appointment)s?\s+(?:data|rows?|lists?|details?)\b/i)[0] ?? "";
  const cleaned = beforeIntent.replace(/\b(show|me|all|the|for|in|of|please|data|rows?|lists?|details?)\b/gi, " ").replace(/[^a-z0-9' ]/gi, " ").trim();
  return normalizeAcuityClientSearchText(cleaned);
}
function isUnsourcedRevenue(question: string) {
  const q = question.toLowerCase();
  return /\brevenues?\b/.test(q) && !/\b(bank|acuity|booking|appointment)\b/.test(q);
}
