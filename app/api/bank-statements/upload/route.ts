import {authorizeApiRequest} from '@/lib/studio-auth-request';
import { NextResponse } from "next/server";
import crypto from "crypto";
import * as XLSX from "xlsx";
import { sql } from "@/lib/db";

export const dynamic = "force-dynamic";

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_REQUEST_BYTES = MAX_FILE_BYTES + 256 * 1024;
const MAX_WORKSHEET_ROWS = 20_000;

class UploadValidationError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
  }
}

// Bound the multipart body before calling formData(), including chunked requests
// without a trustworthy Content-Length header.
async function readLimitedFormData(request: Request): Promise<FormData> {
  const contentType = request.headers.get("content-type");
  if (!contentType?.toLowerCase().startsWith("multipart/form-data;")) {
    throw new UploadValidationError("Upload a bank statement file.");
  }
  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (declaredLength > MAX_REQUEST_BYTES) {
    throw new UploadValidationError("Bank statement file is too large (10 MB maximum).", 413);
  }
  if (!request.body) throw new UploadValidationError("No file uploaded.");

  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    received += chunk.value.byteLength;
    if (received > MAX_REQUEST_BYTES) {
      await reader.cancel();
      throw new UploadValidationError("Bank statement file is too large (10 MB maximum).", 413);
    }
    parts.push(chunk.value);
  }
  const bytes = Buffer.concat(parts);
  const body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return new Request(request.url, {
    method: "POST",
    headers: { "content-type": contentType },
    body,
  }).formData();
}

function recognizableSpreadsheet(buffer: Buffer): boolean {
  // Standard XLS compound-file header, or XLSX ZIP header.
  if (buffer.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) return true;
  if (buffer[0] === 0x50 && buffer[1] === 0x4b) return true;
  // Some banks export HTML or SpreadsheetML XML with a .xls extension.
  const beginning = buffer.subarray(0, 4096).toString("utf8").replace(/^\uFEFF/, "");
  return /<(?:\?xml\b|!doctype\b|html\b|table\b|workbook\b)/i.test(beginning);
}

type ParsedTransaction = {
  transaction_date: string;
  value_date: string | null;
  description_1: string | null;
  description_2: string | null;
  debit: number | null;
  credit: number | null;
  running_balance: number | null;
  raw_row: Record<string, unknown>;
  row_hash: string;
};

function cleanCell(value: unknown): string {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

function parseAmount(value: unknown): number | null {
  const text = cleanCell(value).replace(/,/g, "");
  if (!text) return null;

  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function parseDate(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }

  const text = cleanCell(value);
  if (!text) return null;

  const match = text.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
  if (!match) return null;

  const [, day, monthText, year] = match;

  const months: Record<string, string> = {
    jan: "01",
    feb: "02",
    mar: "03",
    apr: "04",
    may: "05",
    jun: "06",
    jul: "07",
    aug: "08",
    sep: "09",
    oct: "10",
    nov: "11",
    dec: "12",
  };

  const month = months[monthText.toLowerCase()];
  if (!month) return null;

  return `${year}-${month}-${day.padStart(2, "0")}`;
}

function getMonthStart(dateText: string): string {
  return `${dateText.slice(0, 7)}-01`;
}

function getNextMonthStart(dateText: string): string {
  const year = Number(dateText.slice(0, 4));
  const month = Number(dateText.slice(5, 7));

  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;

  return `${nextYear}-${String(nextMonth).padStart(2, "0")}-01`;
}

function hashText(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function extractAccountDetails(accountDetails: string) {
  const cleaned = cleanCell(accountDetails);
  const accountNumberMatch = cleaned.match(/\b\d{10}\b/);
  const currencyMatch = cleaned.match(/\b[A-Z]{3}\b$/);

  const account_number = accountNumberMatch?.[0] ?? null;
  const currency = currencyMatch?.[0] ?? "SGD";

  let account_name = cleaned;

  if (account_number) {
    account_name = account_name.replace(account_number, "");
  }

  const trailingCurrency = account_name.match(/\b[A-Z]{3}\b$/)?.[0];
  if (trailingCurrency === currency) {
    account_name = account_name.slice(0, -currency.length);
  }

  account_name = cleanCell(account_name);

  return {
    account_name,
    account_number,
    currency,
  };
}

function parseWorkbook(buffer: Buffer) {
  const workbook = XLSX.read(buffer, {
    type: "buffer",
    cellDates: false,
    sheetRows: MAX_WORKSHEET_ROWS + 1,
  });

  const firstSheetName = workbook.SheetNames[0];

  if (!firstSheetName) {
    throw new Error("No sheet found in uploaded file.");
  }

  const sheet = workbook.Sheets[firstSheetName];

  const rows = XLSX.utils.sheet_to_json(sheet, {
    header: 1,
    raw: false,
    defval: "",
  }) as unknown[][];

  if (rows.length > MAX_WORKSHEET_ROWS) throw new UploadValidationError("Statement exceeds the supported row limit.");
  const normalizedRows = rows.map((row) => row.map(cleanCell));

  const accountRow = normalizedRows.find((row) =>
    row.some((cell) => cell.toLowerCase().startsWith("account details")),
  );

  const statementRow = normalizedRows.find((row) =>
    row.some((cell) => cell.toLowerCase().startsWith("statement as at")),
  );

  const openingBalanceRow = normalizedRows.find((row) =>
    row.some((cell) => cell.toLowerCase().startsWith("opening balance")),
  );

  const ledgerBalanceRow = normalizedRows.find((row) =>
    row.some((cell) => cell.toLowerCase().startsWith("ledger balance")),
  );

  const availableBalanceRow = normalizedRows.find((row) =>
    row.some((cell) => cell.toLowerCase().startsWith("available balance")),
  );

  if (!accountRow || !statementRow) {
    throw new Error("Statement header not found.");
  }

  const accountDetails = accountRow[1] ?? "";
  const { account_name, account_number, currency } =
    extractAccountDetails(accountDetails);

  const statement_start_date = parseDate(statementRow[1]);
  const statement_end_date = parseDate(statementRow[3]);

  if (!statement_start_date || !statement_end_date) {
    throw new Error("Statement period not found.");
  }

  const requiredHeaders = [
    "date",
    "value date",
    "transaction description 1",
    "transaction description 2",
    "debit",
    "credit",
    "running balance",
  ];

  const headerRowIndex = normalizedRows.findIndex((row) => {
    const headers = row.map((cell) => cell.toLowerCase());
    return requiredHeaders.every((header) => headers.includes(header));
  });

  if (headerRowIndex === -1) {
    throw new UploadValidationError("Transaction header row not found.");
  }

  const headerRow = normalizedRows[headerRowIndex].map((cell) =>
    cell.toLowerCase(),
  );

  const dateIndex = headerRow.indexOf("date");
  const valueDateIndex = headerRow.indexOf("value date");
  const desc1Index = headerRow.indexOf("transaction description 1");
  const desc2Index = headerRow.indexOf("transaction description 2");
  const debitIndex = headerRow.indexOf("debit");
  const creditIndex = headerRow.indexOf("credit");
  const runningBalanceIndex = headerRow.indexOf("running balance");

  const transactions: ParsedTransaction[] = [];

  for (const row of normalizedRows.slice(headerRowIndex + 1)) {
    const transactionDate = parseDate(row[dateIndex]);

    if (!transactionDate) {
      continue;
    }

    const valueDate = parseDate(row[valueDateIndex]);
    const description1 = cleanCell(row[desc1Index]) || null;
    const description2 = cleanCell(row[desc2Index]) || null;
    const debit = parseAmount(row[debitIndex]);
    const credit = parseAmount(row[creditIndex]);
    const runningBalance = parseAmount(row[runningBalanceIndex]);

    const rawRow = {
      date: row[dateIndex],
      valueDate: row[valueDateIndex],
      description1,
      description2,
      debit,
      credit,
      runningBalance,
    };

    const rowHash = hashText(
      [
        account_number ?? "",
        statement_start_date,
        statement_end_date,
        transactionDate,
        valueDate ?? "",
        description1 ?? "",
        description2 ?? "",
        debit ?? "",
        credit ?? "",
        runningBalance ?? "",
      ].join("|"),
    );

    transactions.push({
      transaction_date: transactionDate,
      value_date: valueDate,
      description_1: description1,
      description_2: description2,
      debit,
      credit,
      running_balance: runningBalance,
      raw_row: rawRow,
      row_hash: rowHash,
    });
  }

  if (transactions.length === 0) {
    throw new Error("No transaction rows found.");
  }

  return {
    account_name,
    account_number,
    currency,
    statement_start_date,
    statement_end_date,
    opening_balance: parseAmount(openingBalanceRow?.[1]),
    ledger_balance: parseAmount(ledgerBalanceRow?.[1]),
    available_balance: parseAmount(availableBalanceRow?.[1]),
    printed_by: null,
    printed_on: null,
    transactions,
  };
}

export async function POST(request: Request) {
  const denied=await authorizeApiRequest(request,true);if(denied)return denied;

  try {
    const formData = await readLimitedFormData(request);
    const file = formData.get("file");

    if (!(file instanceof File)) {
      return NextResponse.json({ error: "No file uploaded." }, { status: 400 });
    }

    if (!/\.(xls|xlsx)$/i.test(file.name) || file.name.length > 255 || file.size === 0) {
      throw new UploadValidationError("Choose a valid .xls or .xlsx bank statement.");
    }
    if (file.size > MAX_FILE_BYTES) {
      throw new UploadValidationError("Bank statement file is too large (10 MB maximum).", 413);
    }
    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    if (!recognizableSpreadsheet(buffer)) {
      throw new UploadValidationError("Unrecognised spreadsheet format.");
    }
    const fileHash = hashText(buffer.toString("base64"));

    const parsed = parseWorkbook(buffer);

    if (!parsed.account_number) {
      return NextResponse.json(
        { error: "Account number not found in statement." },
        { status: 400 },
      );
    }

    const statementMonthStart = getMonthStart(parsed.statement_start_date);
    const nextMonthStart = getNextMonthStart(parsed.statement_start_date);

    const result = await sql.begin(async (tx) => {
      await tx`
        delete from bank_transactions
        where upload_id in (
          select id
          from bank_statement_uploads
          where account_number = ${parsed.account_number}
            and statement_start_date < ${nextMonthStart}
            and statement_end_date >= ${statementMonthStart}
        )
      `;

      await tx`
        delete from bank_statement_uploads
        where account_number = ${parsed.account_number}
          and statement_start_date < ${nextMonthStart}
          and statement_end_date >= ${statementMonthStart}
      `;

      const insertedUploads = await tx<{ id: number }[]>`
        insert into bank_statement_uploads (
          file_name,
          file_hash,
          account_name,
          account_number,
          currency,
          statement_start_date,
          statement_end_date,
          opening_balance,
          ledger_balance,
          available_balance,
          printed_by,
          printed_on
        )
        values (
          ${file.name},
          ${fileHash},
          ${parsed.account_name},
          ${parsed.account_number},
          ${parsed.currency},
          ${parsed.statement_start_date},
          ${parsed.statement_end_date},
          ${parsed.opening_balance},
          ${parsed.ledger_balance},
          ${parsed.available_balance},
          ${parsed.printed_by},
          ${parsed.printed_on}
        )
        returning id
      `;

      const uploadId = insertedUploads[0]?.id;

      if (!uploadId) {
        throw new Error("Failed to create bank statement upload.");
      }

      for (const transaction of parsed.transactions) {
        await tx`
          insert into bank_transactions (
            upload_id,
            transaction_date,
            value_date,
            description_1,
            description_2,
            debit,
            credit,
            running_balance,
            raw_row,
            row_hash
          )
          values (
            ${uploadId},
            ${transaction.transaction_date},
            ${transaction.value_date},
            ${transaction.description_1},
            ${transaction.description_2},
            ${transaction.debit},
            ${transaction.credit},
            ${transaction.running_balance},
            ${sql.json(transaction.raw_row as Parameters<typeof sql.json>[0])},
            ${transaction.row_hash}
          )
        `;
      }

      return {
        uploadId,
        transactionCount: parsed.transactions.length,
        accountNumber: parsed.account_number,
        statementStartDate: parsed.statement_start_date,
        statementEndDate: parsed.statement_end_date,
        replacedMonthStart: statementMonthStart,
        replacedMonthEndExclusive: nextMonthStart,
      };
    });

    return NextResponse.json({
      success: true,
      ...result,
    });
  } catch (error) {
    console.error("Bank statement upload failed:", error instanceof Error ? error.name : "Unknown error");

    return NextResponse.json(
      { error: error instanceof UploadValidationError
        ? error.message
        : "Bank statement could not be processed. Check the file format and contents." },
      { status: error instanceof UploadValidationError ? error.status : 400 },
    );
  }
}
