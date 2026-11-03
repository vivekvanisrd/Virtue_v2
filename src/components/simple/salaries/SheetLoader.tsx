"use client";

import { useRef, useState, useTransition } from "react";
import { applySalarySheet, previewSalarySheet, type MonthKey } from "@/lib/actions/simple/salary-actions";
import { DEFAULT_WORKING_DAYS, GROUP_LABELS, MONTH_NAMES, normalizeIfsc, rupees } from "@/lib/salary/core";
import { tdStyle, thStyle } from "../table-helpers";
import { Banner, buttonStyle, cardStyle, inputStyle, labelStyle, primaryButtonStyle } from "./salary-ui";

type PreviewResult = Awaited<ReturnType<typeof previewSalarySheet>>;
type Preview = Extract<PreviewResult, { success: true }>["data"];
type ApplyResult = Awaited<ReturnType<typeof applySalarySheet>>;
type LoadedMonth = Extract<ApplyResult, { success: true }>["data"];

/** Same start as the desktop tool: choose a salary sheet, see what was read, then load it into a month. */
export function SheetLoader({ current, hasLines, onLoaded }: { current: MonthKey; hasLines: boolean; onLoaded: (key: MonthKey, month: LoadedMonth) => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [key, setKey] = useState<MonthKey>(current);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function read(chosen: File, amountCol?: number) {
    setError(null);
    startTransition(async () => {
      const form = new FormData();
      form.append("file", chosen);
      if (amountCol !== undefined) form.append("amountCol", String(amountCol));
      const res = await previewSalarySheet(form);
      if (res.success === false) {
        setError(res.error);
        setPreview(null);
        return;
      }
      setPreview(res.data);
      setKey({ year: res.data.year ?? current.year, month: res.data.month ?? current.month, staffGroup: res.data.group });
    });
  }

  function close() {
    setFile(null);
    setPreview(null);
    if (fileRef.current) fileRef.current.value = "";
  }

  function load() {
    if (!preview) return;
    setError(null);
    startTransition(async () => {
      const usable = preview.rows.filter((row) => row.netPay > 0);
      const res = await applySalarySheet(key, usable, preview.rows.find((row) => row.workingDays)?.workingDays ?? DEFAULT_WORKING_DAYS);
      if (res.success === false) {
        setError(res.error);
        return;
      }
      close();
      onLoaded(key, res.data);
    });
  }

  const total = preview?.rows.reduce((sum, row) => sum + row.netPay, 0) ?? 0;
  const sameTotal = preview?.sheetTotal === null || preview?.sheetTotal === undefined || preview.sheetTotal === total;
  const replacing = hasLines && key.year === current.year && key.month === current.month && key.staffGroup === current.staffGroup;

  return (
    <>
      <input
        ref={fileRef}
        type="file"
        accept=".xlsx,.xls"
        aria-label="Salary sheet file"
        style={{ display: "none" }}
        onChange={(event) => {
          const chosen = event.target.files?.[0];
          if (chosen) {
            setFile(chosen);
            read(chosen);
          }
        }}
      />
      <button type="button" onClick={() => fileRef.current?.click()} style={buttonStyle} data-tour="salary-load">
        {isPending && !preview ? "Reading…" : "Load salary sheet"}
      </button>
      {error && !preview && (
        <div style={{ flexBasis: "100%" }}>
          <Banner kind="error">{error}</Banner>
        </div>
      )}

      {preview && (
        <div style={{ position: "fixed", inset: 0, zIndex: 1400, background: "rgba(15, 23, 42, 0.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div style={{ ...cardStyle, width: "min(980px, 100%)", maxHeight: "90vh", overflow: "auto", display: "grid", gap: 12 }}>
            <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: "#111827" }}>Check what was read from {file?.name}</h3>
            {error && <Banner kind="error">{error}</Banner>}

            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label style={labelStyle}>
                Group
                <select value={key.staffGroup} onChange={(e) => setKey({ ...key, staffGroup: e.target.value as MonthKey["staffGroup"] })} style={inputStyle}>
                  <option value="STAFF">{GROUP_LABELS.STAFF}</option>
                  <option value="SUB_STAFF">{GROUP_LABELS.SUB_STAFF}</option>
                </select>
              </label>
              <label style={labelStyle}>
                Salary month
                <select value={key.month} onChange={(e) => setKey({ ...key, month: Number(e.target.value) })} style={inputStyle}>
                  {MONTH_NAMES.map((name, i) => (
                    <option key={name} value={i + 1}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label style={labelStyle}>
                Year
                <input type="number" value={key.year} onChange={(e) => setKey({ ...key, year: Number(e.target.value) })} style={{ ...inputStyle, width: 90 }} />
              </label>
              {preview.amountColumns.length > 1 && (
                <label style={labelStyle}>
                  Amount paid is in
                  <select value={preview.amountCol} onChange={(e) => file && read(file, Number(e.target.value))} style={inputStyle}>
                    {preview.amountColumns.map((option) => (
                      <option key={option.col} value={option.col}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>

            <Banner kind={sameTotal ? "ok" : "error"}>
              {preview.rows.length} people, total {rupees(total)}.{" "}
              {preview.sheetTotal === null ? "This sheet has no total row to compare." : sameTotal ? "Matches the total on the sheet." : `The sheet's own total says ${rupees(preview.sheetTotal)}. Please check.`}
            </Banner>
            {preview.skipped.length > 0 && <Banner kind="warn">No amount this month, left out: {preview.skipped.join(", ")}.</Banner>}
            {preview.notes.map((note) => (
              <Banner key={note} kind="warn">
                {note}
              </Banner>
            ))}
            {replacing && <Banner kind="warn">This month already has lines. Loading will replace all of them.</Banner>}

            <div style={{ overflowX: "auto", border: "1px solid #e5e7eb", borderRadius: 8 }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14, textAlign: "left" }}>
                <thead>
                  <tr style={{ borderBottom: "1px solid #e5e7eb" }}>
                    {["S.No", "Name", "Account", "IFSC", "Salary", "Working", "Present", "Net salary", "Problem"].map((head) => (
                      <th key={head} style={thStyle}>
                        {head}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((row, i) => (
                    <tr key={row.sourceRow} style={{ borderBottom: "1px solid #f1f5f9" }}>
                      <td style={tdStyle}>{i + 1}</td>
                      <td style={{ ...tdStyle, fontWeight: 600 }}>{row.name}</td>
                      <td style={tdStyle}>{row.accountNo}</td>
                      <td style={tdStyle}>{normalizeIfsc(row.sheetIfsc)}</td>
                      <td style={tdStyle}>{row.salary === null ? "" : rupees(row.salary)}</td>
                      <td style={tdStyle}>{row.workingDays ?? ""}</td>
                      <td style={tdStyle}>{row.daysPresent ?? ""}</td>
                      <td style={{ ...tdStyle, fontWeight: 600 }}>{rupees(row.netPay)}</td>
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
              <button type="button" disabled={isPending} onClick={load} style={primaryButtonStyle}>
                {isPending ? "Loading…" : `Load into ${GROUP_LABELS[key.staffGroup]}, ${MONTH_NAMES[key.month - 1]} ${key.year}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
