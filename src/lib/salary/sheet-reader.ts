import * as XLSX from "xlsx";
import { ACCOUNT_RE, accountText, clean, IFSC_RE, MONTHS, normalizeIfsc, tidyName } from "./core";

/**
 * Reads a staff or sub staff salary sheet. Handles the hand-made sheets, which often have
 * no header row at all (name, account, IFSC, salary, working days, days present, net), and
 * the cleaned-up sheets with headers. Ported from detect_columns/parse_people in salary_core.py.
 */

export class SalarySheetError extends Error {}

export type SheetRow = {
  sourceRow: number;
  name: string;
  branchLabel: string | null;
  accountNo: string;
  sheetIfsc: string;
  salary: number | null;
  workingDays: number | null;
  daysPresent: number | null;
  netPay: number;
  problems: string[];
};

export type SheetResult = {
  rows: SheetRow[];
  skipped: string[];
  sheetTotal: number | null;
  month: number | null;
  year: number | null;
  group: "STAFF" | "SUB_STAFF";
  amountColumns: { col: number; label: string }[];
  amountCol: number;
  notes: string[];
};

const AMOUNT_PRIORITY = [/to be paid/, /\bnet\b/, /\bamount\b/, /\bamt\b/];
const NOT_AMOUNT = /\bsl\b|s\.?no|sl\.?no|\bdays?\b|working|present/;
const OTHER_PAY_COLUMN = /hike|after|revised|final|round|arrear/;
const MONTH_RE = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/;

function toNumber(value: unknown): number | null {
  if (typeof value === "boolean" || value === null || value === undefined) return null;
  if (typeof value === "number") return value;
  const text = clean(value).replace(/,/g, "").replace(/₹/g, "");
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

const looksLikeAccount = (value: unknown) => ACCOUNT_RE.test(accountText(value));
const looksLikeIfsc = (value: unknown) => typeof value === "string" && IFSC_RE.test(normalizeIfsc(value));

type Grid = unknown[][];
type Cols = { name: number; account: number; ifsc: number; branch?: number };

function findHeaderRow(grid: Grid): { row: number; cols: Cols; headers: string[] } | null {
  for (let r = 0; r < Math.min(grid.length, 20); r++) {
    const found: Partial<Cols> = {};
    const headers = (grid[r] ?? []).map((v) => clean(v).toLowerCase());
    headers.forEach((text, c) => {
      if (!text) return;
      if (text.includes("debit account")) {
        throw new SalarySheetError("This looks like a bank upload file, not a salary sheet. Please choose the staff or sub staff salary sheet.");
      }
      if (text.includes("ifsc")) found.ifsc ??= c;
      else if (/account|a\/c|\bac\b|\bacc\b|\bacct\b/.test(text)) found.account ??= c;
      else if (/\bname\b/.test(text) && !text.includes("bank")) found.name ??= c;
      else if (/\bbranch\b/.test(text) && !text.includes("bank")) found.branch ??= c;
    });
    if (found.name !== undefined && found.account !== undefined && found.ifsc !== undefined) {
      return { row: r, cols: found as Cols, headers };
    }
  }
  return null;
}

function findColumnsByContent(grid: Grid): { start: number; cols: Cols } | null {
  const ifscHits = new Map<number, number>();
  const accountHits = new Map<number, number>();
  const textHits = new Map<number, number>();
  let start: number | null = null;
  const bump = (map: Map<number, number>, c: number) => map.set(c, (map.get(c) ?? 0) + 1);
  grid.forEach((row, r) =>
    (row ?? []).forEach((value, c) => {
      if (value === null || value === undefined || value === "") return;
      if (looksLikeIfsc(value)) {
        bump(ifscHits, c);
        start = start === null ? r : Math.min(start, r);
      } else if (looksLikeAccount(value)) {
        bump(accountHits, c);
        start = start === null ? r : Math.min(start, r);
      } else if (typeof value === "string" && /[A-Za-z]{2}/.test(value)) {
        bump(textHits, c);
      }
    })
  );
  if (!ifscHits.size || !accountHits.size || start === null) return null;
  const busiest = (map: Map<number, number>) => [...map.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
  const ifsc = busiest(ifscHits);
  const account = busiest(accountHits);
  const left = new Map([...textHits].filter(([c]) => c < account && c !== ifsc));
  if (!left.size) return null;
  return { start, cols: { name: busiest(left), account, ifsc } };
}

function columnName(c: number): string {
  return XLSX.utils.encode_col(c);
}

export function readSalarySheet(file: Buffer, fileName: string, chosenAmountCol?: number): SheetResult {
  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(file, { type: "buffer", cellDates: false });
  } catch {
    throw new SalarySheetError("This file could not be read as an Excel .xlsx file.");
  }
  const ws = wb.Sheets[wb.SheetNames[0]];
  const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: null, blankrows: true });

  const header = findHeaderRow(grid);
  const byContent = header ? null : findColumnsByContent(grid);
  if (!header && !byContent) {
    throw new SalarySheetError("Could not find the name, account number and IFSC columns in this sheet.");
  }
  const cols = header ? header.cols : byContent!.cols;
  const dataStart = header ? header.row + 1 : byContent!.start;
  const headers = header?.headers ?? [];
  const width = Math.max(...grid.map((row) => row?.length ?? 0));

  const amountColumns: { col: number; label: string }[] = [];
  let bestRank = AMOUNT_PRIORITY.length;
  let byHeader: number | null = null;
  let lastNumeric: number | null = null;
  const taken = new Set([cols.name, cols.account, cols.ifsc]);
  for (let c = cols.name + 1; c < width; c++) {
    if (taken.has(c)) continue;
    const head = headers[c] ?? "";
    if (NOT_AMOUNT.test(head)) continue;
    const numbers = grid
      .slice(dataStart)
      .filter((row) => clean(row?.[cols.account]))
      .map((row) => toNumber(row?.[c]))
      .filter((n): n is number => n !== null);
    if (!numbers.length) continue;
    const total = numbers.reduce((sum, n) => sum + n, 0);
    amountColumns.push({ col: c, label: `${head ? `${columnName(c)}: ${head}` : `Column ${columnName(c)}`} (total ₹${total.toLocaleString("en-IN")})` });
    lastNumeric = c;
    const rank = AMOUNT_PRIORITY.findIndex((pattern) => pattern.test(head));
    if (rank >= 0 && rank < bestRank) {
      bestRank = rank;
      byHeader = c;
    }
  }
  if (lastNumeric === null) throw new SalarySheetError("Could not find a salary amount column in this sheet.");
  const amountCol = chosenAmountCol ?? byHeader ?? lastNumeric;

  // Salary sheets keep salary, working days and days present just before the net salary.
  const salaryCol = headers.findIndex((h) => /salary|gross/.test(h) && !/net/.test(h));
  const workingCol = headers.findIndex((h) => /working/.test(h));
  const presentCol = headers.findIndex((h) => /present|attended/.test(h));
  const hasDaysBlock = amountCol - cols.ifsc >= 4;
  const salaryAt = salaryCol >= 0 ? salaryCol : hasDaysBlock ? amountCol - 3 : -1;
  const workingAt = workingCol >= 0 ? workingCol : hasDaysBlock ? amountCol - 2 : -1;
  const presentAt = presentCol >= 0 ? presentCol : hasDaysBlock ? amountCol - 1 : -1;

  const rows: SheetRow[] = [];
  const skipped: string[] = [];
  let sheetTotal: number | null = null;
  for (let r = dataStart; r < grid.length; r++) {
    const row = grid[r] ?? [];
    const rawName = clean(row[cols.name]);
    const accountNo = accountText(row[cols.account]);
    const sheetIfsc = clean(row[cols.ifsc]);
    const rawAmount = row[amountCol];
    const amount = toNumber(rawAmount);
    const hasBank = !!(accountNo || sheetIfsc);

    if ((!rawName && !hasBank) || (!hasBank && rawName.toLowerCase().includes("total"))) {
      if (amount !== null) sheetTotal = amount;
      continue;
    }
    if (!hasBank && amount === null) continue; // a section heading, not a person
    if (rawAmount !== null && rawAmount !== "" && amount === null) {
      rows.push({ sourceRow: r + 1, name: tidyName(rawName), branchLabel: null, accountNo, sheetIfsc, salary: null, workingDays: null, daysPresent: null, netPay: 0, problems: [`Amount is not a number: ${clean(rawAmount)}`] });
      continue;
    }
    if (amount === null || amount === 0) {
      skipped.push(tidyName(rawName));
      continue;
    }
    const problems: string[] = [];
    if (amount < 0) problems.push("Amount is negative");
    if (typeof row[cols.account] === "number" && accountNo.length > 15) problems.push("Excel may have changed the last digits of this long number: retype it as text");
    if (Math.round(amount) !== amount) problems.push(`Amount had paise (${amount}): rounded to the nearest rupee`);

    rows.push({
      sourceRow: r + 1,
      name: tidyName(rawName),
      branchLabel: cols.branch !== undefined ? clean(row[cols.branch]) || null : null,
      accountNo,
      sheetIfsc,
      salary: salaryAt >= 0 ? toNumber(row[salaryAt]) : null,
      workingDays: workingAt >= 0 ? toNumber(row[workingAt]) : null,
      daysPresent: presentAt >= 0 ? toNumber(row[presentAt]) : null,
      netPay: Math.round(amount),
      problems,
    });
  }

  const notes: string[] = [];
  for (const option of amountColumns) {
    if (option.col !== amountCol && OTHER_PAY_COLUMN.test(option.label.toLowerCase())) {
      notes.push(`This sheet also has column ${option.label}. Check the amount column is the one you pay.`);
    }
  }

  const texts = [fileName, ...grid.slice(0, 6).flatMap((row) => (row ?? []).filter((v): v is string => typeof v === "string"))];
  let month: number | null = null;
  let year: number | null = null;
  for (const text of texts) {
    const lower = text.toLowerCase();
    if (month === null) {
      const m = lower.match(MONTH_RE);
      if (m) month = MONTHS.indexOf(m[1].slice(0, 3)) + 1;
    }
    if (year === null) {
      const y = lower.match(/20\d\d/);
      if (y) year = Number(y[0]);
    }
  }
  const group = texts.slice(0, 7).some((text) => /sub\s*-?\s*staff|substaff/i.test(text)) ? "SUB_STAFF" : "STAFF";

  return { rows, skipped, sheetTotal, month, year, group, amountColumns, amountCol, notes };
}

/** References and account/IFSC pairs from a bank file made before this module existed. */
export function readEarlierBankFile(file: Buffer): { references: { reference: string; accountNo: string | null; ifsc: string | null }[]; isBankFile: boolean } {
  const wb = XLSX.read(file, { type: "buffer", cellDates: false });
  const references: { reference: string; accountNo: string | null; ifsc: string | null }[] = [];
  let isBankFile = false;
  for (const sheetName of wb.SheetNames) {
    const grid = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sheetName], { header: 1, raw: true, defval: null });
    const headerAt = grid.findIndex((row) => (row ?? []).some((v) => clean(v).toLowerCase().includes("customer reference")));
    if (headerAt < 0) continue;
    isBankFile = true;
    const heads = (grid[headerAt] ?? []).map((v) => clean(v).toLowerCase());
    const refCol = heads.findIndex((h) => h.includes("customer reference"));
    const accCol = heads.findIndex((h) => h.includes("beneficiary account"));
    const ifscCol = heads.findIndex((h) => h.includes("ifsc"));
    for (const row of grid.slice(headerAt + 1)) {
      const reference = clean(row?.[refCol]).toUpperCase();
      if (!reference) continue;
      const accountNo = accCol >= 0 ? accountText(row?.[accCol]) || null : null;
      const code = ifscCol >= 0 ? normalizeIfsc(row?.[ifscCol]) : "";
      references.push({ reference, accountNo, ifsc: IFSC_RE.test(code) ? code : null });
    }
  }
  return { references, isBankFile };
}
