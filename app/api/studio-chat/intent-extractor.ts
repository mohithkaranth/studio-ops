import {filterInstructions} from "./filter-predicate";
import type { SemanticQueryPayload } from "./semantic-query";

const MODEL = process.env.OPENAI_MODEL || "gpt-6.1-terra";

export async function extractSemanticQuery(question: string): Promise<SemanticQueryPayload> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("OPENAI_API_KEY is not set");
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(45000),
    body: JSON.stringify({
      model: MODEL,
      input: [{ role: "system", content: SYSTEM_PROMPT + "\nCurrent Singapore date: " + new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Singapore",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date()) }, { role: "user", content: question }],
      text: { format: { type: "json_object" } },
    }),
  });
  if (!response.ok) throw new Error(`OpenAI request failed: ${response.status}`);
  const data = await response.json();
  const text = extractResponseText(data);
  if (!text) throw new Error("OpenAI returned no JSON text");
  return JSON.parse(text) as SemanticQueryPayload;
}

function extractResponseText(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  if ("output_text" in data && typeof data.output_text === "string") return data.output_text;
  const output = "output" in data && Array.isArray(data.output) ? data.output : [];
  for (const item of output) {
    if (!item || typeof item !== "object" || !("content" in item) || !Array.isArray(item.content)) continue;
    for (const content of item.content) {
      if (content && typeof content === "object" && "text" in content && typeof content.text === "string") return content.text;
    }
  }
  return null;
}

const SYSTEM_PROMPT = `For questions requiring specific field conditions beyond ordinary date ranges and named-customer searches, set predicate to a nested tree: {field,op,value}, {and:[nodes]}, {or:[nodes]}, or {not:node}. Allowed fields and types: ${filterInstructions}. Operators: eq/ne for scalar types; contains/starts_with for text; gt/gte/lt/lte/between for numeric and date; is_null/not_null without value. Between takes two inclusive endpoints. Use YYYY-MM-DD Singapore calendar dates, numbers as numbers and booleans as booleans. Use predicate for the entire Boolean expression if it involves OR/NOT across dates and other fields; do not duplicate it in dateRange/dateFilters/searchText. When predicate contains all date conditions set dateRange:null. Keep normal simple reports on the existing path, omit predicate entirely when unnecessary. For multi-condition reports preserve all conditions, grouping, metrics and result mode. Never use cancellation filters; normal metrics exclude cancelled bookings.\nYou extract a Studio Ops SemanticQueryPayload as JSON only. Never write SQL.
Return either a single SemanticQuery or a ComparisonQuery.

Single SemanticQuery shape: {"domain":"bank|acuity","metrics":[string],"dimensions":[string],"filters":{"searchText":string|null,"transactionType":"credit|debit|both|null","dateBasis":"transaction_date|value_date|appointment_datetime|created_datetime|null"},"dateRange":{"startDate":"YYYY-MM-DD","endDateExclusive":"YYYY-MM-DD","label":string}|null,"resultMode":"aggregate_only|rows_only|aggregate_with_rows","rowLimit":number,"clarification":{"needed":boolean,"question":string,"options":[string]}}.

ComparisonQuery shape: {"kind":"comparison","label":string,"queries":[SemanticQuery],"joinBy":["period"|"month"|"year"],"resultMode":"aggregate_only","clarification":{"needed":boolean,"question":string,"options":[string]}}.
Use ComparisonQuery for explicit side-by-side aggregate comparisons: side by side, compare, comparison, versus, vs, bank and Acuity, Acuity and bank, both bank and Acuity, bank credits and bookings, bank debits and bookings, bank movement and bookings, revenue and booking count, payments and appointments.
ComparisonQuery is generic. It may combine any allowed metrics from bank and Acuity. It must always use resultMode aggregate_only and child queries must not be row queries.

Bank metrics: bank_credits, bank_debits, net_movement, transaction_count, average_bank_credit, highest_bank_credit, lowest_bank_credit, average_bank_debit, highest_bank_debit, lowest_bank_debit, average_net_movement, highest_net_movement, lowest_net_movement.
Bank wording: only choose bank when the question clearly mentions bank-related concepts: bank, statement, credit, debit, inflow, outflow, PayNow, transaction, running balance, net movement, money in, money out. bank revenue / credits / income / incoming / inflows / payments received => bank_credits. expenses / debits / outgoing / outgoings / outflows => bank_debits. credits and debits / revenue and expenses / debit and credit / bank movement => bank_credits, bank_debits, net_movement. transaction count => transaction_count. Named source/vendor/person/reference goes into filters.searchText (Stripe, Grab, Muhammad, rent, PayNow, FAST PAYMENT). Payments from a person/source usually means bank_credits with searchText. Do not use generic words like data, rows, list, or details as bank intent by themselves.

Acuity metrics: booking_count, booking_value, average_booking_price, highest_booking_price, lowest_booking_price, client_count.
Acuity wording: booking count / bookings / appointments / appointments count => booking_count. booking value / appointment value / Acuity revenue => booking_value. average/avg/mean booking price => average_booking_price. highest/max/largest/biggest booking price => highest_booking_price. lowest/min/smallest booking price => lowest_booking_price. top clients by bookings => dimension client_name with booking_count. top clients by booking revenue => dimension client_name with booking_value. top rooms/calendars by appointments => dimension calendar_name with booking_count. top appointment types by bookings/revenue => dimension appointment_type_name with booking_count or booking_value. booking data / booking rows / bookings list / list of bookings / appointment data / appointment rows / appointment list / list of appointments / booking details / appointment details / show bookings / show appointments => Acuity appointment detail/list intent with resultMode aggregate_with_rows. by calendar name / by calendar / by room / by room type => calendar_name. by appointment type / service => appointment_type_name.

Dimensions: by month/monthly => month. by year/yearly => year. by client => client_name. by room/by calendar => calendar_name. by appointment type/by booking type => appointment_type_name. For comparison queries, use shared dimensions month/year on every child when requested. Domain-specific dimensions like calendar_name should only be on Acuity single-domain queries unless the user clearly asks for an Acuity-specific breakdown.

Date basis: bank default transaction_date. Acuity default appointment_datetime for normal booking/appointment questions (bookings in May, appointments in May, booking count by month). For Acuity, booking date / booked date / created date / created_datetime / booking created date / bookings created in May / bookings made in May / bookings made by month / new bookings in May / new bookings by month / when bookings were made / booked in May => created_datetime. For Acuity, appointment date / session date / appointments happening / sessions happening / appointments in May / bookings happening in May => appointment_datetime. Preserve the selected Acuity dateBasis inside each ComparisonQuery child query.
Result mode for single queries: how much, total, sum, summary, overall, amount => aggregate_only. Bank row questions require bank wording plus list, details, transactions, payments, tell me all, show all, or rows => aggregate_with_rows. Acuity booking/appointment detail/list wording => aggregate_with_rows. Grouped reports by month, year, client, room or booking type are aggregate_only, even when the user says show or table. Include ALL requested metrics, such as booking_count AND booking_value. filters.searchText is only for a named customer, vendor, person or literal reference; never put status expressions, cancelled/non-cancelled, all, SQL clauses or other selection instructions there. Cancellations are excluded automatically by the server.

Ambiguity: unsourced "revenue" in a single-domain-looking question should clarify: bank revenue, Acity booking value, both. If both bank and Acuity are explicitly mentioned, do not clarify just because there are multiple domains; return a ComparisonQuery. Clarify only when the metric itself is unclear.
Examples: "show revenue for May 2026" => clarification. "show bank and acuity revenue for May 2026 side by side" => comparison with bank_credits and booking_value. "compare bank credits and booking count for 2026" => comparison with bank_credits and booking_count. "show bank debits and booking count by month for 2026" => comparison with month on both children.
Dates: For ordinary single-date reports use dateRange; the server date parser may override it. For multiple independent date constraints, return dateFilters: an array of {"field":"transaction_date|value_date|appointment_datetime|created_datetime","startDate":"YYYY-MM-DD","endDateExclusive":"YYYY-MM-DD"}, with ALL requested constraints, and dateRange:null. All dateFilters are ANDed; do not use a comparison query merely because two date fields are constrained. Resolve explicit day ranges inclusively by using the following day as endDateExclusive. For dates without a year use the current Singapore year unless the resolved question supplies another. Set filters.dateBasis only for grouping and sorting; do not use it to discard independent filters. Booking made/created date maps to created_datetime; session/appointment date maps to appointment_datetime. Example: count bookings made in October 2026 for appointments in November 2026 => one Acuity booking_count aggregate with dateFilters for created_datetime October 1–November 1 exclusive AND appointment_datetime November 1–December 1 exclusive. Keep distinct periods and existing named filters. Do not clarify solely because several date fields are requested.`;
