"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { applySalarySheet, getSalaryMonthRuns, previewSalarySheet, type MonthKey } from "@/lib/actions/simple/salary-actions";
import { DEFAULT_WORKING_DAYS, findDuplicates, GROUP_LABELS, MONTH_NAMES, normalizeIfsc, rupees, type StaffGroup } from "@/lib/salary/core";
import { tdStyle, thStyle } from "../table-helpers";
import { Banner, buttonStyle, cardStyle, inputStyle, labelStyle, primaryButtonStyle } from "./salary-ui";

type PreviewResult = Awaited<ReturnType<typeof previewSalarySheet>>;
type SheetPart = Extract<PreviewResult, { success: true }>["data"]["parts"][number];
type ApplyResult = Awaited<ReturnType<typeof applySalarySheet>>;
type LoadedMonth = Extract<ApplyResult, { success: true }>["data"];
type Part = { id: string; file: File; sheet: SheetPart; group: StaffGroup };
type RunsResult = Awaited<ReturnType<typeof getSalaryMonthRuns>>;
type Saved = Extract<RunsResult, { success: true }>["data"];

const STATUS = { DRAFT: "being entered", SUBMITTED: "waiting for the Owner", APPROVED: "approved" };
const runName = (g: StaffGroup, runNo: number) => `${GROUP_LABELS[g]}${runNo > 1 ? ` run ${runNo}` : ""}`;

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
  const [saved, setSaved] = useState<Saved | null>(null);
  // Per group: 0 loads the files as a new separate run; a run number replaces that run's lines.
  const [modes, setModes] = useState<Partial<Record<StaffGroup, number>>>({});
  const [runLabel, setRunLabel] = useState("");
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
    setModes({});
    setRunLabel("");
    if (fileRef.current) fileRef.current.value = "";
  }

  const groups = useMemo(() => GROUPS.filter((g) => parts.some((p) => p.group === g)), [parts]);

  // Everything already saved for this month, in both groups and every run.
  useEffect(() => {
    if (!parts.length) return;
    let stale = false;
    setSaved(null);
    getSalaryMonthRuns(period.year, period.month).then((res) => {
      if (!stale && res.success) setSaved(res.data);
    });
    return () => {
      stale = true;
    };
  }, [parts.length, period]);

  const runsOf = (g: StaffGroup) => saved?.runs[g] ?? [];
  // A month with nothing saved starts as run 1; otherwise the default is a new separate run, so nothing mixes.
  const modeOf = (g: StaffGroup) => modes[g] ?? (runsOf(g).length ? 0 : 1);
  const nextRun = (g: StaffGroup) => Math.max(0, ...runsOf(g).map((r) => r.runNo)) + 1;

  // Every line from every file, in file order, with duplicates found across them and against saved runs.
  const lines = useMemo(() => {
    const all = parts.flatMap((part) => part.sheet.rows.filter((row) => row.netPay > 0 || row.problems.length).map((row) => ({ part, row })));
    const others = (saved?.lines ?? [])
      .filter((l) => !(modeOf(l.group) === l.runNo))
      .map((l) => ({ name: l.name, accountNo: l.accountNo, where: `saved ${runName(l.group, l.runNo)}: ${l.name} (₹${l.netPay.toLocaleString("en-IN")})` }));
    const reasons = findDuplicates(
      all.map(({ row }, i) => ({ name: row.name, accountNo: row.accountNo, where: `S.No ${i + 1} (${row.name}, ₹${row.netPay.toLocaleString("en-IN")})` })),
      others
    );
    return all.map((line, i) => ({ ...line, sno: i + 1, duplicate: reasons[i] }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parts, saved, modes]);

  const duplicateLines = lines.filter((l) => l.duplicate);
  const sameAccountLines = duplicateLines.filter((l) => l.duplicate.includes("same account")).length;
  const sameNameLines = duplicateLines.filter((l) => l.duplicate.includes("Duplicate name")).length;
  const alreadySaved = duplicateLines.filter((l) => l.duplicate.includes("saved ")).length;
  const shown = onlyDuplicates ? duplicateLines : lines;
  const blockedGroups = groups.filter((g) => runsOf(g).find((r) => r.runNo === modeOf(g))?.status === "APPROVED");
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
        const res = await applySalarySheet({ ...period, staffGroup: g, runNo: modeOf(g) }, rows, rows.find((row) => row.workingDays)?.workingDays ?? DEFAULT_WORKING_DAYS, runLabel);
        if (res.success === false) {
          setError(`${GROUP_LABELS[g]}: ${res.error}${done.length ? ` (${done.join(" and ")} already loaded.)` : ""}`);
          return;
        }
        const runNo = res.data?.runNo ?? 1;
        done.push(`${runName(g, runNo)} (${rows.length} lines)`);
        if (!shownKey || g === current.staffGroup) {
          shownKey = { ...period, staffGroup: g, runNo };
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
                ? `${duplicateLines.length} duplicate lines, marked in orange with the reason: ${sameAccountLines} share an account with another line, ${sameNameLines} have the same name on a different account${alreadySaved ? `, and ${alreadySaved} match lines already saved for this month (they may be paid already)` : ""}. A second salary can be right; check each one.`
                : saved
                  ? "No duplicates: every account and every name appears once, and none is already saved for this month."
                  : "No duplicates among these files. Checking what is already saved for this month…"}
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
            {saved &&
              groups
                .filter((g) => runsOf(g).length > 0)
                .map((g) => {
                  const mode = modeOf(g);
                  const replacing = runsOf(g).find((r) => r.runNo === mode);
                  return (
                    <div key={g} style={{ display: "grid", gap: 6, border: "1px solid #cbd5e1", borderRadius: 8, padding: 10, background: "#f8fafc" }} data-tour="salary-run-choice">
                      <div style={{ fontSize: 14, color: "#111827" }}>
                        <strong>{GROUP_LABELS[g]}, {MONTH_NAMES[period.month - 1]} {period.year} already has:</strong>{" "}
                        {runsOf(g).map((r) => `${runName(g, r.runNo)} "${r.label}" (${r.lines} lines, ${rupees(r.total)}, ${STATUS[r.status]}${r.bankFiles ? ", bank files made" : ""})`).join("; ")}.
                      </div>
                      <label style={labelStyle}>
                        How to load these {GROUP_LABELS[g].toLowerCase()} lines
                        <select aria-label={`How to load ${GROUP_LABELS[g]}`} value={mode} onChange={(e) => setModes({ ...modes, [g]: Number(e.target.value) })} style={inputStyle}>
                          <option value={0}>As a new separate run ({runName(g, nextRun(g))}): its own approval and its own Axis and non-Axis files</option>
                          {runsOf(g)
                            .filter((r) => r.status !== "APPROVED")
                            .map((r) => (
                              <option key={r.runNo} value={r.runNo}>
                                Replace {runName(g, r.runNo)} "{r.label}": its {r.lines} lines are deleted
                              </option>
                            ))}
                        </select>
                      </label>
                      {replacing ? (
                        <Banner kind="warn">
                          {runName(g, replacing.runNo)}&apos;s {replacing.lines} lines ({rupees(replacing.total)}) will be deleted and replaced by these files.
                        </Banner>
                      ) : (
                        <div style={{ fontSize: 13, color: "#374151" }}>Nothing already saved is changed. The saved runs are only used to mark lines already paid.</div>
                      )}
                    </div>
                  );
                })}
            {saved && groups.some((g) => runsOf(g).length > 0 && modeOf(g) === 0) && (
              <label style={labelStyle}>
                Name for the new run (optional)
                <input value={runLabel} onChange={(e) => setRunLabel(e.target.value)} placeholder="For example: arrears, late joiners, corrected lines" style={{ ...inputStyle, maxWidth: 420 }} />
              </label>
            )}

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
              <button type="button" disabled={isPending || !saved || !!blockedGroups.length || !lines.length} onClick={load} style={{ ...primaryButtonStyle, opacity: blockedGroups.length ? 0.5 : 1 }}>
                {isPending ? "Working…" : `Load into ${groups.map((g) => runName(g, modeOf(g) || nextRun(g))).join(" and ")}, ${MONTH_NAMES[period.month - 1]} ${period.year}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
