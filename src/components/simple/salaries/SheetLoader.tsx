"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { applySalarySheet, getSalaryMonth, previewSalarySheet, type MonthKey } from "@/lib/actions/simple/salary-actions";
import { DEFAULT_WORKING_DAYS, findDuplicates, GROUP_LABELS, MONTH_NAMES, normalizeIfsc, rupees, type StaffGroup } from "@/lib/salary/core";
import { tdStyle, thStyle } from "../table-helpers";
import { Banner, buttonStyle, cardStyle, inputStyle, labelStyle, primaryButtonStyle } from "./salary-ui";

type PreviewResult = Awaited<ReturnType<typeof previewSalarySheet>>;
type SheetPart = Extract<PreviewResult, { success: true }>["data"]["parts"][number];
type ApplyResult = Awaited<ReturnType<typeof applySalarySheet>>;
type LoadedMonth = Extract<ApplyResult, { success: true }>["data"];
type Part = { id: string; file: File; sheet: SheetPart; group: StaffGroup };
type Existing = { lines: number; approved: boolean };

const DUP_BG = "#fce4d6";
const GROUPS: StaffGroup[] = ["STAFF", "SUB_STAFF"];

/**
 * Choose one or more salary sheets (for example the Axis and the non-Axis file), see every
 * line read with duplicates marked and their reason, then load each group into its month.
 */
export function SheetLoader({ current, onLoaded }: { current: MonthKey; onLoaded: (key: MonthKey, month: LoadedMonth, summary: string) => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [parts, setParts] = useState<Part[]>([]);
  const [period, setPeriod] = useState({ year: current.year, month: current.month });
  const [existing, setExisting] = useState<Partial<Record<StaffGroup, Existing>>>({});
  const [onlyDuplicates, setOnlyDuplicates] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  async function readFile(file: File, chosen?: { sheetName: string; amountCol: number }) {
    const form = new FormData();
    form.append("file", file);
    if (chosen) {
      form.append("sheetName", chosen.sheetName);
      form.append("amountCol", String(chosen.amountCol));
    }
    return previewSalarySheet(form);
  }

  function addFiles(files: File[]) {
    setError(null);
    startTransition(async () => {
      const added: Part[] = [];
      const problems: string[] = [];
      for (const file of files) {
        const res = await readFile(file);
        if (res.success === false) {
          problems.push(`${file.name}: ${res.error}`);
          continue;
        }
        res.data.parts.forEach((sheet) => added.push({ id: `${file.name}|${sheet.sheetName}|${Date.now()}|${added.length}`, file, sheet, group: sheet.group }));
      }
      if (problems.length) setError(problems.join(" "));
      if (!added.length) return;
      setParts((before) => {
        if (!before.length) {
          const dated = added.find((p) => p.sheet.month);
          setPeriod({ year: dated?.sheet.year ?? added.find((p) => p.sheet.year)?.sheet.year ?? current.year, month: dated?.sheet.month ?? current.month });
        }
        return [...before, ...added];
      });
    });
  }

  function changeAmountColumn(part: Part, amountCol: number) {
    startTransition(async () => {
      const res = await readFile(part.file, { sheetName: part.sheet.sheetName, amountCol });
      if (res.success === false) {
        setError(res.error);
        return;
      }
      const sheet = res.data.parts.find((s) => s.sheetName === part.sheet.sheetName);
      if (sheet) setParts((list) => list.map((p) => (p.id === part.id ? { ...p, sheet } : p)));
    });
  }

  function close() {
    setParts([]);
    setError(null);
    setOnlyDuplicates(false);
    if (fileRef.current) fileRef.current.value = "";
  }

  const groups = useMemo(() => GROUPS.filter((g) => parts.some((p) => p.group === g)), [parts]);

  // What is already in the months these files would replace.
  useEffect(() => {
    if (!groups.length) return;
    let stale = false;
    Promise.all(groups.map((g) => getSalaryMonth({ ...period, staffGroup: g }).then((res) => [g, res] as const))).then((results) => {
      if (stale) return;
      const next: Partial<Record<StaffGroup, Existing>> = {};
      for (const [g, res] of results) if (res.success && res.data) next[g] = { lines: res.data.entries.length, approved: res.data.status === "APPROVED" };
      setExisting(next);
    });
    return () => {
      stale = true;
    };
  }, [groups, period]);

  // Every line from every file, in file order, with duplicates found across all of them.
  const lines = useMemo(() => {
    const all = parts.flatMap((part) => part.sheet.rows.filter((row) => row.netPay > 0 || row.problems.length).map((row) => ({ part, row })));
    const reasons = findDuplicates(all.map(({ row }, i) => ({ name: row.name, accountNo: row.accountNo, where: `S.No ${i + 1} (${row.name}, ₹${row.netPay.toLocaleString("en-IN")})` })));
    return all.map((line, i) => ({ ...line, sno: i + 1, duplicate: reasons[i] }));
  }, [parts]);

  const duplicateLines = lines.filter((l) => l.duplicate);
  const sameAccountLines = duplicateLines.filter((l) => l.duplicate.includes("same account")).length;
  const sameNameLines = duplicateLines.filter((l) => l.duplicate.includes("Duplicate name")).length;
  const shown = onlyDuplicates ? duplicateLines : lines;
  const blockedGroups = groups.filter((g) => existing[g]?.approved);
  const total = lines.reduce((sum, l) => sum + l.row.netPay, 0);

  function load() {
    if (!parts.length || blockedGroups.length) return;
    setError(null);
    startTransition(async () => {
      const done: string[] = [];
      let shownKey: MonthKey | null = null;
      let shownMonth: LoadedMonth | null = null;
      for (const g of groups) {
        const rows = parts.filter((p) => p.group === g).flatMap((p) => p.sheet.rows.filter((row) => row.netPay > 0));
        if (!rows.length) continue;
        const key: MonthKey = { ...period, staffGroup: g };
        const res = await applySalarySheet(key, rows, rows.find((row) => row.workingDays)?.workingDays ?? DEFAULT_WORKING_DAYS);
        if (res.success === false) {
          setError(`${GROUP_LABELS[g]}: ${res.error}${done.length ? ` (${done.join(" and ")} already loaded.)` : ""}`);
          return;
        }
        done.push(`${GROUP_LABELS[g]} (${rows.length} lines)`);
        if (!shownKey || g === current.staffGroup) {
          shownKey = key;
          shownMonth = res.data;
        }
      }
      close();
      if (shownKey) onLoaded(shownKey, shownMonth, `Loaded ${done.join(" and ")} for ${MONTH_NAMES[period.month - 1]} ${period.year}.`);
    });
  }

  return (
    <>
      <input
        ref={fileRef}
        type="file"
        multiple
        accept=".xlsx,.xls"
        aria-label="Salary sheet files"
        style={{ display: "none" }}
        onChange={(event) => {
          const chosen = Array.from(event.target.files ?? []);
          if (chosen.length) addFiles(chosen);
          event.target.value = "";
        }}
      />
      <button type="button" onClick={() => fileRef.current?.click()} style={buttonStyle} data-tour="salary-load">
        {isPending && !parts.length ? "Reading…" : "Load salary sheets"}
      </button>
      {error && !parts.length && (
        <div style={{ flexBasis: "100%" }}>
          <Banner kind="error">{error}</Banner>
        </div>
      )}

      {parts.length > 0 && (
        <div style={{ position: "fixed", inset: 0, zIndex: 1400, background: "rgba(15, 23, 42, 0.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div style={{ ...cardStyle, width: "min(1280px, 100%)", maxHeight: "92vh", overflow: "auto", display: "grid", gap: 12 }}>
            <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: "#111827" }}>
              Check what was read from {parts.length === 1 ? parts[0].file.name : `${new Set(parts.map((p) => p.file)).size} files`}
            </h3>
            {error && <Banner kind="error">{error}</Banner>}

            <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "end" }}>
              <label style={labelStyle}>
                Salary month
                <select value={period.month} onChange={(e) => setPeriod({ ...period, month: Number(e.target.value) })} style={inputStyle}>
                  {MONTH_NAMES.map((name, i) => (
                    <option key={name} value={i + 1}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label style={labelStyle}>
                Year
                <input type="number" value={period.year} onChange={(e) => setPeriod({ ...period, year: Number(e.target.value) || period.year })} style={{ ...inputStyle, width: 90 }} />
              </label>
              <button type="button" disabled={isPending} onClick={() => fileRef.current?.click()} style={buttonStyle}>
                {isPending ? "Reading…" : "+ Add more files"}
              </button>
            </div>

            <div style={{ overflowX: "auto", border: "1px solid #e5e7eb", borderRadius: 8 }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14, textAlign: "left" }}>
                <thead>
                  <tr style={{ borderBottom: "1px solid #e5e7eb" }}>
                    {["S.No", "File", "Sheet", "Group", "People", "Total", "Amount paid is in", ""].map((head) => (
                      <th key={head} style={thStyle}>
                        {head}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {parts.map((part, i) => {
                    const partTotal = part.sheet.rows.reduce((sum, row) => sum + row.netPay, 0);
                    const matches = part.sheet.sheetTotal === null || part.sheet.sheetTotal === partTotal;
                    return (
                      <tr key={part.id} style={{ borderBottom: "1px solid #f1f5f9" }}>
                        <td style={tdStyle}>{i + 1}</td>
                        <td style={{ ...tdStyle, fontWeight: 600 }}>{part.file.name}</td>
                        <td style={tdStyle}>{part.sheet.sheetName}</td>
                        <td style={tdStyle}>
                          <select aria-label={`Group for ${part.file.name}`} value={part.group} onChange={(e) => setParts((list) => list.map((p) => (p.id === part.id ? { ...p, group: e.target.value as StaffGroup } : p)))} style={inputStyle}>
                            {GROUPS.map((g) => (
                              <option key={g} value={g}>
                                {GROUP_LABELS[g]}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td style={tdStyle}>{part.sheet.rows.length}</td>
                        <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>
                          {rupees(partTotal)}
                          <div style={{ fontSize: 12, color: matches ? "#15803d" : "#b91c1c", fontWeight: 600 }}>
                            {part.sheet.sheetTotal === null ? "No total row on the sheet" : matches ? "Matches the sheet's total" : `Sheet's total says ${rupees(part.sheet.sheetTotal)}`}
                          </div>
                        </td>
                        <td style={tdStyle}>
                          {part.sheet.amountColumns.length > 1 ? (
                            <select aria-label={`Amount column for ${part.file.name}`} value={part.sheet.amountCol} onChange={(e) => changeAmountColumn(part, Number(e.target.value))} style={{ ...inputStyle, maxWidth: 260 }}>
                              {part.sheet.amountColumns.map((option) => (
                                <option key={option.col} value={option.col}>
                                  {option.label}
                                </option>
                              ))}
                            </select>
                          ) : (
                            part.sheet.amountColumns[0]?.label ?? ""
                          )}
                        </td>
                        <td style={tdStyle}>
                          <button type="button" onClick={() => setParts((list) => list.filter((p) => p.id !== part.id))} style={{ ...buttonStyle, padding: "3px 8px", fontSize: 12 }}>
                            Remove
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <Banner kind="info">
              {lines.length} lines, total {rupees(total)}.{" "}
              {groups.map((g) => `${GROUP_LABELS[g]}: ${lines.filter((l) => l.part.group === g).length} lines, ${rupees(lines.filter((l) => l.part.group === g).reduce((s, l) => s + l.row.netPay, 0))}`).join(". ")}.
            </Banner>
            <Banner kind={duplicateLines.length ? "warn" : "ok"}>
              {duplicateLines.length
                ? `${duplicateLines.length} duplicate lines, marked in orange with the reason: ${sameAccountLines} share an account with another line, ${sameNameLines} have the same name on a different account. A second salary can be right; check each one.`
                : "No duplicates: every account and every name appears once."}
            </Banner>
            {parts.flatMap((p) => (p.sheet.skipped.length ? [`${p.file.name}: no amount this month, left out: ${p.sheet.skipped.join(", ")}.`] : [])).map((text) => (
              <Banner key={text} kind="warn">
                {text}
              </Banner>
            ))}
            {[...new Set(parts.flatMap((p) => p.sheet.notes.map((note) => `${p.file.name}: ${note}`)))].map((note) => (
              <Banner key={note} kind="warn">
                {note}
              </Banner>
            ))}
            {blockedGroups.map((g) => (
              <Banner key={g} kind="error">
                {GROUP_LABELS[g]} for {MONTH_NAMES[period.month - 1]} {period.year} is approved and locked. The Owner must unlock it before it can be loaded again.
              </Banner>
            ))}
            {groups
              .filter((g) => existing[g] && !existing[g]!.approved && existing[g]!.lines > 0)
              .map((g) => (
                <Banner key={g} kind="warn">
                  {GROUP_LABELS[g]} for {MONTH_NAMES[period.month - 1]} {period.year} already has {existing[g]!.lines} lines. Loading replaces all of them.
                </Banner>
              ))}

            <label style={{ fontSize: 14, color: "#1f2937", display: "flex", gap: 6, alignItems: "center" }}>
              <input type="checkbox" checked={onlyDuplicates} onChange={(e) => setOnlyDuplicates(e.target.checked)} />
              Only duplicate lines
            </label>

            <div style={{ overflowX: "auto", border: "1px solid #e5e7eb", borderRadius: 8 }}>
              <table style={{ width: "100%", minWidth: 1150, borderCollapse: "collapse", fontSize: 13, textAlign: "left" }}>
                <thead>
                  <tr style={{ borderBottom: "1px solid #e5e7eb" }}>
                    {["S.No", "File", "Group", "Name", "Account", "IFSC", "Salary", "Working", "Present", "Net salary", "Reason", "Problem"].map((head) => (
                      <th key={head} style={thStyle}>
                        {head}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shown.map(({ part, row, sno, duplicate }) => (
                    <tr key={`${part.id}|${row.sourceRow}`} style={{ borderBottom: "1px solid #f1f5f9", background: duplicate ? DUP_BG : undefined }}>
                      <td style={tdStyle}>{sno}</td>
                      <td style={{ ...tdStyle, fontSize: 12, color: "#374151", maxWidth: 160 }}>{part.file.name}</td>
                      <td style={tdStyle}>{GROUP_LABELS[part.group]}</td>
                      <td style={{ ...tdStyle, fontWeight: 600 }}>{row.name}</td>
                      <td style={tdStyle}>{row.accountNo}</td>
                      <td style={tdStyle}>{normalizeIfsc(row.sheetIfsc)}</td>
                      <td style={tdStyle}>{row.salary === null ? "" : rupees(row.salary)}</td>
                      <td style={tdStyle}>{row.workingDays ?? ""}</td>
                      <td style={tdStyle}>{row.daysPresent ?? ""}</td>
                      <td style={{ ...tdStyle, fontWeight: 600, whiteSpace: "nowrap" }}>{rupees(row.netPay)}</td>
                      <td style={{ ...tdStyle, minWidth: 220 }}>
                        {row.reason && <div style={{ color: "#1f2937" }}>{row.reason}</div>}
                        {duplicate && <div style={{ color: "#9f1239", fontWeight: 700 }}>{duplicate}</div>}
                      </td>
                      <td style={{ ...tdStyle, color: "#b91c1c" }}>{row.problems.join("; ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" onClick={close} style={buttonStyle}>
                Cancel
              </button>
              <button type="button" disabled={isPending || !!blockedGroups.length || !lines.length} onClick={load} style={{ ...primaryButtonStyle, opacity: blockedGroups.length ? 0.5 : 1 }}>
                {isPending ? "Working…" : `Load into ${groups.map((g) => GROUP_LABELS[g]).join(" and ")}, ${MONTH_NAMES[period.month - 1]} ${period.year}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
