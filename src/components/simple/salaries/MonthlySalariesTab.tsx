"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import {
  addSalaryLine,
  approveSalaryIfsc,
  approveSalaryMonth,
  checkSalaryMonthIfsc,
  createSalaryBankFiles,
  downloadSalaryBankFile,
  downloadSalarySheet,
  getSalaryChanges,
  getSalaryMonth,
  listSalaryEmployees,
  removeSalaryLine,
  reopenSalaryMonth,
  saveSalaryEntries,
  setSalaryMonthWorkingDays,
  startSalaryMonth,
  submitSalaryMonth,
  type EntryEdit,
  type MonthKey,
  applySalaryRecoveries,
} from "@/lib/actions/simple/salary-actions";
import { computeEarned, computeNetPay, DEFAULT_WORKING_DAYS, GROUP_LABELS, isAxis, MONTH_NAMES, rupees, type StaffGroup } from "@/lib/salary/core";
import { SortHeader, tdStyle, thStyle, useSort } from "../table-helpers";
import { AskDialog, Banner, buttonStyle, cardStyle, downloadBase64, greenButtonStyle, inputStyle, labelStyle, primaryButtonStyle, StatCard, type AskRequest } from "./salary-ui";
import { SheetLoader } from "./SheetLoader";

type MonthResult = Awaited<ReturnType<typeof getSalaryMonth>>;
type Month = NonNullable<Extract<MonthResult, { success: true }>["data"]>;
type Entry = Month["entries"][number];
type ChangesResult = Awaited<ReturnType<typeof getSalaryChanges>>;
type Change = Extract<ChangesResult, { success: true }>["data"][number];
type EmployeesResult = Awaited<ReturnType<typeof listSalaryEmployees>>;
type Employee = Extract<EmployeesResult, { success: true }>["data"][number];
type Draft = { name: string; branchLabel: string; accountNo: string; ifsc: string; salary: string; workingDays: string; daysPresent: string; arrears: string; advanceRecovery: string; onBehalfOf: string; note: string };

const STATUS_TEXT = { DRAFT: "Being entered", SUBMITTED: "Waiting for the Owner", APPROVED: "Approved and locked" };
const cell: React.CSSProperties = { ...inputStyle, padding: "5px 6px", fontSize: 13, width: "100%", minWidth: 0, boxSizing: "border-box" };

function draftOf(entry: Entry): Draft {
  return {
    name: entry.name,
    branchLabel: entry.branchLabel,
    accountNo: entry.accountNo,
    ifsc: entry.ifsc,
    salary: String(entry.salary),
    workingDays: String(entry.workingDays),
    daysPresent: String(entry.daysPresent),
    arrears: String(entry.arrears),
    advanceRecovery: String(entry.advanceRecovery),
    onBehalfOf: entry.onBehalfOf,
    note: entry.note,
  };
}

function numbersOf(draft: Draft) {
  return { salary: Number(draft.salary) || 0, workingDays: Number(draft.workingDays) || 0, daysPresent: Number(draft.daysPresent) || 0, arrears: Number(draft.arrears) || 0, advanceRecovery: Number(draft.advanceRecovery) || 0 };
}

export function MonthlySalariesTab({ canApprove, branches, today, debitAccount: savedDebit }: { canApprove: boolean; branches: string[]; today: string; debitAccount: string }) {
  // Salaries are paid for the month just finished, so that is where the page opens.
  const lastMonth = new Date(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 1);
  const [key, setKey] = useState<MonthKey>({ year: lastMonth.getFullYear(), month: lastMonth.getMonth() + 1, staffGroup: "STAFF", runNo: 1 });
  const [month, setMonth] = useState<Month | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [newWorkingDays, setNewWorkingDays] = useState(String(DEFAULT_WORKING_DAYS));
  const [search, setSearch] = useState("");
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [onlyDuplicates, setOnlyDuplicates] = useState(false);
  const [ask, setAsk] = useState<AskRequest | null>(null);
  const [changes, setChanges] = useState<Change[] | null>(null);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [payDate, setPayDate] = useState(today);
  const [debitAccount, setDebitAccount] = useState(savedDebit);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  // A message to show once the month the page switches to has opened (after loading sheets).
  const nextMessage = useRef<string | null>(null);

  const locked = !month || month.status === "APPROVED";
  const dirtyIds = useMemo(
    () =>
      Object.keys(drafts).filter((id) => {
        const entry = month?.entries.find((e) => e.id === id);
        return entry && JSON.stringify(draftOf(entry)) !== JSON.stringify(drafts[id]);
      }),
    [drafts, month]
  );

  function applyMonth(next: Month | null) {
    setMonth(next);
    setDrafts({});
    setChanges(null);
  }

  /** Runs a server action that returns the month, and shows the result. */
  function run(action: () => Promise<{ success: true; data: Month | null } | { success: false; error: string }>, done?: string) {
    setError(null);
    setMessage(null);
    startTransition(async () => {
      const res = await action();
      if (res.success === false) {
        setError(res.error);
        return;
      }
      applyMonth(res.data);
      if (done) setMessage(done);
    });
  }

  function applyRecoveriesNow() {
    if (!month) return;
    if (dirtyIds.length) {
      setError("Save or undo your changes first.");
      return;
    }
    setError(null);
    setMessage(null);
    startTransition(async () => {
      const res = await applySalaryRecoveries(month.id);
      if (res.success === false) {
        setError(res.error);
        return;
      }
      applyMonth(res.data.month);
      setMessage(res.data.lines ? `Recoveries applied: ${res.data.lines} line${res.data.lines === 1 ? "" : "s"}, ${rupees(res.data.total)} taken as advance recovery.` : "No open recoveries match this month's lines.");
    });
  }

  useEffect(() => {
    setLoaded(false);
    setError(null);
    setMessage(nextMessage.current);
    nextMessage.current = null;
    startTransition(async () => {
      const res = await getSalaryMonth(key);
      if (res.success) applyMonth(res.data);
      else if (res.success === false) setError(res.error);
      setLoaded(true);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const visible = useMemo(() => {
    const text = search.trim().toLowerCase();
    return (month?.entries ?? []).filter(
      (e) =>
        (!onlyProblems || e.errors.length || e.warnings.length) &&
        (!onlyDuplicates || e.duplicate) &&
        (!text || `${e.name} ${e.accountNo} ${e.ifsc} ${e.onBehalfOf} ${e.note}`.toLowerCase().includes(text))
    );
  }, [month, search, onlyProblems, onlyDuplicates]);

  // Sorted on saved values, so a line does not jump away while someone is typing in it.
  const { sorted, sortKey, sortDir, onSort } = useSort(
    visible,
    (row, sort) => {
      if (sort === "problems") return row.errors.length * 100 + row.warnings.length;
      if (sort === "note") return `${row.duplicate ? "0" : "1"}${row.note}`;
      const value = (row as Record<string, unknown>)[sort];
      return typeof value === "number" ? value : String(value ?? "");
    },
    "lineNo"
  );
  const header = { activeKey: sortKey, dir: sortDir, onSort };

  const totals = useMemo(() => {
    const entries = month?.entries ?? [];
    const netOf = (e: Entry) => (drafts[e.id] ? computeNetPay(numbersOf(drafts[e.id])) : e.netPay);
    const sum = (list: Entry[], pick: (e: Entry) => number) => list.reduce((total, e) => total + pick(e), 0);
    const axis = entries.filter((e) => isAxis(e.ifsc));
    const other = entries.filter((e) => !isAxis(e.ifsc));
    return {
      lines: entries.length,
      net: sum(entries, netOf),
      arrears: sum(entries, (e) => (drafts[e.id] ? numbersOf(drafts[e.id]).arrears : e.arrears)),
      advance: sum(entries, (e) => (drafts[e.id] ? numbersOf(drafts[e.id]).advanceRecovery : e.advanceRecovery)),
      earned: sum(entries, (e) => (drafts[e.id] ? computeEarned(numbersOf(drafts[e.id]).salary, numbersOf(drafts[e.id]).workingDays, numbersOf(drafts[e.id]).daysPresent) : e.earned)),
      axisCount: axis.length,
      axisTotal: sum(axis, netOf),
      otherCount: other.length,
      otherTotal: sum(other, netOf),
      errors: entries.filter((e) => e.errors.length).length,
      warnings: entries.filter((e) => e.warnings.length).length,
      duplicates: entries.filter((e) => e.duplicate).length,
    };
  }, [month, drafts]);

  function edit(entry: Entry, field: keyof Draft, value: string) {
    setDrafts((current) => ({ ...current, [entry.id]: { ...(current[entry.id] ?? draftOf(entry)), [field]: value } }));
  }

  function saveAll() {
    if (!month) return;
    const edits: EntryEdit[] = dirtyIds.map((id) => ({ id, ...drafts[id], ...numbersOf(drafts[id]) }));
    run(() => saveSalaryEntries(month.id, edits), "Changes saved.");
  }

  function needsSave(): boolean {
    if (!dirtyIds.length) return false;
    setError("Save your changes first.");
    return true;
  }

  /** The Excel in the owner's layout; before a month starts it holds the staff list to fill. */
  function downloadSheet() {
    if (month && dirtyIds.length) setMessage("The Excel has the saved lines. Save your changes first to include them.");
    startTransition(async () => {
      const res = await downloadSalarySheet(key, Number(newWorkingDays));
      if (res.success) downloadBase64(res.data.fileName, res.data.base64);
      else if (res.success === false) setError(res.error);
    });
  }

  function showChanges() {
    if (!month) return;
    if (changes) {
      setChanges(null);
      return;
    }
    startTransition(async () => {
      const res = await getSalaryChanges(month.id);
      if (res.success) setChanges(res.data);
      else if (res.success === false) setError(res.error);
    });
  }

  function makeBankFiles(againReason?: string) {
    if (!month) return;
    setError(null);
    setMessage(null);
    startTransition(async () => {
      const res = await createSalaryBankFiles(month.id, { payDate, debitAccount, againReason });
      if (res.success === false) {
        setError(res.error);
        return;
      }
      res.data.files.forEach((file) => downloadBase64(file.fileName, file.base64));
      applyMonth(res.data.month);
      setMessage(`Bank files created: ${res.data.files.map((f) => `${f.fileName} (${f.rowCount} payments, ${rupees(f.total)}, ${f.firstReference} to ${f.lastReference})`).join("; ")}.`);
    });
  }

  function redownload(fileId: string) {
    startTransition(async () => {
      const res = await downloadSalaryBankFile(fileId);
      if (res.success) downloadBase64(res.data.fileName, res.data.base64);
      else if (res.success === false) setError(res.error);
    });
  }

  function askIfsc(entry: Entry) {
    if (!month) return;
    setAsk({
      title: `Correct IFSC for ${entry.name}`,
      message: `Account ${entry.accountNo}. Now: ${entry.ifsc || "blank"}. Your code is used even if the online list does not have it, and the change is recorded.`,
      label: "Correct IFSC",
      initial: entry.suggestion || entry.ifsc,
      confirmText: "Use this IFSC",
      onConfirm: (code) => run(() => approveSalaryIfsc(month.id, entry.id, code), `IFSC corrected for ${entry.name}.`),
    });
  }

  function askSecondLine(entry: Entry) {
    if (!month) return;
    setAsk({
      title: `Add another line for ${entry.name}`,
      message: "For a second salary this month. The new line pays to the same account, and you can then type its salary and days.",
      label: "Why (for example: second salary, covering another duty)",
      confirmText: "Add line",
      onConfirm: (note) => run(() => addSalaryLine(month.id, { copyFromEntryId: entry.id, note }), `Line added for ${entry.name}. Type its salary at the bottom of the sheet.`),
    });
  }

  function askRemove(entry: Entry) {
    if (!month) return;
    setAsk({
      title: `Remove ${entry.name} from this month`,
      message: "Only this month's line is removed. Staff details stay as they are.",
      label: "Why",
      confirmText: "Remove line",
      onConfirm: (note) => run(() => removeSalaryLine(month.id, entry.id, note), `${entry.name} removed from this month.`),
    });
  }

  function askWorkingDays() {
    if (!month || needsSave()) return;
    setAsk({
      title: "Working days for everyone",
      message: "Anyone at full days stays at full days. Anyone with fewer days keeps the days typed for them.",
      label: "Working days",
      initial: String(month.workingDays),
      confirmText: "Change",
      onConfirm: (value) => run(() => setSalaryMonthWorkingDays(month.id, Number(value)), "Working days changed."),
    });
  }

  function askMakeAgain() {
    if (!month) return;
    const total = month.bankFiles.reduce((sum, f) => sum + f.total, 0);
    setAsk({
      title: "Make a second set of bank files?",
      message: `This run already has ${month.bankFiles.length} bank file${month.bankFiles.length === 1 ? "" : "s"} (${rupees(total)}). A new set gets new references, so the bank accepts it and pays everyone in it again. Only do this if the earlier files were NOT uploaded, or the bank rejected them. To get the same files again, use Download instead.`,
      label: "Why a new set is needed (for example: earlier file rejected by the bank)",
      confirmText: "Yes, make a new set",
      onConfirm: (reason) => makeBankFiles(reason),
    });
  }

  function askReopen() {
    if (!month) return;
    const wasApproved = month.status === "APPROVED";
    if (!wasApproved && !canApprove) return;
    const files = month.bankFiles;
    setAsk({
      title: wasApproved ? "Unlock this month" : "Send back for changes",
      message: wasApproved
        ? [
            "The month opens for changes, for example to load a corrected file. The Owner must approve it again before new bank files can be made.",
            files.length
              ? `Bank files were already made for this month (${files.length} file${files.length === 1 ? "" : "s"}, ${rupees(files.reduce((sum, f) => sum + f.total, 0))}). If they were already uploaded to the bank, those people are paid: new bank files would pay them again.`
              : "",
          ]
            .filter(Boolean)
            .join(" ")
        : undefined,
      label: "Reason (for example: corrected file from the branch)",
      confirmText: wasApproved ? "Unlock" : "Send back",
      onConfirm: (reason) => run(() => reopenSalaryMonth(month.id, reason), wasApproved ? "Month unlocked." : "Sent back."),
    });
  }

  useEffect(() => {
    if (!month || locked) return;
    listSalaryEmployees().then((res) => {
      if (res.success) setEmployees(res.data);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month?.id, locked]);

  const notOnSheet = employees.filter((e) => e.active && e.staffGroup === key.staffGroup && !month?.entries.some((entry) => entry.employeeId === e.id));
  const blocked = totals.errors > 0;

  return (
    <div style={{ display: "grid", gap: 14, minWidth: 0 }}>
      {ask && <AskDialog request={ask} onClose={() => setAsk(null)} />}

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "end" }} data-tour="salary-month">
        <label style={labelStyle}>
          Group
          <select value={key.staffGroup} onChange={(e) => setKey({ ...key, staffGroup: e.target.value as StaffGroup, runNo: 1 })} style={inputStyle}>
            <option value="STAFF">Staff</option>
            <option value="SUB_STAFF">Sub staff</option>
          </select>
        </label>
        <label style={labelStyle}>
          Salary month
          <select value={key.month} onChange={(e) => setKey({ ...key, month: Number(e.target.value), runNo: 1 })} style={inputStyle}>
            {MONTH_NAMES.map((name, i) => (
              <option key={name} value={i + 1}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label style={labelStyle}>
          Year
          <input type="number" value={key.year} onChange={(e) => setKey({ ...key, year: Number(e.target.value) || key.year, runNo: 1 })} style={{ ...inputStyle, width: 90 }} />
        </label>
        {month && month.runs.length > 1 && (
          <label style={labelStyle} data-tour="salary-runs">
            Payment run
            <select value={key.runNo ?? 1} onChange={(e) => setKey({ ...key, runNo: Number(e.target.value) })} style={{ ...inputStyle, maxWidth: 380 }}>
              {month.runs.map((r) => (
                <option key={r.runNo} value={r.runNo}>
                  Run {r.runNo}: {r.label}, {r.lines} lines, {rupees(r.total)}, {STATUS_TEXT[r.status].toLowerCase()}
                </option>
              ))}
            </select>
          </label>
        )}
        <SheetLoader current={key} onLoaded={(loadedKey, loadedMonth, summary) => {
          const text = `${summary} Lines paid above or below the days calculation have a reason to confirm.`;
          if (loadedKey.year === key.year && loadedKey.month === key.month && loadedKey.staffGroup === key.staffGroup) {
            applyMonth(loadedMonth);
            setMessage(text);
          } else {
            nextMessage.current = text;
            setKey(loadedKey);
          }
        }} />
        {month && (
          <>
            <button type="button" onClick={() => run(() => checkSalaryMonthIfsc(key), "IFSC codes checked online.")} disabled={isPending} style={buttonStyle} data-tour="salary-ifsc">
              Check IFSC codes
            </button>
            <button type="button" onClick={downloadSheet} disabled={isPending} style={buttonStyle} data-tour="salary-download">
              Download Excel
            </button>
            <button type="button" onClick={showChanges} style={buttonStyle}>
              {changes ? "Hide changes" : "Changes"}
            </button>
          </>
        )}
      </div>

      {error && <Banner kind="error">{error}</Banner>}
      {message && <Banner kind="ok">{message}</Banner>}

      {loaded && !month && !isPending && (
        <div style={{ ...cardStyle, display: "grid", gap: 12 }}>
          <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: "#111827" }}>
            {GROUP_LABELS[key.staffGroup]} salaries for {MONTH_NAMES[key.month - 1]} {key.year} are not started yet
          </h3>
          <p style={{ margin: 0, fontSize: 14, color: "#374151" }}>Start from the staff details, or download the Excel to fill (the staff list with Days Present blank) and load it back with Load salary sheets.</p>
          <div style={{ display: "flex", gap: 10, alignItems: "end", flexWrap: "wrap" }}>
            <label style={labelStyle}>
              Working days
              <input type="number" min={1} value={newWorkingDays} onChange={(e) => setNewWorkingDays(e.target.value)} style={{ ...inputStyle, width: 100 }} />
            </label>
            <button type="button" onClick={() => run(() => startSalaryMonth(key, Number(newWorkingDays)), "Month started. Everyone is at full days: type days present for anyone who was away.")} style={primaryButtonStyle}>
              Start this month
            </button>
            <button type="button" onClick={downloadSheet} disabled={isPending} style={buttonStyle}>
              Download Excel to fill
            </button>
          </div>
        </div>
      )}

      {month && (
        <>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }} data-tour="salary-summary">
            <StatCard label={month.runs.length > 1 ? `To pay in run ${month.runNo}` : "To pay"} value={rupees(totals.net)} detail={`${totals.lines} lines. ${STATUS_TEXT[month.status]}${month.runs.length > 1 ? `. ${month.runLabel || (month.runNo === 1 ? "Main salary" : `Run ${month.runNo}`)}` : ""}`} />
            <StatCard label="Arrears" value={rupees(totals.arrears)} />
            <StatCard label="Advance recovery" value={rupees(totals.advance)} />
            <StatCard label="Axis file" value={rupees(totals.axisTotal)} detail={`${totals.axisCount} payments`} />
            <StatCard label="Other banks file" value={rupees(totals.otherTotal)} detail={`${totals.otherCount} payments`} />
            <StatCard label="To fix" value={String(totals.errors)} detail={`${totals.warnings} to look at`} tone={totals.errors ? "bad" : "good"} />
            <StatCard label="Duplicates" value={String(totals.duplicates)} detail={totals.duplicates ? "Lines in orange: check the reason" : "Every account and name once"} tone={totals.duplicates ? "bad" : "good"} />
          </div>

          {changes && (
            <div style={{ ...cardStyle, padding: 0, overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, textAlign: "left" }}>
                <thead>
                  <tr style={{ borderBottom: "1px solid #e5e7eb" }}>
                    {["S.No", "When", "Who", "Person", "What", "Old", "New", "Note"].map((head) => (
                      <th key={head} style={thStyle}>
                        {head}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {changes.map((c, i) => (
                    <tr key={c.id} style={{ borderBottom: "1px solid #f1f5f9" }}>
                      <td style={tdStyle}>{i + 1}</td>
                      <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{new Date(c.changedAt).toLocaleString("en-IN")}</td>
                      <td style={tdStyle}>{c.changedBy}</td>
                      <td style={tdStyle}>{c.personName}</td>
                      <td style={tdStyle}>{c.field}</td>
                      <td style={tdStyle}>{c.oldValue}</td>
                      <td style={tdStyle}>{c.newValue}</td>
                      <td style={tdStyle}>{c.note}</td>
                    </tr>
                  ))}
                  {!changes.length && (
                    <tr>
                      <td colSpan={8} style={{ ...tdStyle, textAlign: "center", color: "#4b5563" }}>
                        No changes yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}

          {month.unlockReason && month.status !== "APPROVED" && (
            <Banner kind="warn">
              Unlocked{month.unlockedBy ? ` by ${month.unlockedBy}` : ""}: {month.unlockReason}
            </Banner>
          )}
          {month.status !== "APPROVED" && month.bankFiles.length > 0 && (
            <Banner kind="error">
              Bank files were already made for this month ({month.bankFiles.length} file{month.bankFiles.length === 1 ? "" : "s"}, {rupees(month.bankFiles.reduce((sum, f) => sum + f.total, 0))}, last on{" "}
              {new Date(month.bankFiles[0].createdAt).toLocaleDateString("en-IN")}). If those were uploaded to the bank, everyone in them is already paid: after approval, upload only the new files, and only if nobody is paid twice.
            </Banner>
          )}

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
            <input placeholder="Search name, account, IFSC, reason" value={search} onChange={(e) => setSearch(e.target.value)} style={{ ...inputStyle, flex: "1 1 220px" }} />
            <label style={{ fontSize: 14, color: "#1f2937", display: "flex", gap: 6, alignItems: "center" }}>
              <input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} />
              Only lines with problems
            </label>
            <label style={{ fontSize: 14, color: "#1f2937", display: "flex", gap: 6, alignItems: "center" }}>
              <input type="checkbox" checked={onlyDuplicates} onChange={(e) => setOnlyDuplicates(e.target.checked)} />
              Only duplicates
            </label>
            {!locked && (
              <>
                <button type="button" onClick={askWorkingDays} style={buttonStyle}>
                  Working days: {month.workingDays}
                </button>
                {notOnSheet.length > 0 && (
                  <select
                    value=""
                    aria-label="Add staff to this month"
                    style={inputStyle}
                    onChange={(e) => {
                      const person = notOnSheet.find((p) => p.id === e.target.value);
                      if (person) run(() => addSalaryLine(month.id, { employeeId: person.id, note: "Added to this month" }), `${person.name} added.`);
                    }}
                  >
                    <option value="">+ Add staff to this month</option>
                    {notOnSheet.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                )}
                {month.runNo === 1 && (
                  <button type="button" onClick={applyRecoveriesNow} disabled={isPending} style={buttonStyle} data-tour="salary-recover" title="Take open recoveries (Recoveries tab) as advance recovery">
                    Apply recoveries
                  </button>
                )}
                <button type="button" onClick={saveAll} disabled={!dirtyIds.length || isPending} style={{ ...primaryButtonStyle, opacity: dirtyIds.length ? 1 : 0.5 }} data-tour="salary-save">
                  {isPending ? "Working…" : `Save changes${dirtyIds.length ? ` (${dirtyIds.length})` : ""}`}
                </button>
              </>
            )}
          </div>

          <div style={{ ...cardStyle, padding: 0, overflowX: "auto" }} data-tour="salary-table">
            <table style={{ width: "100%", minWidth: 1500, borderCollapse: "collapse", fontSize: 13, textAlign: "left" }}>
              <thead>
                <tr style={{ borderBottom: "1px solid #e5e7eb" }}>
                  <th style={thStyle}>S.No</th>
                  <SortHeader {...header} label="Name" sortKey="name" />
                  <SortHeader {...header} label="Branch" sortKey="branchLabel" />
                  <SortHeader {...header} label="Account" sortKey="accountNo" />
                  <SortHeader {...header} label="IFSC" sortKey="ifsc" />
                  <SortHeader {...header} label="Salary" sortKey="salary" />
                  <SortHeader {...header} label="Working" sortKey="workingDays" />
                  <SortHeader {...header} label="Present" sortKey="daysPresent" />
                  <SortHeader {...header} label="For days" sortKey="earned" />
                  <SortHeader {...header} label="Arrears" sortKey="arrears" />
                  <SortHeader {...header} label="Advance recovery" sortKey="advanceRecovery" />
                  <SortHeader {...header} label="Net pay" sortKey="netPay" />
                  <SortHeader {...header} label="On behalf of" sortKey="onBehalfOf" />
                  <SortHeader {...header} label="Reason" sortKey="note" />
                  <SortHeader {...header} label="Check" sortKey="problems" />
                  {!locked && <th style={thStyle} />}
                </tr>
              </thead>
              <tbody>
                {sorted.map((entry, i) => {
                  const draft = drafts[entry.id] ?? draftOf(entry);
                  const numbers = numbersOf(draft);
                  const input = (field: keyof Draft, width: number, extra?: React.InputHTMLAttributes<HTMLInputElement>) => (
                    <input aria-label={`${field} for ${entry.name}`} disabled={locked} value={draft[field]} onChange={(e) => edit(entry, field, e.target.value)} style={{ ...cell, width, background: locked ? "#f8fafc" : "#ffffff" }} {...extra} />
                  );
                  const number = (field: keyof Draft, width: number) => input(field, width, { type: "number", min: 0, step: "any" });
                  return (
                    <tr key={entry.id} style={{ borderBottom: "1px solid #f1f5f9", background: entry.duplicate ? "#fce4d6" : undefined }}>
                      <td style={tdStyle}>{i + 1}</td>
                      <td style={tdStyle}>{input("name", 170)}</td>
                      <td style={tdStyle}>{input("branchLabel", 90, { list: "salary-month-branches" })}</td>
                      <td style={tdStyle}>{input("accountNo", 145)}</td>
                      <td style={tdStyle}>
                        {input("ifsc", 115, { title: entry.bankName })}
                        {entry.bankName && <div style={{ fontSize: 11, color: "#4b5563", marginTop: 2, maxWidth: 150 }}>{entry.bankName}</div>}
                      </td>
                      <td style={tdStyle}>{number("salary", 85)}</td>
                      <td style={tdStyle}>{number("workingDays", 58)}</td>
                      <td style={tdStyle}>{number("daysPresent", 58)}</td>
                      <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{rupees(computeEarned(numbers.salary, numbers.workingDays, numbers.daysPresent))}</td>
                      <td style={tdStyle}>{number("arrears", 80)}</td>
                      <td style={tdStyle}>
                        {number("advanceRecovery", 80)}
                        {entry.recoveryAmount > 0 && <div style={{ fontSize: 11, color: "#b45309", marginTop: 2, whiteSpace: "nowrap" }}>incl. {rupees(entry.recoveryAmount)} recovery</div>}
                      </td>
                      <td style={{ ...tdStyle, fontWeight: 700, whiteSpace: "nowrap" }}>{rupees(computeNetPay(numbers))}</td>
                      <td style={tdStyle}>{input("onBehalfOf", 130, { placeholder: "Staff with no account" })}</td>
                      <td style={{ ...tdStyle, minWidth: 200 }}>
                        {input("note", 200, { placeholder: "Reason (can be blank)" })}
                        {entry.duplicate && <div style={{ color: "#9f1239", fontWeight: 700, fontSize: 12, marginTop: 3, maxWidth: 260 }}>{entry.duplicate}</div>}
                      </td>
                      <td style={{ ...tdStyle, minWidth: 200 }}>
                        {entry.errors.map((text) => (
                          <div key={text} style={{ color: "#b91c1c", fontWeight: 600 }}>
                            {text}
                          </div>
                        ))}
                        {entry.warnings.map((text) => (
                          <div key={text} style={{ color: "#92400e" }}>
                            {text}
                          </div>
                        ))}
                        {!locked && (entry.errors.some((t) => t.includes("IFSC") || t.includes("bank code")) || entry.suggestion) && (
                          <button type="button" onClick={() => askIfsc(entry)} style={{ ...buttonStyle, padding: "3px 8px", fontSize: 12, marginTop: 4 }}>
                            {entry.suggestion ? `Use ${entry.suggestion}?` : "Correct IFSC"}
                          </button>
                        )}
                        {!entry.errors.length && !entry.warnings.length && <span style={{ color: "#15803d", fontWeight: 600 }}>OK</span>}
                      </td>
                      {!locked && (
                        <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>
                          <button type="button" title="Add a second salary line" onClick={() => askSecondLine(entry)} style={{ ...buttonStyle, padding: "3px 8px", fontSize: 12, marginRight: 4 }}>
                            + Line
                          </button>
                          <button type="button" title="Remove this line" onClick={() => askRemove(entry)} style={{ ...buttonStyle, padding: "3px 8px", fontSize: 12 }}>
                            Remove
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr style={{ borderTop: "2px solid #cbd5e1", fontWeight: 700, background: "#f1f5f9" }}>
                  <td style={tdStyle} colSpan={8}>
                    Total
                  </td>
                  <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{rupees(totals.earned)}</td>
                  <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{rupees(totals.arrears)}</td>
                  <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{rupees(totals.advance)}</td>
                  <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{rupees(totals.net)}</td>
                  <td style={tdStyle} colSpan={locked ? 3 : 4} />
                </tr>
              </tfoot>
            </table>
            <datalist id="salary-month-branches">
              {branches.map((b) => (
                <option key={b} value={b} />
              ))}
            </datalist>
          </div>

          <div style={{ ...cardStyle, display: "grid", gap: 12 }} data-tour="salary-approve">
            <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: "#111827" }}>Approval: {STATUS_TEXT[month.status]}</h3>
            {month.submittedBy && <div style={{ fontSize: 14, color: "#374151" }}>Sent by {month.submittedBy}{month.submittedAt ? ` on ${new Date(month.submittedAt).toLocaleString("en-IN")}` : ""}.</div>}
            {month.approvedBy && <div style={{ fontSize: 14, color: "#374151" }}>Approved by {month.approvedBy}{month.approvedAt ? ` on ${new Date(month.approvedAt).toLocaleString("en-IN")}` : ""}.</div>}
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              {month.status === "DRAFT" && !canApprove && (
                <button type="button" onClick={() => !needsSave() && run(() => submitSalaryMonth(month.id), "Sent to the Owner.")} style={primaryButtonStyle}>
                  Send to Owner
                </button>
              )}
              {month.status !== "APPROVED" && canApprove && (
                <button type="button" disabled={blocked} onClick={() => !needsSave() && run(() => approveSalaryMonth(month.id), "Approved and locked. You can now make the bank files.")} style={{ ...greenButtonStyle, opacity: blocked ? 0.5 : 1 }}>
                  Approve and lock
                </button>
              )}
              {(month.status === "APPROVED" || (canApprove && month.status === "SUBMITTED")) && (
                <button type="button" onClick={askReopen} style={buttonStyle}>
                  {month.status === "APPROVED" ? "Unlock to change" : "Send back"}
                </button>
              )}
              {month.status !== "APPROVED" && !canApprove && month.status === "SUBMITTED" && <span style={{ fontSize: 14, color: "#374151", alignSelf: "center" }}>You can still correct lines until the Owner approves.</span>}
            </div>
            {blocked && canApprove && month.status !== "APPROVED" && <div style={{ fontSize: 14, color: "#b91c1c" }}>Fix the {totals.errors} lines marked in red first.</div>}
          </div>

          {canApprove && (
            <div style={{ ...cardStyle, display: "grid", gap: 12 }} data-tour="salary-bank">
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: "#111827" }}>Bank files</h3>
              {month.status !== "APPROVED" ? (
                <div style={{ fontSize: 14, color: "#374151" }}>Approve this month first. Bank files are only made from a locked sheet.</div>
              ) : (
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "end" }}>
                  <label style={labelStyle}>
                    Payment date
                    <input type="date" min={today} value={payDate} onChange={(e) => setPayDate(e.target.value)} style={inputStyle} />
                  </label>
                  <label style={labelStyle}>
                    Debit account
                    <input value={debitAccount} onChange={(e) => setDebitAccount(e.target.value)} style={{ ...inputStyle, width: 190 }} />
                  </label>
                  {month.bankFiles.length === 0 ? (
                    <button type="button" disabled={isPending} onClick={() => makeBankFiles()} style={primaryButtonStyle}>
                      {isPending ? "Working…" : "Create Axis and other bank files"}
                    </button>
                  ) : (
                    <button type="button" disabled={isPending} onClick={askMakeAgain} style={{ ...buttonStyle, color: "#b91c1c", borderColor: "#fca5a5" }}>
                      Make a new set anyway…
                    </button>
                  )}
                </div>
              )}
              {month.bankFiles.length > 0 && month.status === "APPROVED" && (
                <Banner kind="warn">
                  Bank files are already made for this run. To get them again, use <strong>Download</strong> below: it gives the same files with the same references. Never upload two sets for the same run, because the bank pays everyone again.
                </Banner>
              )}
              {month.bankFiles.length > 0 && (
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, textAlign: "left" }}>
                    <thead>
                      <tr style={{ borderBottom: "1px solid #e5e7eb" }}>
                        {["S.No", "File", "Payments", "Total", "Pay date", "References", "Made by", ""].map((head) => (
                          <th key={head} style={thStyle}>
                            {head}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {month.bankFiles.map((file, i) => (
                        <tr key={file.id} style={{ borderBottom: "1px solid #f1f5f9" }}>
                          <td style={tdStyle}>{i + 1}</td>
                          <td style={{ ...tdStyle, fontWeight: 600 }}>{file.fileName}</td>
                          <td style={tdStyle}>{file.rowCount}</td>
                          <td style={tdStyle}>{rupees(file.total)}</td>
                          <td style={tdStyle}>{file.payDate.split("-").reverse().join("/")}</td>
                          <td style={tdStyle}>
                            {file.firstReference} to {file.lastReference}
                          </td>
                          <td style={tdStyle}>
                            {file.createdBy}, {new Date(file.createdAt).toLocaleString("en-IN")}
                          </td>
                          <td style={tdStyle}>
                            <button type="button" onClick={() => redownload(file.id)} style={{ ...buttonStyle, padding: "3px 8px", fontSize: 12 }}>
                              Download
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
