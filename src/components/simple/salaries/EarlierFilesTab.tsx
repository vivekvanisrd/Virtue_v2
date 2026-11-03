"use client";

import { useEffect, useState, useTransition } from "react";
import { getSalaryStart, registerEarlierBankFile } from "@/lib/actions/simple/salary-actions";
import { tdStyle, thStyle } from "../table-helpers";
import { Banner, cardStyle, labelStyle } from "./salary-ui";

/** Customer references must never repeat, so bank files made before this module are recorded here. */
export function EarlierFilesTab({ referenceCount }: { referenceCount: number }) {
  const [total, setTotal] = useState(referenceCount);
  const [results, setResults] = useState<{ fileName: string; found: number; added: number }[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [isPending, startTransition] = useTransition();

  // Bank files made since the page opened add references, so count afresh each time.
  useEffect(() => {
    getSalaryStart().then((res) => {
      if (res.success === true) setTotal(res.data.referenceCount);
    });
  }, []);

  function upload(files: FileList | null) {
    if (!files?.length) return;
    const list = Array.from(files);
    setErrors([]);
    startTransition(async () => {
      for (const file of list) {
        const form = new FormData();
        form.append("file", file);
        const res = await registerEarlierBankFile(form);
        if (res.success) {
          setResults((current) => [...current, res.data]);
          setTotal(res.data.total);
        } else if (res.success === false) {
          setErrors((current) => [...current, `${file.name}: ${res.error}`]);
        }
      }
    });
  }

  return (
    <div style={{ display: "grid", gap: 14 }} data-tour="salary-earlier">
      <div style={{ ...cardStyle, display: "grid", gap: 10 }}>
        <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: "#111827" }}>{total.toLocaleString("en-IN")} references recorded</h3>
        <p style={{ margin: 0, fontSize: 14, color: "#374151" }}>
          Choose bank upload files made outside this page. Their customer references are recorded so they are never used again, and their IFSC codes are used to spot mistakes. Salary amounts and names are not saved from these files.
        </p>
        <label style={labelStyle}>
          Bank files (.xlsx)
          <input type="file" accept=".xlsx,.xls" multiple disabled={isPending} onChange={(event) => upload(event.target.files)} />
        </label>
        {isPending && <div style={{ fontSize: 14, color: "#374151" }}>Reading…</div>}
      </div>

      {errors.map((text) => (
        <Banner key={text} kind="error">
          {text}
        </Banner>
      ))}

      {results.length > 0 && (
        <div style={{ ...cardStyle, padding: 0, overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14, textAlign: "left" }}>
            <thead>
              <tr style={{ borderBottom: "1px solid #e5e7eb" }}>
                {["S.No", "File", "References in file", "Newly recorded"].map((head) => (
                  <th key={head} style={thStyle}>
                    {head}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {results.map((row, i) => (
                <tr key={`${row.fileName}-${i}`} style={{ borderBottom: "1px solid #f1f5f9" }}>
                  <td style={tdStyle}>{i + 1}</td>
                  <td style={tdStyle}>{row.fileName}</td>
                  <td style={tdStyle}>{row.found}</td>
                  <td style={tdStyle}>{row.added}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
