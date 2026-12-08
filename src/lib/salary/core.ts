/**
 * Salary rules shared by the /simple/salaries screens and server actions.
 * Ported from the desktop tool (F:\pavan\virtue\SALARIES\Salary Upload Tool\salary_core.py),
 * whose Axis and other-bank files the bank accepted without errors. Keep the two in step.
 * No server-only imports here: the browser uses computeNetPay for the live preview.
 */

export const AXIS_PREFIX = "UTIB";
export const PAYMENT_MODE = "IMPS";
export const AXIS_ACCOUNT_LENGTH = 15;
export const DEFAULT_WORKING_DAYS = 30;

export const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
export const ACCOUNT_RE = /^\d{9,18}$/;

/** Old codes whose replacement is known: the branch part stays the same. */
export const REPLACED_IFSC_PREFIXES: Record<string, string> = {
  SBHY: "SBIN",
  SBBJ: "SBIN",
  SBMY: "SBIN",
  SBPA: "SBIN",
  SBTR: "SBIN",
  APGV: "TGRB",
  APBV: "TGRB",
};
/** Banks merged into others: the new branch code has to come from a person. */
export const MERGED_IFSC_PREFIXES = new Set(["ALLA", "ANDB", "CORP", "DENA", "LAVB", "ORBC", "SYNB", "UTBI", "VIJB"]);

export const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
export const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export type StaffGroup = "STAFF" | "SUB_STAFF";
export const GROUP_LABELS: Record<StaffGroup, string> = { STAFF: "Staff", SUB_STAFF: "Sub staff" };

export function clean(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

/** "NALLOLLA .YADAIAH" becomes "Nallolla Yadaiah". Banks match on letters, so dots and stray symbols go. */
export function tidyName(value: unknown): string {
  return clean(value)
    .replace(/[^A-Za-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .replace(/(^|\s)([a-z])/g, (_, space, letter) => space + letter.toUpperCase());
}

export function accountText(value: unknown): string {
  return clean(value).replace(/\.0+$/, "").replace(/\s/g, "");
}

/** Safe fixes only: spaces, small letters, and letter O typed for the required zero. */
export function normalizeIfsc(value: unknown): string {
  const code = clean(value).toUpperCase().replace(/ /g, "");
  return code.length === 11 && code[4] === "O" ? code.slice(0, 4) + "0" + code.slice(5) : code;
}

export function isOldIfsc(code: string): boolean {
  const prefix = code.slice(0, 4);
  return prefix in REPLACED_IFSC_PREFIXES || MERGED_IFSC_PREFIXES.has(prefix);
}

export function isAxis(ifsc: string | null | undefined): boolean {
  return !!ifsc && ifsc.startsWith(AXIS_PREFIX);
}

export function rupees(amount: number): string {
  return `₹${Number(amount || 0).toLocaleString("en-IN")}`;
}

/** Salary for the days present, to the nearest rupee. */
export function computeEarned(salary: number, workingDays: number, daysPresent: number): number {
  if (!(workingDays > 0)) return 0;
  return Math.round((salary / workingDays) * daysPresent);
}

/** What is paid: salary for the days present, plus arrears, minus advance recovery. */
export function computeNetPay(row: { salary: number; workingDays: number; daysPresent: number; arrears: number; advanceRecovery: number }): number {
  return computeEarned(row.salary, row.workingDays, row.daysPresent) + Math.round(row.arrears) - Math.round(row.advanceRecovery);
}

export type IfscLookup = { found: boolean; bankName?: string | null; branch?: string | null };

export type ReviewRow = {
  id: string;
  name: string;
  accountNo: string | null;
  ifsc: string | null;
  sheetIfsc: string | null;
  ifscApproved: boolean;
  workingDays: number;
  daysPresent: number;
  netPay: number;
  onBehalfOf: string | null;
};

export type RowReview = { errors: string[]; warnings: string[]; suggestion: string };

function suggestIfsc(row: ReviewRow, ifsc: string, earlierIfsc: Map<string, string>): string {
  const newPrefix = REPLACED_IFSC_PREFIXES[ifsc.slice(0, 4)];
  const candidates = [row.accountNo ? earlierIfsc.get(row.accountNo) ?? "" : "", newPrefix && ifsc.length === 11 ? newPrefix + ifsc.slice(4) : ""];
  return candidates.find((code) => code && code !== ifsc && IFSC_RE.test(code) && !isOldIfsc(code)) ?? "";
}

/**
 * Blocking problems and warnings for each row of a month. Errors stop the bank files.
 * `online` holds what the IFSC list said; a code missing from it just was not checked yet.
 * `earlierIfsc` is the last IFSC used per account in an earlier bank file.
 */
export function reviewRows(rows: ReviewRow[], online: Map<string, IfscLookup>, earlierIfsc: Map<string, string>): Map<string, RowReview> {
  const result = new Map<string, RowReview>();
  const byAccount = new Map<string, ReviewRow[]>();
  for (const row of rows) {
    if (row.accountNo) byAccount.set(row.accountNo, [...(byAccount.get(row.accountNo) ?? []), row]);
  }

  for (const row of rows) {
    const errors: string[] = [];
    const warnings: string[] = [];
    const ifsc = normalizeIfsc(row.ifsc);
    const account = row.accountNo ?? "";

    if (!row.name) errors.push("Name is missing");
    else if (!row.name.replace(/[^A-Za-z0-9]/g, "")) errors.push("Name needs English letters for the bank nickname");

    if (row.netPay < 0) errors.push("Net pay is negative");
    if (!(row.workingDays > 0)) errors.push("Working days must be more than 0");
    else if (row.daysPresent > row.workingDays) warnings.push(`Days present (${row.daysPresent}) is more than working days (${row.workingDays})`);

    if (!account) errors.push("Account number is missing");
    else if (!ACCOUNT_RE.test(account)) errors.push("Account number must be 9 to 18 digits");

    if (row.ifscApproved) {
      if (row.sheetIfsc && normalizeIfsc(row.sheetIfsc) !== ifsc) warnings.push(`IFSC corrected (sheet had ${row.sheetIfsc})`);
    } else if (!ifsc) {
      errors.push("IFSC is missing");
    } else if (!IFSC_RE.test(ifsc)) {
      errors.push("IFSC format is wrong: it needs 4 letters, a zero, then 6 letters or digits");
    } else if (isOldIfsc(ifsc)) {
      errors.push(`${ifsc.slice(0, 4)} is an old bank code`);
    } else if (online.get(ifsc)?.found === false) {
      errors.push("IFSC was not found in the online list");
    } else {
      if (!online.has(ifsc)) warnings.push("IFSC not checked online yet");
      const earlier = account ? earlierIfsc.get(account) : undefined;
      if (earlier && earlier !== ifsc && !isAxis(ifsc)) warnings.push(`IFSC differs from an earlier bank file (${earlier})`);
    }
    if (isAxis(ifsc) && ACCOUNT_RE.test(account) && account.length !== AXIS_ACCOUNT_LENGTH) warnings.push(`Axis accounts are usually ${AXIS_ACCOUNT_LENGTH} digits`);

    // A second salary or pay received for someone else is normal; say so only when nothing explains it.
    const sameAccount = account ? byAccount.get(account) ?? [] : [];
    if (sameAccount.length > 1 && !sameAccount.some((other) => other.onBehalfOf)) {
      warnings.push(`Same account appears on ${sameAccount.length} lines`);
    }

    result.set(row.id, { errors, warnings, suggestion: suggestIfsc(row, ifsc, earlierIfsc) });
  }
  return result;
}

/** e.g. VSNOV26U: the group letter keeps staff and sub staff numbering apart. */
export function referencePrefix(group: StaffGroup, month: number, year: number): string {
  return `VS${MONTHS[month - 1].toUpperCase()}${String(year % 100).padStart(2, "0")}${group === "SUB_STAFF" ? "U" : "T"}`;
}

/** Unused references, skipping any number already used. Adds them to `used`. */
export function nextReferences(prefix: string, kind: "A" | "N", count: number, used: Set<string>): string[] {
  const result: string[] = [];
  for (let n = 1; result.length < count; n++) {
    const reference = `${prefix}${kind}${String(n).padStart(2, "0")}`;
    if (!used.has(reference.toUpperCase())) {
      used.add(reference.toUpperCase());
      result.push(reference);
    }
  }
  return result;
}

/** Bank nickname: only letters and digits, kept unique per account. */
export function makeNicknames(people: { name: string; accountNo: string }[]): string[] {
  const owners = new Map<string, string>();
  return people.map((person) => {
    let nick = person.name.replace(/[^A-Za-z0-9]/g, "");
    if (owners.has(nick) && owners.get(nick) !== person.accountNo) nick = `${nick}${person.accountNo.slice(-4)}`;
    owners.set(nick, person.accountNo);
    return nick;
  });
}

export function outputFileNames(group: StaffGroup, month: number, year: number, runNo = 1) {
  const who = group === "SUB_STAFF" ? "sub staff" : "staff";
  const period = `${MONTHS[month - 1]} ${year}${runNo > 1 ? ` run ${runNo}` : ""}`;
  return { axis: `axis ${who} ${period}.xlsx`, other: `non axis ${who} ${period}.xlsx` };
}

/* ---------- Duplicates ---------- */

export type DuplicateRow = { name: string; accountNo: string | null; where: string };

const nameKey = (name: string) => name.toLowerCase().replace(/[^a-z]/g, "");

/**
 * For each row, why it looks like a duplicate ("" when it does not): the same account on
 * another line (two payments to one account), or the same name on a different account.
 * `others` are lines elsewhere (the other group's sheet) that count but get no reason here.
 * Text starting "Duplicate" is made by the page, so a re-loaded sheet drops it (see AUTO_REASON).
 */
export function findDuplicates(rows: DuplicateRow[], others: DuplicateRow[] = []): string[] {
  const all = [...rows, ...others];
  return rows.map((row) => {
    const reasons: string[] = [];
    const account = accountText(row.accountNo);
    if (account) {
      const same = all.filter((o) => o !== row && accountText(o.accountNo) === account);
      if (same.length) reasons.push(`Duplicate: same account also on ${same.map((o) => o.where).join(", ")} (two payments to one account)`);
    }
    const key = nameKey(row.name);
    if (key) {
      const sameName = all.filter((o) => o !== row && nameKey(o.name) === key && accountText(o.accountNo) !== account);
      if (sameName.length) reasons.push(`Duplicate name: also on ${sameName.map((o) => o.where).join(", ")} with a different account. Check if it is the same person`);
    }
    return reasons.join("; ");
  });
}

/** Reason text the page writes itself; dropped when a downloaded sheet is loaded again. */
export const AUTO_REASON = /^(Duplicate\b|From sheet:|Paid ₹)/;

export function sheetReason(text: unknown): string {
  return clean(text)
    .split(/;\s*/)
    .map((part) => part.trim())
    .filter((part) => part && !AUTO_REASON.test(part))
    .join("; ");
}

export function payVia(ifsc: string | null | undefined): string {
  return isAxis(ifsc) ? "Axis" : "Other bank (IMPS)";
}
