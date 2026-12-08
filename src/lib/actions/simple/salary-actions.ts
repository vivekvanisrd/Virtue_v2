"use server";

/**
 * /simple/salaries: staff details, monthly salary sheets, owner approval and the Axis /
 * other-bank upload files. Separate from /simple/payroll, which runs the biometric-linked
 * engine: this module follows how the school actually pays, with days present, arrears and
 * advance recovery typed by hand.
 *
 * Uses prismaBypass with an explicit schoolId on every query, because the accountant works
 * across all branches and the tenancy extension jails every non-owner role to one branch.
 * Every action checks the role first; the school always comes from the session.
 */

import { prismaBypass as prisma } from "@/lib/prisma";
import { requireIdentity, toNumber } from "./shared";
import {
  ACCOUNT_RE,
  accountText,
  clean,
  computeEarned,
  computeNetPay,
  DEFAULT_WORKING_DAYS,
  findDuplicates,
  GROUP_LABELS,
  IFSC_RE,
  isAxis,
  MONTH_NAMES,
  nextReferences,
  normalizeIfsc,
  outputFileNames,
  payVia,
  referencePrefix,
  reviewRows,
  tidyName,
  type IfscLookup,
  type RowReview,
  type StaffGroup,
} from "@/lib/salary/core";
import { readEarlierBankFile, readSalaryWorkbook, SalarySheetError, type SheetRow } from "@/lib/salary/sheet-reader";
import { buildSalaryWorkbook, type WorkbookLine } from "@/lib/salary/salary-workbook";
import { writeAxisFile, writeOtherBanksFile, type BankRow } from "@/lib/salary/bank-files";

// Principals, vice principals and fee collectors enter salaries too; only owners approve.
const ENTRY_ROLES = new Set(["OWNER", "DEVELOPER", "PLATFORM_ADMIN", "ACCOUNTANT", "PRINCIPAL", "VICE_PRINCIPAL", "FEE_COLLECTOR"]);
const APPROVER_ROLES = new Set(["OWNER", "DEVELOPER", "PLATFORM_ADMIN"]);
const DEBIT_SETTING_KEY = "simple_salary_debit_account";
const IFSC_LOOKUP_URL = "https://ifsc.razorpay.com/";
const IFSC_RECHECK_DAYS = 30;

type Fail = { success: false; error: string };
const fail = (error: unknown, fallback: string): Fail => ({ success: false, error: error instanceof Error && error.message ? error.message : fallback });

async function requireEntry() {
  const identity = await requireIdentity();
  if (!ENTRY_ROLES.has(identity.role)) throw new Error("Only the Owner, Principals, Vice Principals, Fee Collectors or the Accountant can open salaries.");
  if (!identity.schoolId || identity.schoolId === "PLATFORM") throw new Error("Choose a school first.");
  return identity;
}

async function requireApprover() {
  const identity = await requireEntry();
  if (!APPROVER_ROLES.has(identity.role)) throw new Error("Only the Owner can do this.");
  return identity;
}

const who = (identity: { name?: string; email?: string; role: string }) => identity.name || identity.email || identity.role;

function asGroup(value: unknown): StaffGroup {
  return value === "SUB_STAFF" ? "SUB_STAFF" : "STAFF";
}

function todayIst(): string {
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

/* ---------- Page start ---------- */

export async function getSalaryStart() {
  try {
    const identity = await requireEntry();
    const [branches, debit, referenceCount] = await Promise.all([
      prisma.branch.findMany({
        where: { schoolId: identity.schoolId, NOT: { status: { equals: "Inactive", mode: "insensitive" } } },
        select: { name: true },
        orderBy: { name: "asc" },
      }),
      prisma.globalSetting.findUnique({ where: { schoolId_key: { schoolId: identity.schoolId, key: DEBIT_SETTING_KEY } } }),
      prisma.salaryBankReference.count({ where: { schoolId: identity.schoolId } }),
    ]);
    return {
      success: true as const,
      data: {
        canApprove: APPROVER_ROLES.has(identity.role),
        branches: branches.map((b: { name: string }) => b.name),
        debitAccount: debit?.value ?? "",
        referenceCount,
        today: todayIst(),
      },
    };
  } catch (error) {
    return fail(error, "Could not open salaries.");
  }
}

/* ---------- Staff details ---------- */

export type EmployeeInput = {
  id?: string;
  staffGroup: StaffGroup;
  branchLabel?: string | null;
  name: string;
  designation?: string | null;
  monthlySalary: number;
  accountNo?: string | null;
  ifsc?: string | null;
};

function mapEmployee(e: any) {
  return {
    id: e.id as string,
    staffGroup: asGroup(e.staffGroup),
    branchLabel: (e.branchLabel as string | null) ?? "",
    name: e.name as string,
    designation: (e.designation as string | null) ?? "",
    monthlySalary: toNumber(e.monthlySalary),
    accountNo: (e.accountNo as string | null) ?? "",
    ifsc: (e.ifsc as string | null) ?? "",
    bankName: (e.bankName as string | null) ?? "",
    active: String(e.status).toUpperCase() === "ACTIVE",
  };
}

export async function listSalaryEmployees() {
  try {
    const identity = await requireEntry();
    const rows = await prisma.salaryEmployee.findMany({ where: { schoolId: identity.schoolId }, orderBy: [{ staffGroup: "asc" }, { name: "asc" }] });
    return { success: true as const, data: (rows as any[]).map(mapEmployee) };
  } catch (error) {
    return fail(error, "Could not load staff details.");
  }
}

export async function saveSalaryEmployee(input: EmployeeInput) {
  try {
    const identity = await requireEntry();
    const name = tidyName(input.name);
    const accountNo = accountText(input.accountNo);
    const ifsc = normalizeIfsc(input.ifsc);
    const monthlySalary = Number(input.monthlySalary);
    if (!name) return { success: false as const, error: "Enter the name." };
    if (!Number.isFinite(monthlySalary) || monthlySalary < 0) return { success: false as const, error: "Enter a correct salary." };
    if (accountNo && !ACCOUNT_RE.test(accountNo)) return { success: false as const, error: "Account number must be 9 to 18 digits." };
    if (ifsc && !IFSC_RE.test(ifsc)) return { success: false as const, error: "IFSC format is wrong: it needs 4 letters, a zero, then 6 letters or digits." };

    const lookup = ifsc ? await lookupIfscCodes([ifsc]) : new Map<string, IfscLookup>();
    const found = ifsc ? lookup.get(ifsc) : undefined;
    const data = {
      staffGroup: asGroup(input.staffGroup),
      branchLabel: clean(input.branchLabel) || null,
      name,
      designation: clean(input.designation) || null,
      monthlySalary,
      accountNo: accountNo || null,
      ifsc: ifsc || null,
      bankName: found?.found ? bankLabel(found) : null,
      updatedBy: who(identity),
    };
    if (input.id) {
      const existing = await prisma.salaryEmployee.findFirst({ where: { id: input.id, schoolId: identity.schoolId } });
      if (!existing) return { success: false as const, error: "This staff member was not found." };
      await prisma.salaryEmployee.update({ where: { id: input.id }, data: { ...data, ifscApproved: existing.ifsc === ifsc ? existing.ifscApproved : false } });
    } else {
      await prisma.salaryEmployee.create({ data: { ...data, schoolId: identity.schoolId } });
    }
    const warning = found && !found.found ? `Saved, but ${ifsc} was not found in the online IFSC list. Please check it.` : undefined;
    return { success: true as const, warning };
  } catch (error) {
    return fail(error, "Could not save the staff details.");
  }
}

/** Staff who leave stay in the records of earlier months; they just stop appearing in new ones. */
export async function setSalaryEmployeeActive(id: string, active: boolean) {
  try {
    const identity = await requireEntry();
    const result = await prisma.salaryEmployee.updateMany({
      where: { id, schoolId: identity.schoolId },
      data: { status: active ? "ACTIVE" : "INACTIVE", updatedBy: who(identity) },
    });
    if (!result.count) return { success: false as const, error: "This staff member was not found." };
    return { success: true as const };
  } catch (error) {
    return fail(error, "Could not change this staff member.");
  }
}

/* ---------- IFSC list ---------- */

function bankLabel(row: IfscLookup): string | null {
  return [row.bankName, row.branch].filter(Boolean).join(", ") || null;
}

/** Sends only the IFSC code. A code that could not be checked is left out of the result. */
async function fetchIfsc(code: string): Promise<IfscLookup | null> {
  try {
    const response = await fetch(IFSC_LOOKUP_URL + encodeURIComponent(code), { signal: AbortSignal.timeout(8000), cache: "no-store" });
    if (response.status === 404) return { found: false };
    if (!response.ok) return null;
    const info = await response.json();
    return { found: true, bankName: info.BANK ?? null, branch: info.BRANCH ?? null };
  } catch {
    return null;
  }
}

async function lookupIfscCodes(codes: string[], fetchMissing = true): Promise<Map<string, IfscLookup>> {
  const wanted = [...new Set(codes.filter((code) => IFSC_RE.test(code)))];
  const result = new Map<string, IfscLookup>();
  if (!wanted.length) return result;
  const cached = await prisma.salaryIfscCode.findMany({ where: { code: { in: wanted } } });
  const fresh = Date.now() - IFSC_RECHECK_DAYS * 86400000;
  for (const row of cached) {
    if (!fetchMissing || row.checkedAt.getTime() > fresh) result.set(row.code, { found: row.found, bankName: row.bankName, branch: row.branch });
  }
  if (!fetchMissing) return result;

  const queue = wanted.filter((code) => !result.has(code));
  await Promise.all(
    Array.from({ length: Math.min(6, queue.length) }, async () => {
      for (let code = queue.shift(); code; code = queue.shift()) {
        const found = await fetchIfsc(code);
        if (!found) continue;
        result.set(code, found);
        const data = { found: found.found, bankName: found.bankName ?? null, branch: found.branch ?? null, checkedAt: new Date() };
        await prisma.salaryIfscCode.upsert({ where: { code }, create: { code, ...data }, update: data });
      }
    })
  );
  return result;
}

async function earlierIfscByAccount(schoolId: string, accounts: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(accounts.filter(Boolean))];
  if (!unique.length) return new Map();
  const rows = await prisma.salaryBankReference.findMany({
    where: { schoolId, accountNo: { in: unique }, ifsc: { not: null } },
    orderBy: { createdAt: "asc" },
    select: { accountNo: true, ifsc: true },
  });
  return new Map<string, string>(rows.map((r: { accountNo: string; ifsc: string }) => [r.accountNo, r.ifsc]));
}

/* ---------- A month's sheet ---------- */

function entryForReview(e: any) {
  return {
    id: e.id as string,
    name: e.name as string,
    accountNo: (e.accountNo as string | null) ?? null,
    ifsc: (e.ifsc as string | null) ?? null,
    sheetIfsc: (e.sheetIfsc as string | null) ?? null,
    ifscApproved: !!e.ifscApproved,
    workingDays: toNumber(e.workingDays),
    daysPresent: toNumber(e.daysPresent),
    netPay: toNumber(e.netPay),
    onBehalfOf: (e.onBehalfOf as string | null) ?? null,
  };
}

async function reviewEntries(schoolId: string, entries: any[], fetchOnline: boolean): Promise<Map<string, RowReview>> {
  const rows = entries.map(entryForReview);
  const [online, earlier] = await Promise.all([
    lookupIfscCodes(rows.map((r) => normalizeIfsc(r.ifsc)), fetchOnline),
    earlierIfscByAccount(schoolId, rows.map((r) => r.accountNo ?? "")),
  ]);
  return reviewRows(rows, online, earlier);
}

/**
 * runNo 1 is the month's main salary. Each further upload can be its own run, with its own
 * lines, approval and Axis / other bank files, so a later file never mixes with an earlier one.
 * runNo 0 asks applySalarySheet for a new run.
 */
export type MonthKey = { year: number; month: number; staffGroup: StaffGroup; runNo?: number };
const runOf = (key: MonthKey) => (key.runNo && key.runNo > 0 ? Math.floor(key.runNo) : 1);
const runName = (group: StaffGroup, runNo: number) => `${GROUP_LABELS[group]}${runNo > 1 ? ` run ${runNo}` : ""}`;

async function loadMonthView(schoolId: string, key: MonthKey, fetchOnline = false) {
  const month = await prisma.salaryMonth.findUnique({
    where: { schoolId_year_month_staffGroup_runNo: { schoolId, year: key.year, month: key.month, staffGroup: key.staffGroup, runNo: runOf(key) } },
    include: { entries: { orderBy: { lineNo: "asc" } } },
  });
  if (!month) return null;
  // Lines in every other run of this month, in both groups: paying one of them again is a duplicate.
  const [review, otherLines, runs] = await Promise.all([
    reviewEntries(schoolId, month.entries, fetchOnline),
    prisma.salaryEntry.findMany({
      where: { schoolId, month: { schoolId, year: key.year, month: key.month, NOT: { id: month.id } } },
      select: { name: true, accountNo: true, netPay: true, month: { select: { staffGroup: true, runNo: true } } },
    }),
    listRuns(schoolId, key.year, key.month, key.staffGroup),
  ]);
  const duplicates = findDuplicates(
    (month.entries as any[]).map((e: any) => ({ name: e.name, accountNo: e.accountNo, where: `${e.name} (₹${toNumber(e.netPay).toLocaleString("en-IN")})` })),
    (otherLines as any[]).map((e: any) => ({
      name: e.name,
      accountNo: e.accountNo,
      where: `${runName(asGroup(e.month.staffGroup), e.month.runNo)}: ${e.name} (₹${toNumber(e.netPay).toLocaleString("en-IN")})`,
    }))
  );
  const entries = (month.entries as any[]).map((e: any, index: number) => {
    const check = review.get(e.id);
    const salary = toNumber(e.salary);
    const workingDays = toNumber(e.workingDays);
    const daysPresent = toNumber(e.daysPresent);
    return {
      id: e.id as string,
      employeeId: (e.employeeId as string | null) ?? null,
      lineNo: e.lineNo as number,
      name: e.name as string,
      branchLabel: (e.branchLabel as string | null) ?? "",
      accountNo: (e.accountNo as string | null) ?? "",
      ifsc: (e.ifsc as string | null) ?? "",
      sheetIfsc: (e.sheetIfsc as string | null) ?? "",
      bankName: (e.bankName as string | null) ?? "",
      salary,
      workingDays,
      daysPresent,
      earned: computeEarned(salary, workingDays, daysPresent),
      arrears: toNumber(e.arrears),
      advanceRecovery: toNumber(e.advanceRecovery),
      recoveryAmount: toNumber(e.recoveryAmount),
      netPay: toNumber(e.netPay),
      onBehalfOf: (e.onBehalfOf as string | null) ?? "",
      note: (e.note as string | null) ?? "",
      duplicate: duplicates[index],
      errors: check?.errors ?? [],
      warnings: check?.warnings ?? [],
      suggestion: check?.suggestion ?? "",
    };
  });
  const bankFiles = await prisma.salaryBankFile.findMany({
    where: { schoolId, salaryMonthId: month.id },
    orderBy: { createdAt: "desc" },
    select: { id: true, kind: true, fileName: true, payDate: true, rowCount: true, total: true, firstReference: true, lastReference: true, createdBy: true, createdAt: true },
  });
  return {
    id: month.id as string,
    year: month.year as number,
    month: month.month as number,
    staffGroup: asGroup(month.staffGroup),
    runNo: month.runNo as number,
    runLabel: (month.runLabel as string | null) ?? "",
    runs,
    status: month.status as "DRAFT" | "SUBMITTED" | "APPROVED",
    workingDays: toNumber(month.workingDays),
    submittedBy: month.submittedBy as string | null,
    submittedAt: month.submittedAt ? month.submittedAt.toISOString() : null,
    approvedBy: month.approvedBy as string | null,
    approvedAt: month.approvedAt ? month.approvedAt.toISOString() : null,
    unlockReason: month.unlockReason as string | null,
    unlockedBy: (month.unlockedBy as string | null) ?? null,
    entries,
    bankFiles: (bankFiles as any[]).map((f: any) => ({
      id: f.id as string,
      kind: f.kind as string,
      fileName: f.fileName as string,
      payDate: f.payDate as string,
      rowCount: f.rowCount as number,
      total: toNumber(f.total),
      firstReference: f.firstReference as string,
      lastReference: f.lastReference as string,
      createdBy: f.createdBy as string | null,
      createdAt: f.createdAt.toISOString() as string,
    })),
  };
}

type RunSummary = { runNo: number; label: string; status: "DRAFT" | "SUBMITTED" | "APPROVED"; lines: number; total: number; bankFiles: number };

async function listRuns(schoolId: string, year: number, month: number, staffGroup: StaffGroup): Promise<RunSummary[]> {
  const runs = await prisma.salaryMonth.findMany({
    where: { schoolId, year, month, staffGroup },
    orderBy: { runNo: "asc" },
    select: { runNo: true, runLabel: true, status: true, entries: { select: { netPay: true } }, _count: { select: { bankFiles: true } } },
  });
  return (runs as any[]).map((r: any) => ({
    runNo: r.runNo,
    label: r.runLabel || (r.runNo === 1 ? "Main salary" : `Run ${r.runNo}`),
    status: r.status,
    lines: r.entries.length,
    total: r.entries.reduce((sum: number, e: any) => sum + toNumber(e.netPay), 0),
    bankFiles: r._count.bankFiles,
  }));
}

/** Every run of a month in both groups, with their lines, so a new upload can be checked against what is already there. */
export async function getSalaryMonthRuns(year: number, month: number) {
  try {
    const identity = await requireEntry();
    const [staff, sub, lines] = await Promise.all([
      listRuns(identity.schoolId, year, month, "STAFF"),
      listRuns(identity.schoolId, year, month, "SUB_STAFF"),
      prisma.salaryEntry.findMany({
        where: { schoolId: identity.schoolId, month: { schoolId: identity.schoolId, year, month } },
        select: { name: true, accountNo: true, netPay: true, month: { select: { staffGroup: true, runNo: true } } },
      }),
    ]);
    return {
      success: true as const,
      data: {
        runs: { STAFF: staff, SUB_STAFF: sub } as Record<StaffGroup, RunSummary[]>,
        lines: (lines as any[]).map((e: any) => ({ group: asGroup(e.month.staffGroup), runNo: e.month.runNo as number, name: e.name as string, accountNo: (e.accountNo as string | null) ?? "", netPay: toNumber(e.netPay) })),
      },
    };
  } catch (error) {
    return fail(error, "Could not load this month's runs.");
  }
}

export async function getSalaryMonth(key: MonthKey) {
  try {
    const identity = await requireEntry();
    return { success: true as const, data: await loadMonthView(identity.schoolId, key) };
  } catch (error) {
    return fail(error, "Could not load this month.");
  }
}

/** Starts a month from the active staff list, everyone at full days until the accountant types otherwise. */
export async function startSalaryMonth(key: MonthKey, workingDays: number) {
  try {
    const identity = await requireEntry();
    const days = Number(workingDays) > 0 ? Number(workingDays) : DEFAULT_WORKING_DAYS;
    const employees = await prisma.salaryEmployee.findMany({
      where: { schoolId: identity.schoolId, staffGroup: key.staffGroup, status: { equals: "ACTIVE", mode: "insensitive" } },
      orderBy: { name: "asc" },
    });
    if (!employees.length) {
      return { success: false as const, error: `No ${GROUP_LABELS[key.staffGroup].toLowerCase()} details yet. Add them under Staff details, or load last month's salary sheet.` };
    }
    await prisma.salaryMonth.create({
      data: {
        schoolId: identity.schoolId,
        year: key.year,
        month: key.month,
        staffGroup: key.staffGroup,
        runNo: runOf(key),
        workingDays: days,
        createdBy: who(identity),
        entries: {
          create: employees.map((e: any, i: number) => ({
            schoolId: identity.schoolId,
            employeeId: e.id,
            lineNo: i + 1,
            name: e.name,
            branchLabel: e.branchLabel,
            accountNo: e.accountNo,
            ifsc: e.ifsc,
            ifscApproved: e.ifscApproved,
            bankName: e.bankName,
            salary: e.monthlySalary,
            workingDays: days,
            daysPresent: days,
            netPay: computeNetPay({ salary: toNumber(e.monthlySalary), workingDays: days, daysPresent: days, arrears: 0, advanceRecovery: 0 }),
          })),
        },
      },
    });
    const started = await prisma.salaryMonth.findUnique({ where: { schoolId_year_month_staffGroup_runNo: { schoolId: identity.schoolId, year: key.year, month: key.month, staffGroup: key.staffGroup, runNo: runOf(key) } }, select: { id: true } });
    if (started) await applyRecoveries(identity.schoolId, started.id, who(identity));
    return { success: true as const, data: await loadMonthView(identity.schoolId, key, true) };
  } catch (error) {
    return fail(error, "Could not start this month.");
  }
}

async function loadEditableMonth(schoolId: string, monthId: string) {
  const month = await prisma.salaryMonth.findFirst({ where: { id: monthId, schoolId } });
  if (!month) throw new Error("This month was not found.");
  if (month.status === "APPROVED") throw new Error("This month is approved and locked. The Owner must unlock it first.");
  return month;
}

const monthKeyOf = (month: any): MonthKey => ({ year: month.year, month: month.month, staffGroup: asGroup(month.staffGroup), runNo: month.runNo });

export type EntryEdit = {
  id: string;
  name: string;
  branchLabel: string;
  accountNo: string;
  ifsc: string;
  salary: number;
  workingDays: number;
  daysPresent: number;
  arrears: number;
  advanceRecovery: number;
  onBehalfOf: string;
  note: string;
};

const FIELD_LABELS: Record<string, string> = {
  name: "Name",
  branchLabel: "Branch",
  accountNo: "Account",
  ifsc: "IFSC",
  salary: "Salary",
  workingDays: "Working days",
  daysPresent: "Days present",
  arrears: "Arrears",
  advanceRecovery: "Advance recovery",
  onBehalfOf: "On behalf of",
  note: "Reason",
};
/** Money changes need a reason. Days are the accountant's normal monthly work and are only logged. */
const NOTE_REQUIRED_FIELDS = new Set(["salary", "arrears", "advanceRecovery"]);

export async function saveSalaryEntries(monthId: string, edits: EntryEdit[]) {
  try {
    const identity = await requireEntry();
    const month = await loadEditableMonth(identity.schoolId, monthId);
    const existing = await prisma.salaryEntry.findMany({ where: { schoolId: identity.schoolId, salaryMonthId: monthId, id: { in: edits.map((e) => e.id) } } });
    const byId = new Map<string, any>(existing.map((e: any) => [e.id, e]));
    const changes: any[] = [];
    const writes: any[] = [];
    const lookups = await lookupIfscCodes(edits.map((e) => normalizeIfsc(e.ifsc)));

    for (const edit of edits) {
      const current = byId.get(edit.id);
      if (!current) return { success: false as const, error: "A line was not found. Reload the page and try again." };
      const next = {
        name: tidyName(edit.name),
        branchLabel: clean(edit.branchLabel) || null,
        accountNo: accountText(edit.accountNo) || null,
        ifsc: normalizeIfsc(edit.ifsc) || null,
        salary: Number(edit.salary),
        workingDays: Number(edit.workingDays),
        daysPresent: Number(edit.daysPresent),
        arrears: Number(edit.arrears),
        advanceRecovery: Number(edit.advanceRecovery),
        onBehalfOf: clean(edit.onBehalfOf) || null,
        note: clean(edit.note) || null,
      };
      for (const field of ["salary", "workingDays", "daysPresent", "arrears", "advanceRecovery"] as const) {
        if (!Number.isFinite(next[field]) || next[field] < 0) {
          return { success: false as const, error: `${next.name || "A line"}: ${FIELD_LABELS[field]} must be a number, 0 or more.` };
        }
      }

      const changedFields = Object.keys(next).filter((field) => {
        const before = current[field];
        const after = (next as any)[field];
        return typeof after === "number" ? toNumber(before) !== after : (before ?? null) !== after;
      });
      if (!changedFields.length) continue;
      if (changedFields.some((f) => NOTE_REQUIRED_FIELDS.has(f)) && !next.note) {
        return { success: false as const, error: `${next.name}: please write a short reason saying why the salary, arrears or advance recovery changed.` };
      }

      const ifscChanged = changedFields.includes("ifsc");
      const lookup = next.ifsc ? lookups.get(next.ifsc) : undefined;
      for (const field of changedFields) {
        changes.push({
          schoolId: identity.schoolId,
          salaryMonthId: monthId,
          personName: next.name,
          field: FIELD_LABELS[field],
          oldValue: current[field] === null || current[field] === undefined ? null : String(current[field]),
          newValue: (next as any)[field] === null ? null : String((next as any)[field]),
          note: next.note,
          changedBy: who(identity),
        });
      }
      writes.push(
        prisma.salaryEntry.update({
          where: { id: edit.id },
          data: {
            ...next,
            netPay: computeNetPay(next),
            ...(toNumber(current.recoveryAmount) > next.advanceRecovery ? { recoveryAmount: next.advanceRecovery } : {}),
            ...(ifscChanged ? { ifscApproved: false, bankName: lookup?.found ? bankLabel(lookup) : null } : {}),
          },
        })
      );
      // Corrected bank details and names carry forward; a month's salary change stays in that month.
      if (current.employeeId && (ifscChanged || changedFields.includes("accountNo") || changedFields.includes("name") || changedFields.includes("branchLabel"))) {
        writes.push(
          prisma.salaryEmployee.update({
            where: { id: current.employeeId },
            data: {
              name: next.name,
              branchLabel: next.branchLabel,
              accountNo: next.accountNo,
              ifsc: next.ifsc,
              updatedBy: who(identity),
              ...(ifscChanged ? { ifscApproved: false, bankName: lookup?.found ? bankLabel(lookup) : null } : {}),
            },
          })
        );
      }
    }

    if (changes.length) writes.push(prisma.salaryChange.createMany({ data: changes }));
    await prisma.$transaction(writes);
    return { success: true as const, data: await loadMonthView(identity.schoolId, monthKeyOf(month)) };
  } catch (error) {
    return fail(error, "Could not save the changes.");
  }
}

/** Changes the month's working days. Anyone at full days stays at full days. */
export async function setSalaryMonthWorkingDays(monthId: string, workingDays: number) {
  try {
    const identity = await requireEntry();
    const month = await loadEditableMonth(identity.schoolId, monthId);
    const days = Number(workingDays);
    if (!(days > 0) || days > 62) return { success: false as const, error: "Enter working days between 1 and 62." };
    const entries = await prisma.salaryEntry.findMany({ where: { schoolId: identity.schoolId, salaryMonthId: monthId } });
    await prisma.$transaction([
      prisma.salaryMonth.update({ where: { id: monthId }, data: { workingDays: days } }),
      ...entries.map((e: any) => {
        const oldWorking = toNumber(e.workingDays);
        const daysPresent = toNumber(e.daysPresent) === oldWorking ? days : toNumber(e.daysPresent);
        return prisma.salaryEntry.update({
          where: { id: e.id },
          data: { workingDays: days, daysPresent, netPay: computeNetPay({ salary: toNumber(e.salary), workingDays: days, daysPresent, arrears: toNumber(e.arrears), advanceRecovery: toNumber(e.advanceRecovery) }) },
        });
      }),
      prisma.salaryChange.create({
        data: { schoolId: identity.schoolId, salaryMonthId: monthId, field: "Working days for everyone", oldValue: String(month.workingDays), newValue: String(days), changedBy: who(identity) },
      }),
    ]);
    return { success: true as const, data: await loadMonthView(identity.schoolId, monthKeyOf(month)) };
  } catch (error) {
    return fail(error, "Could not change the working days.");
  }
}

/** Adds a line: a second salary for someone already on the sheet, or a person from the staff list. */
export async function addSalaryLine(monthId: string, input: { employeeId?: string; copyFromEntryId?: string; note: string }) {
  try {
    const identity = await requireEntry();
    const month = await loadEditableMonth(identity.schoolId, monthId);
    const source: any = input.copyFromEntryId
      ? await prisma.salaryEntry.findFirst({ where: { id: input.copyFromEntryId, schoolId: identity.schoolId, salaryMonthId: monthId } })
      : await prisma.salaryEmployee.findFirst({ where: { id: input.employeeId, schoolId: identity.schoolId } });
    if (!source) return { success: false as const, error: "That person was not found." };
    const note = clean(input.note);
    if (!note) return { success: false as const, error: "Please write a short note for this extra line." };

    const last = await prisma.salaryEntry.aggregate({ where: { schoolId: identity.schoolId, salaryMonthId: monthId }, _max: { lineNo: true } });
    const days = toNumber(month.workingDays);
    const salary = input.copyFromEntryId ? 0 : toNumber(source.monthlySalary);
    await prisma.$transaction([
      prisma.salaryEntry.create({
        data: {
          schoolId: identity.schoolId,
          salaryMonthId: monthId,
          employeeId: input.copyFromEntryId ? source.employeeId : source.id,
          lineNo: (last._max.lineNo ?? 0) + 1,
          name: source.name,
          branchLabel: source.branchLabel,
          accountNo: source.accountNo,
          ifsc: source.ifsc,
          ifscApproved: source.ifscApproved,
          bankName: source.bankName,
          salary,
          workingDays: days,
          daysPresent: days,
          netPay: computeNetPay({ salary, workingDays: days, daysPresent: days, arrears: 0, advanceRecovery: 0 }),
          note,
        },
      }),
      prisma.salaryChange.create({ data: { schoolId: identity.schoolId, salaryMonthId: monthId, personName: source.name, field: "Line added", note, changedBy: who(identity) } }),
    ]);
    return { success: true as const, data: await loadMonthView(identity.schoolId, monthKeyOf(month)) };
  } catch (error) {
    return fail(error, "Could not add the line.");
  }
}

export async function removeSalaryLine(monthId: string, entryId: string, note: string) {
  try {
    const identity = await requireEntry();
    const month = await loadEditableMonth(identity.schoolId, monthId);
    const entry = await prisma.salaryEntry.findFirst({ where: { id: entryId, schoolId: identity.schoolId, salaryMonthId: monthId } });
    if (!entry) return { success: false as const, error: "This line was not found." };
    if (!clean(note)) return { success: false as const, error: "Please write why this line is removed." };
    await prisma.$transaction([
      prisma.salaryEntry.delete({ where: { id: entryId } }),
      prisma.salaryChange.create({
        data: { schoolId: identity.schoolId, salaryMonthId: monthId, personName: entry.name, field: "Line removed", oldValue: `₹${toNumber(entry.netPay)}`, note: clean(note), changedBy: who(identity) },
      }),
    ]);
    return { success: true as const, data: await loadMonthView(identity.schoolId, monthKeyOf(month)) };
  } catch (error) {
    return fail(error, "Could not remove the line.");
  }
}

export async function checkSalaryMonthIfsc(key: MonthKey) {
  try {
    const identity = await requireEntry();
    const month = await prisma.salaryMonth.findUnique({
      where: { schoolId_year_month_staffGroup_runNo: { schoolId: identity.schoolId, year: key.year, month: key.month, staffGroup: key.staffGroup, runNo: runOf(key) } },
      include: { entries: true },
    });
    if (!month) return { success: false as const, error: "This month has not been started." };
    const online = await lookupIfscCodes(month.entries.map((e: any) => normalizeIfsc(e.ifsc)));
    const updates = month.entries
      .map((e: any) => ({ id: e.id, current: e.bankName, found: online.get(normalizeIfsc(e.ifsc)) }))
      .filter((u: any) => u.found?.found && bankLabel(u.found) !== u.current)
      .map((u: any) => prisma.salaryEntry.update({ where: { id: u.id }, data: { bankName: bankLabel(u.found) } }));
    if (updates.length) await prisma.$transaction(updates);
    return { success: true as const, data: await loadMonthView(identity.schoolId, key) };
  } catch (error) {
    return fail(error, "Could not check the IFSC codes.");
  }
}

/** A person confirming a correct code overrides the checks, as in the desktop tool, and is logged. */
export async function approveSalaryIfsc(monthId: string, entryId: string, code: string) {
  try {
    const identity = await requireEntry();
    const month = await loadEditableMonth(identity.schoolId, monthId);
    const entry = await prisma.salaryEntry.findFirst({ where: { id: entryId, schoolId: identity.schoolId, salaryMonthId: monthId } });
    if (!entry) return { success: false as const, error: "This line was not found." };
    const ifsc = normalizeIfsc(code);
    if (!IFSC_RE.test(ifsc)) return { success: false as const, error: "IFSC format is wrong: it needs 4 letters, a zero, then 6 letters or digits." };
    const lookup = (await lookupIfscCodes([ifsc])).get(ifsc);
    const bankName = lookup?.found ? bankLabel(lookup) : null;
    const sameAccount = await prisma.salaryEntry.findMany({ where: { schoolId: identity.schoolId, salaryMonthId: monthId, accountNo: entry.accountNo, ifsc: entry.ifsc } });
    await prisma.$transaction([
      ...sameAccount.map((e: any) =>
        prisma.salaryEntry.update({ where: { id: e.id }, data: { ifsc, ifscApproved: true, bankName, sheetIfsc: e.sheetIfsc ?? e.ifsc } })
      ),
      ...(entry.employeeId ? [prisma.salaryEmployee.update({ where: { id: entry.employeeId }, data: { ifsc, ifscApproved: true, bankName, updatedBy: who(identity) } })] : []),
      prisma.salaryChange.create({
        data: { schoolId: identity.schoolId, salaryMonthId: monthId, personName: entry.name, field: "IFSC corrected", oldValue: entry.ifsc, newValue: ifsc, changedBy: who(identity) },
      }),
    ]);
    return { success: true as const, data: await loadMonthView(identity.schoolId, monthKeyOf(month)) };
  } catch (error) {
    return fail(error, "Could not correct the IFSC.");
  }
}

export async function getSalaryChanges(monthId: string) {
  try {
    const identity = await requireEntry();
    const rows = await prisma.salaryChange.findMany({ where: { schoolId: identity.schoolId, salaryMonthId: monthId }, orderBy: { changedAt: "desc" }, take: 1000 });
    return {
      success: true as const,
      data: (rows as any[]).map((c: any) => ({
        id: c.id as string,
        personName: (c.personName as string | null) ?? "",
        field: c.field as string,
        oldValue: (c.oldValue as string | null) ?? "",
        newValue: (c.newValue as string | null) ?? "",
        note: (c.note as string | null) ?? "",
        changedBy: (c.changedBy as string | null) ?? "",
        changedAt: c.changedAt.toISOString() as string,
      })),
    };
  } catch (error) {
    return fail(error, "Could not load the changes.");
  }
}

/* ---------- Approval ---------- */

export async function submitSalaryMonth(monthId: string) {
  try {
    const identity = await requireEntry();
    const month = await loadEditableMonth(identity.schoolId, monthId);
    await prisma.$transaction([
      prisma.salaryMonth.update({ where: { id: monthId }, data: { status: "SUBMITTED", submittedBy: who(identity), submittedAt: new Date() } }),
      prisma.salaryChange.create({ data: { schoolId: identity.schoolId, salaryMonthId: monthId, field: "Sent to Owner", changedBy: who(identity) } }),
    ]);
    return { success: true as const, data: await loadMonthView(identity.schoolId, monthKeyOf(month)) };
  } catch (error) {
    return fail(error, "Could not send this month to the Owner.");
  }
}

export async function approveSalaryMonth(monthId: string) {
  try {
    const identity = await requireApprover();
    const month = await loadEditableMonth(identity.schoolId, monthId);
    const entries = await prisma.salaryEntry.findMany({ where: { schoolId: identity.schoolId, salaryMonthId: monthId } });
    if (!entries.length) return { success: false as const, error: "This month has no lines." };
    const review = await reviewEntries(identity.schoolId, entries, true);
    const blocked = entries.filter((e: any) => review.get(e.id)?.errors.length);
    if (blocked.length) {
      return { success: false as const, error: `Fix ${blocked.length} marked line${blocked.length === 1 ? "" : "s"} first: ${blocked.slice(0, 5).map((e: any) => e.name).join(", ")}.` };
    }
    await prisma.$transaction([
      prisma.salaryMonth.update({ where: { id: monthId }, data: { status: "APPROVED", approvedBy: who(identity), approvedAt: new Date() } }),
      prisma.salaryChange.create({ data: { schoolId: identity.schoolId, salaryMonthId: monthId, field: "Approved and locked", changedBy: who(identity) } }),
    ]);
    return { success: true as const, data: await loadMonthView(identity.schoolId, monthKeyOf(month)) };
  } catch (error) {
    return fail(error, "Could not approve this month.");
  }
}

/**
 * Sends a submitted month back, or unlocks an approved one, with a reason. Principals, vice
 * principals, fee collectors and the accountant may unlock too, to load a corrected file;
 * only an Owner can approve it again and make bank files, so no money moves without the Owner.
 */
export async function reopenSalaryMonth(monthId: string, reason: string) {
  try {
    const identity = await requireEntry();
    const month = await prisma.salaryMonth.findFirst({ where: { id: monthId, schoolId: identity.schoolId } });
    if (!month) return { success: false as const, error: "This month was not found." };
    if (month.status === "DRAFT") return { success: false as const, error: "This month is already open for changes." };
    if (month.status === "SUBMITTED" && !APPROVER_ROLES.has(identity.role)) return { success: false as const, error: "This month is waiting for the Owner. You can still correct its lines." };
    const why = clean(reason);
    if (!why) return { success: false as const, error: "Please write the reason." };
    await prisma.$transaction([
      prisma.salaryMonth.update({
        where: { id: monthId },
        data: { status: "DRAFT", approvedBy: null, approvedAt: null, unlockedBy: who(identity), unlockedAt: new Date(), unlockReason: why },
      }),
      prisma.salaryChange.create({
        data: { schoolId: identity.schoolId, salaryMonthId: monthId, field: month.status === "APPROVED" ? "Unlocked" : "Sent back", oldValue: month.status, newValue: "DRAFT", note: why, changedBy: who(identity) },
      }),
    ]);
    return { success: true as const, data: await loadMonthView(identity.schoolId, monthKeyOf(month)) };
  } catch (error) {
    return fail(error, "Could not reopen this month.");
  }
}

/* ---------- Bank files ---------- */

export async function createSalaryBankFiles(monthId: string, input: { payDate: string; debitAccount: string; againReason?: string }) {
  try {
    const identity = await requireApprover();
    const debit = accountText(input.debitAccount);
    if (!ACCOUNT_RE.test(debit)) return { success: false as const, error: "Enter the debit account number." };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.payDate)) return { success: false as const, error: "Choose the payment date." };
    if (input.payDate < todayIst()) return { success: false as const, error: "The payment date must be today or a later date." };

    const month = await prisma.salaryMonth.findFirst({ where: { id: monthId, schoolId: identity.schoolId }, include: { entries: { orderBy: { lineNo: "asc" } } } });
    if (!month) return { success: false as const, error: "This month was not found." };
    if (month.status !== "APPROVED") return { success: false as const, error: "Approve this month first. Bank files are only made from a locked sheet." };

    // A second set has new references, so the bank accepts it and pays everyone again.
    // Once a run has bank files, another set needs the Owner's written reason.
    const earlier = await prisma.salaryBankFile.findMany({ where: { schoolId: identity.schoolId, salaryMonthId: monthId }, orderBy: { createdAt: "asc" }, select: { createdAt: true, total: true } });
    const againReason = clean(input.againReason);
    if (earlier.length && !againReason) {
      const when = new Date(earlier[0].createdAt.getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 16).replace("T", " ");
      return {
        success: false as const,
        error: `Bank files were already made for this run on ${when}. A new set has new references, so the bank pays everyone in it again. Use Download on the files below instead. For an extra payment, load it as a new separate run.`,
      };
    }

    const review = await reviewEntries(identity.schoolId, month.entries, true);
    const blocked = month.entries.filter((e: any) => review.get(e.id)?.errors.length);
    if (blocked.length) return { success: false as const, error: `Fix the marked lines first: ${blocked.slice(0, 5).map((e: any) => e.name).join(", ")}.` };

    const toRow = (e: any): BankRow => ({ name: e.name, accountNo: e.accountNo, ifsc: normalizeIfsc(e.ifsc), amount: toNumber(e.netPay) });
    const payable = month.entries.filter((e: any) => toNumber(e.netPay) > 0).map(toRow);
    if (!payable.length) return { success: false as const, error: "Nobody has an amount to pay this month." };
    const axis = payable.filter((row: BankRow) => isAxis(row.ifsc));
    const other = payable.filter((row: BankRow) => !isAxis(row.ifsc));
    const group = asGroup(month.staffGroup);
    const names = outputFileNames(group, month.month, month.year, month.runNo);
    const prefix = referencePrefix(group, month.month, month.year);

    // Runs in one transaction: if another person takes a reference first, the unique index
    // fails this whole attempt, so no file ever carries a reference someone else holds.
    const made = await prisma.$transaction(async (tx: any) => {
      const usedRows = await tx.salaryBankReference.findMany({ where: { schoolId: identity.schoolId, reference: { startsWith: prefix } }, select: { reference: true } });
      const used = new Set<string>(usedRows.map((r: { reference: string }) => r.reference.toUpperCase()));
      const jobs = [
        { kind: "AXIS", fileName: names.axis, rows: axis, references: nextReferences(prefix, "A", axis.length, used), write: writeAxisFile },
        { kind: "OTHER", fileName: names.other, rows: other, references: nextReferences(prefix, "N", other.length, used), write: writeOtherBanksFile },
      ].filter((job) => job.rows.length);

      const files = [];
      for (const job of jobs) {
        const content = job.write(job.rows, job.references, debit, input.payDate);
        const total = job.rows.reduce((sum, row) => sum + row.amount, 0);
        const file = await tx.salaryBankFile.create({
          data: {
            schoolId: identity.schoolId,
            salaryMonthId: monthId,
            kind: job.kind,
            fileName: job.fileName,
            payDate: input.payDate,
            debitAccount: debit,
            rowCount: job.rows.length,
            total,
            firstReference: job.references[0],
            lastReference: job.references[job.references.length - 1],
            content,
            createdBy: who(identity),
          },
          select: { id: true },
        });
        await tx.salaryBankReference.createMany({
          data: job.rows.map((row, i) => ({
            schoolId: identity.schoolId,
            reference: job.references[i],
            accountNo: row.accountNo,
            ifsc: row.ifsc,
            source: "ERP",
            bankFileId: file.id,
          })),
        });
        files.push({ id: file.id as string, fileName: job.fileName, base64: content.toString("base64"), rowCount: job.rows.length, total, firstReference: job.references[0], lastReference: job.references[job.references.length - 1] });
      }
      await tx.salaryChange.create({
        data: {
          schoolId: identity.schoolId,
          salaryMonthId: monthId,
          field: earlier.length ? "Bank files made AGAIN (new references)" : "Bank files created",
          newValue: `${payable.length} payments, pay date ${input.payDate}`,
          note: againReason || null,
          changedBy: who(identity),
        },
      });
      await tx.globalSetting.upsert({
        where: { schoolId_key: { schoolId: identity.schoolId, key: DEBIT_SETTING_KEY } },
        create: { schoolId: identity.schoolId, key: DEBIT_SETTING_KEY, value: debit },
        update: { value: debit },
      });
      return files;
    }, { timeout: 30000 });
    return { success: true as const, data: { files: made, month: await loadMonthView(identity.schoolId, monthKeyOf(month)) } };
  } catch (error: any) {
    if (error?.code === "P2002") return { success: false as const, error: "Someone else made bank files at the same moment. Please try again." };
    return fail(error, "Could not create the bank files.");
  }
}

export async function downloadSalaryBankFile(fileId: string) {
  try {
    const identity = await requireApprover();
    const file = await prisma.salaryBankFile.findFirst({ where: { id: fileId, schoolId: identity.schoolId }, select: { fileName: true, content: true } });
    if (!file) return { success: false as const, error: "This file was not found." };
    return { success: true as const, data: { fileName: file.fileName as string, base64: Buffer.from(file.content).toString("base64") } };
  } catch (error) {
    return fail(error, "Could not download this file.");
  }
}

/** Records the references in bank files made before this module, so they are never used again. */
export async function registerEarlierBankFile(form: FormData) {
  try {
    const identity = await requireApprover();
    const file = form.get("file");
    if (!(file instanceof File)) return { success: false as const, error: "Choose a bank file." };
    const { references, isBankFile } = readEarlierBankFile(Buffer.from(await file.arrayBuffer()));
    if (!isBankFile) return { success: false as const, error: `${file.name} has no Customer Reference column, so it is not a bank upload file.` };
    const result = await prisma.salaryBankReference.createMany({
      data: references.map((r) => ({ schoolId: identity.schoolId, reference: r.reference, accountNo: r.accountNo, ifsc: r.ifsc, source: "EARLIER_FILE" })),
      skipDuplicates: true,
    });
    const total = await prisma.salaryBankReference.count({ where: { schoolId: identity.schoolId } });
    return { success: true as const, data: { fileName: file.name, found: references.length, added: result.count as number, total: total as number } };
  } catch (error) {
    return fail(error, "This file could not be read as an Excel .xlsx file.");
  }
}

/* ---------- Loading a salary sheet ---------- */

export async function previewSalarySheet(form: FormData) {
  try {
    await requireEntry();
    const file = form.get("file");
    if (!(file instanceof File)) return { success: false as const, error: "Choose the salary sheet." };
    const amountCol = form.get("amountCol");
    const sheetName = form.get("sheetName");
    const chosen = amountCol && typeof sheetName === "string" ? { sheetName, amountCol: Number(amountCol) } : undefined;
    const parts = readSalaryWorkbook(Buffer.from(await file.arrayBuffer()), file.name, chosen);
    return { success: true as const, data: { fileName: file.name, parts } };
  } catch (error) {
    if (error instanceof SalarySheetError) return { success: false as const, error: error.message };
    return fail(error, "This file could not be read.");
  }
}

/**
 * Loads a sheet into a month, updating staff details on the way. Pay above or below the
 * formula becomes arrears or advance recovery, so the net always equals what the sheet says,
 * and the note says so for someone to confirm.
 */
export async function applySalarySheet(key: MonthKey, rows: SheetRow[], defaultWorkingDays: number, runLabel?: string) {
  try {
    const identity = await requireEntry();
    if (!rows.length) return { success: false as const, error: "This sheet has no lines to load." };
    // runNo 0: a new separate run after the last one. Otherwise that run's lines are replaced.
    let runNo = key.runNo === 0 ? 0 : runOf(key);
    if (runNo === 0) {
      const last = await prisma.salaryMonth.findFirst({ where: { schoolId: identity.schoolId, year: key.year, month: key.month, staffGroup: key.staffGroup }, orderBy: { runNo: "desc" }, select: { runNo: true } });
      runNo = (last?.runNo ?? 0) + 1;
    }
    key = { ...key, runNo };
    const existing = await prisma.salaryMonth.findUnique({ where: { schoolId_year_month_staffGroup_runNo: { schoolId: identity.schoolId, year: key.year, month: key.month, staffGroup: key.staffGroup, runNo } } });
    if (existing?.status === "APPROVED") return { success: false as const, error: `${runName(key.staffGroup, runNo)} is approved and locked. Load the file as a new separate run instead, or unlock it first.` };
    // An extra run (2, 3, ...) is a one-off payment: it must not change anyone's saved monthly salary.
    const extraRun = runNo > 1;
    const workingDays = Number(defaultWorkingDays) > 0 ? Number(defaultWorkingDays) : DEFAULT_WORKING_DAYS;

    const employees = await prisma.salaryEmployee.findMany({ where: { schoolId: identity.schoolId, staffGroup: key.staffGroup } });
    // Axis bank upload files carry no IFSC: the saved one for that account is used, in either group.
    const savedIfsc = new Map<string, string>();
    const blankIfscAccounts = rows.filter((r) => !normalizeIfsc(r.sheetIfsc)).map((r) => accountText(r.accountNo)).filter(Boolean);
    if (blankIfscAccounts.length) {
      const saved = await prisma.salaryEmployee.findMany({ where: { schoolId: identity.schoolId, accountNo: { in: blankIfscAccounts }, ifsc: { not: null } }, select: { accountNo: true, ifsc: true } });
      for (const e of saved as any[]) if (e.accountNo && e.ifsc) savedIfsc.set(e.accountNo, e.ifsc);
    }
    const ifscOf = (row: SheetRow) => normalizeIfsc(row.sheetIfsc) || savedIfsc.get(accountText(row.accountNo)) || "";
    const lookups = await lookupIfscCodes(rows.map(ifscOf));
    const byAccountName = new Map<string, any>(employees.map((e: any) => [`${e.accountNo ?? ""}|${e.name}`, e]));
    const byAccount = new Map<string, any>();
    for (const e of employees) if (e.accountNo) byAccount.set(e.accountNo, e);

    const lines = [];
    const seen = new Set<string>();
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const accountNo = accountText(row.accountNo);
      const ifsc = ifscOf(row);
      const lookup = lookups.get(ifsc);
      const bankName = lookup?.found ? bankLabel(lookup) : null;
      const key2 = `${accountNo}|${row.name}`;
      const isRepeat = seen.has(key2);
      // A different name on an account already on this sheet is another person, not a renamed one.
      const accountAlreadyOnSheet = !isRepeat && accountNo !== "" && seen.has(`account:${accountNo}`);
      seen.add(key2);
      seen.add(`account:${accountNo}`);

      const days = row.workingDays && row.workingDays > 0 ? row.workingDays : workingDays;
      const salary = row.salary ?? row.netPay;
      const present = row.daysPresent ?? days;
      const earned = computeEarned(salary, days, present);
      const gap = row.netPay - earned;

      let employee = byAccountName.get(key2) ?? (accountAlreadyOnSheet ? undefined : byAccount.get(accountNo));
      const details = { name: row.name, branchLabel: row.branchLabel, accountNo: accountNo || null, ifsc: ifsc || null, bankName, updatedBy: who(identity) };
      if (!employee && extraRun) {
        // Someone not in Staff details is paid in an extra run: the line stands on its own.
      } else if (!employee) {
        employee = await prisma.salaryEmployee.create({ data: { ...details, schoolId: identity.schoolId, staffGroup: key.staffGroup, monthlySalary: salary } });
        byAccountName.set(key2, employee);
        if (accountNo) byAccount.set(accountNo, employee);
      } else if (!isRepeat && !extraRun) {
        // A repeated line is a second salary, so it must not overwrite the person's main salary.
        employee = await prisma.salaryEmployee.update({ where: { id: employee.id }, data: { ...details, monthlySalary: salary, status: "ACTIVE" } });
        byAccountName.set(key2, employee);
      }

      const gapNote = gap !== 0 ? `From sheet: paid ${gap > 0 ? "above" : "below"} the days calculation by ₹${Math.abs(gap).toLocaleString("en-IN")}. Please confirm.` : "";
      const note = [clean(row.reason), gapNote].filter(Boolean).join("; ") || null;
      lines.push({
        schoolId: identity.schoolId,
        employeeId: employee?.id ?? null,
        lineNo: i + 1,
        name: row.name,
        branchLabel: row.branchLabel,
        accountNo: accountNo || null,
        ifsc: ifsc || null,
        sheetIfsc: row.sheetIfsc || null,
        bankName,
        salary,
        workingDays: days,
        daysPresent: present,
        arrears: gap > 0 ? gap : 0,
        advanceRecovery: gap < 0 ? -gap : 0,
        netPay: row.netPay,
        note,
      });
    }

    await prisma.$transaction(async (tx: any) => {
      const month = existing
        ? await tx.salaryMonth.update({ where: { id: existing.id }, data: { workingDays, status: "DRAFT" } })
        : await tx.salaryMonth.create({
            data: { schoolId: identity.schoolId, year: key.year, month: key.month, staffGroup: key.staffGroup, runNo, runLabel: clean(runLabel) || null, workingDays, createdBy: who(identity) },
          });
      if (existing) await tx.salaryEntry.deleteMany({ where: { schoolId: identity.schoolId, salaryMonthId: month.id } });
      await tx.salaryEntry.createMany({ data: lines.map((line) => ({ ...line, salaryMonthId: month.id })) });
      await tx.salaryChange.create({
        data: {
          schoolId: identity.schoolId,
          salaryMonthId: month.id,
          field: existing ? "Sheet loaded again (replaced all lines)" : runNo > 1 ? `Sheet loaded as separate run ${runNo}` : "Sheet loaded",
          newValue: `${lines.length} lines, ₹${lines.reduce((sum, l) => sum + l.netPay, 0).toLocaleString("en-IN")}`,
          changedBy: who(identity),
        },
      });
    }, { timeout: 30000 });
    const loaded = await prisma.salaryMonth.findUnique({ where: { schoolId_year_month_staffGroup_runNo: { schoolId: identity.schoolId, year: key.year, month: key.month, staffGroup: key.staffGroup, runNo } }, select: { id: true } });
    if (loaded) await applyRecoveries(identity.schoolId, loaded.id, who(identity));
    return { success: true as const, data: await loadMonthView(identity.schoolId, key) };
  } catch (error) {
    return fail(error, "Could not load this sheet.");
  }
}

/* ---------- Salary sheet download ---------- */

/** Reason shown in the Excel: the line's own reason, what was really paid, and any duplicate. */
function workbookReason(e: { note: string; netPay: number; earned: number; arrears: number; advanceRecovery: number; onBehalfOf: string; duplicate: string }): string {
  const parts = [e.note];
  if (e.netPay !== e.earned) {
    const why = [e.arrears ? `arrears ₹${e.arrears.toLocaleString("en-IN")}` : "", e.advanceRecovery ? `advance recovery ₹${e.advanceRecovery.toLocaleString("en-IN")}` : ""].filter(Boolean);
    parts.push(`Paid ₹${e.netPay.toLocaleString("en-IN")}, not ₹${e.earned.toLocaleString("en-IN")}${why.length ? `: ${why.join(", ")}` : ""}`);
  }
  if (e.onBehalfOf) parts.push(`Paid on behalf of ${e.onBehalfOf}`);
  if (e.duplicate) parts.push(e.duplicate);
  return parts.filter((p) => p && !/^From sheet:/.test(p)).join("; ");
}

/**
 * The month as an Excel in the owner's layout, with Net Salary worked out and locked.
 * A month not started yet gives the saved staff list with Days Present left blank to fill.
 */
export async function downloadSalarySheet(key: MonthKey, workingDays?: number) {
  try {
    const identity = await requireEntry();
    const group = asGroup(key.staffGroup);
    const monthName = MONTH_NAMES[key.month - 1];
    const view = await loadMonthView(identity.schoolId, { year: key.year, month: key.month, staffGroup: group, runNo: runOf(key) });
    let lines: WorkbookLine[];
    if (view) {
      lines = view.entries.map((e) => ({
        branch: e.branchLabel,
        name: e.name,
        accountNo: e.accountNo,
        ifsc: e.ifsc,
        bankName: e.bankName,
        payVia: payVia(e.ifsc),
        salary: e.salary,
        workingDays: e.workingDays,
        daysPresent: e.daysPresent,
        reason: workbookReason(e),
        duplicate: !!e.duplicate,
      }));
    } else {
      const days = Number(workingDays) > 0 ? Number(workingDays) : DEFAULT_WORKING_DAYS;
      const staff = await prisma.salaryEmployee.findMany({ where: { schoolId: identity.schoolId, staffGroup: group, status: { equals: "ACTIVE", mode: "insensitive" } }, orderBy: { name: "asc" } });
      const duplicates = findDuplicates((staff as any[]).map((e: any) => ({ name: e.name, accountNo: e.accountNo, where: e.name })));
      lines = (staff as any[]).map((e: any, i: number) => ({
        branch: e.branchLabel ?? "",
        name: e.name,
        accountNo: e.accountNo ?? "",
        ifsc: e.ifsc ?? "",
        bankName: e.bankName ?? "",
        payVia: payVia(e.ifsc),
        salary: toNumber(e.monthlySalary),
        workingDays: days,
        daysPresent: null,
        reason: duplicates[i],
        duplicate: !!duplicates[i],
      }));
    }
    const runNo = runOf(key);
    const title = `Virtue ${GROUP_LABELS[group].toLowerCase()} salaries, ${monthName} ${key.year}${runNo > 1 ? `, run ${runNo}` : ""}`;
    const buffer = await buildSalaryWorkbook({ sheetName: `${GROUP_LABELS[group]} ${monthName.slice(0, 3)} ${key.year}`, title, lines });
    const fileName = `Virtue ${GROUP_LABELS[group]} salaries ${monthName} ${key.year}${runNo > 1 ? ` run ${runNo}` : ""}.xlsx`;
    return { success: true as const, data: { fileName, base64: buffer.toString("base64"), duplicates: lines.filter((l) => l.duplicate).length } };
  } catch (error) {
    return fail(error, "Could not download the sheet.");
  }
}

/* ---------- Recoveries: money paid by mistake, taken back from later salaries ---------- */

const monthIndex = (year: number, month: number) => year * 12 + (month - 1);

/** Recovered (approved months) and in progress (months not yet approved), per recovery. */
async function recoveryProgress(schoolId: string, ids: string[]) {
  const lines = ids.length
    ? await prisma.salaryEntry.findMany({
        where: { schoolId, recoveryId: { in: ids } },
        select: { recoveryId: true, recoveryAmount: true, month: { select: { id: true, year: true, month: true, status: true, staffGroup: true } } },
      })
    : [];
  const result = new Map<string, { recovered: number; pending: number; pendingByMonth: Map<string, number>; where: string[] }>();
  for (const id of ids) result.set(id, { recovered: 0, pending: 0, pendingByMonth: new Map(), where: [] });
  for (const line of lines as any[]) {
    const r = result.get(line.recoveryId)!;
    const amount = toNumber(line.recoveryAmount);
    if (!amount) continue;
    if (line.month.status === "APPROVED") r.recovered += amount;
    else {
      r.pending += amount;
      r.pendingByMonth.set(line.month.id, (r.pendingByMonth.get(line.month.id) ?? 0) + amount);
    }
    r.where.push(`${MONTH_NAMES[line.month.month - 1].slice(0, 3)} ${line.month.year}: ₹${amount.toLocaleString("en-IN")}${line.month.status === "APPROVED" ? "" : " (not approved yet)"}`);
  }
  return result;
}

/**
 * Puts open recoveries into a main salary run (run 1) that is not approved: as much as each
 * person's pay that month allows, on top of any advance recovery typed by hand. Runs again from
 * scratch each time, so it never takes the same money twice.
 */
async function applyRecoveries(schoolId: string, monthId: string, by: string): Promise<{ lines: number; total: number }> {
  const month = await prisma.salaryMonth.findFirst({ where: { id: monthId, schoolId }, include: { entries: { orderBy: { lineNo: "asc" } } } });
  if (!month || month.runNo !== 1 || month.status === "APPROVED") return { lines: 0, total: 0 };
  const open = await prisma.salaryRecovery.findMany({ where: { schoolId, staffGroup: month.staffGroup, status: "OPEN" }, orderBy: { createdAt: "asc" } });
  const due = (open as any[]).filter((r) => monthIndex(r.startYear, r.startMonth) <= monthIndex(month.year, month.month));
  const progress = await recoveryProgress(schoolId, due.map((r) => r.id));

  const writes: any[] = [];
  const lines = (month.entries as any[]).map((e) => {
    // Undo what an earlier pass put here; the hand-typed part of advance recovery stays.
    const manual = Math.max(0, toNumber(e.advanceRecovery) - toNumber(e.recoveryAmount));
    const note = (e.note ?? "").split(/;\s*/).filter((part: string) => part && !part.startsWith("Recovery:")).join("; ");
    return { e, manual, note, recoveryId: null as string | null, take: 0, text: "" };
  });
  for (const r of due) {
    const p = progress.get(r.id)!;
    const elsewhere = p.pending - (p.pendingByMonth.get(month.id) ?? 0);
    let left = toNumber(r.amount) - p.recovered - elsewhere;
    if (left <= 0) continue;
    const account = accountText(r.accountNo);
    for (const line of lines) {
      if (left <= 0) break;
      if (line.recoveryId || !account || accountText(line.e.accountNo) !== account) continue;
      const pay = computeNetPay({ salary: toNumber(line.e.salary), workingDays: toNumber(line.e.workingDays), daysPresent: toNumber(line.e.daysPresent), arrears: toNumber(line.e.arrears), advanceRecovery: line.manual });
      const take = Math.max(0, Math.min(left, pay));
      if (!take) continue;
      left -= take;
      line.recoveryId = r.id;
      line.take = take;
      line.text = `Recovery: ${r.reason}, ₹${take.toLocaleString("en-IN")} of ₹${toNumber(r.amount).toLocaleString("en-IN")}${left > 0 ? `, ₹${left.toLocaleString("en-IN")} left for next month` : ", fully recovered"}`;
    }
  }
  let count = 0;
  let total = 0;
  for (const line of lines) {
    const changed = (line.recoveryId ?? null) !== (line.e.recoveryId ?? null) || line.take !== toNumber(line.e.recoveryAmount);
    if (!changed) continue;
    const advanceRecovery = line.manual + line.take;
    writes.push(
      prisma.salaryEntry.update({
        where: { id: line.e.id },
        data: {
          recoveryId: line.recoveryId,
          recoveryAmount: line.take,
          advanceRecovery,
          note: [line.note, line.text].filter(Boolean).join("; ") || null,
          netPay: computeNetPay({ salary: toNumber(line.e.salary), workingDays: toNumber(line.e.workingDays), daysPresent: toNumber(line.e.daysPresent), arrears: toNumber(line.e.arrears), advanceRecovery }),
        },
      })
    );
    if (line.take) {
      count++;
      total += line.take;
    }
  }
  if (writes.length) {
    writes.push(prisma.salaryChange.create({ data: { schoolId, salaryMonthId: month.id, field: "Recoveries applied", newValue: `${count} lines, ₹${total.toLocaleString("en-IN")}`, changedBy: by } }));
    await prisma.$transaction(writes);
  }
  return { lines: count, total };
}

export async function applySalaryRecoveries(monthId: string) {
  try {
    const identity = await requireEntry();
    const month = await loadEditableMonth(identity.schoolId, monthId);
    if (month.runNo !== 1) return { success: false as const, error: "Recoveries are taken from the main salary run (run 1) only." };
    const done = await applyRecoveries(identity.schoolId, monthId, who(identity));
    return { success: true as const, data: { ...done, month: await loadMonthView(identity.schoolId, monthKeyOf(month)) } };
  } catch (error) {
    return fail(error, "Could not apply recoveries.");
  }
}

export async function listSalaryRecoveries() {
  try {
    const identity = await requireEntry();
    const rows = await prisma.salaryRecovery.findMany({ where: { schoolId: identity.schoolId }, orderBy: [{ createdAt: "desc" }] });
    const progress = await recoveryProgress(identity.schoolId, (rows as any[]).map((r) => r.id));
    return {
      success: true as const,
      data: (rows as any[]).map((r) => {
        const p = progress.get(r.id)!;
        const amount = toNumber(r.amount);
        const left = Math.max(0, amount - p.recovered);
        return {
          id: r.id as string,
          staffGroup: asGroup(r.staffGroup),
          name: r.name as string,
          accountNo: (r.accountNo as string | null) ?? "",
          amount,
          reason: r.reason as string,
          from: r.sourceYear ? `${MONTH_NAMES[r.sourceMonth - 1]} ${r.sourceYear}` : "",
          starts: `${MONTH_NAMES[r.startMonth - 1]} ${r.startYear}`,
          startKey: monthIndex(r.startYear, r.startMonth),
          recovered: p.recovered,
          pending: p.pending,
          left,
          where: p.where.join("; "),
          status: r.status === "CANCELLED" ? "Cancelled" : left <= 0 ? "Recovered" : p.recovered > 0 || p.pending > 0 ? "Recovering" : "Waiting",
          cancelReason: (r.cancelReason as string | null) ?? "",
          createdBy: (r.createdBy as string | null) ?? "",
          createdAt: r.createdAt.toISOString() as string,
        };
      }),
    };
  } catch (error) {
    return fail(error, "Could not load recoveries.");
  }
}

export async function createSalaryRecovery(input: { employeeId: string; amount: number; reason: string; startYear: number; startMonth: number; sourceYear?: number; sourceMonth?: number }) {
  try {
    const identity = await requireApprover();
    const employee = await prisma.salaryEmployee.findFirst({ where: { id: input.employeeId, schoolId: identity.schoolId } });
    if (!employee) return { success: false as const, error: "Choose the staff member." };
    if (!employee.accountNo) return { success: false as const, error: `${employee.name} has no account number in Staff details, so the recovery could not be matched to a salary line.` };
    const amount = Math.round(Number(input.amount));
    if (!(amount > 0)) return { success: false as const, error: "Enter the amount to recover." };
    const reason = clean(input.reason);
    if (!reason) return { success: false as const, error: "Write the reason, for example: November 2026 salary paid twice." };
    if (!(input.startMonth >= 1 && input.startMonth <= 12) || !(input.startYear > 2000)) return { success: false as const, error: "Choose the month to start recovering." };
    await prisma.salaryRecovery.create({
      data: {
        schoolId: identity.schoolId,
        staffGroup: employee.staffGroup,
        employeeId: employee.id,
        name: employee.name,
        accountNo: employee.accountNo,
        amount,
        reason,
        sourceYear: input.sourceYear || null,
        sourceMonth: input.sourceMonth || null,
        startYear: input.startYear,
        startMonth: input.startMonth,
        createdBy: who(identity),
      },
    });
    return listSalaryRecoveries();
  } catch (error) {
    return fail(error, "Could not save the recovery.");
  }
}

/** Stops a recovery. Lines in months not yet approved give the money back; approved months stay as paid. */
export async function cancelSalaryRecovery(id: string, reason: string) {
  try {
    const identity = await requireApprover();
    const why = clean(reason);
    if (!why) return { success: false as const, error: "Write why the recovery is cancelled." };
    const recovery = await prisma.salaryRecovery.findFirst({ where: { id, schoolId: identity.schoolId } });
    if (!recovery) return { success: false as const, error: "This recovery was not found." };
    await prisma.salaryRecovery.update({ where: { id }, data: { status: "CANCELLED", cancelReason: why } });
    const months = await prisma.salaryEntry.findMany({ where: { schoolId: identity.schoolId, recoveryId: id, month: { status: { not: "APPROVED" } } }, select: { salaryMonthId: true } });
    for (const monthId of new Set((months as any[]).map((m) => m.salaryMonthId as string))) await applyRecoveries(identity.schoolId, monthId, who(identity));
    return listSalaryRecoveries();
  } catch (error) {
    return fail(error, "Could not cancel the recovery.");
  }
}
