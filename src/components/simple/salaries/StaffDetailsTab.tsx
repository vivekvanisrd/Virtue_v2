"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { listSalaryEmployees, saveSalaryEmployee, setSalaryEmployeeActive } from "@/lib/actions/simple/salary-actions";
import { GROUP_LABELS, rupees, type StaffGroup } from "@/lib/salary/core";
import { SortHeader, tdStyle, thStyle, useSort } from "../table-helpers";
import { Banner, buttonStyle, cardStyle, inputStyle, labelStyle, primaryButtonStyle } from "./salary-ui";

type EmployeesResult = Awaited<ReturnType<typeof listSalaryEmployees>>;
type Employee = Extract<EmployeesResult, { success: true }>["data"][number];
type Form = { id?: string; staffGroup: StaffGroup; branchLabel: string; name: string; designation: string; monthlySalary: string; accountNo: string; ifsc: string };

const EMPTY: Form = { staffGroup: "STAFF", branchLabel: "", name: "", designation: "", monthlySalary: "", accountNo: "", ifsc: "" };

export function StaffDetailsTab({ branches }: { branches: string[] }) {
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [search, setSearch] = useState("");
  const [group, setGroup] = useState<"ALL" | StaffGroup>("ALL");
  const [showLeft, setShowLeft] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function reload() {
    startTransition(async () => {
      const res = await listSalaryEmployees();
      if (res.success === true) setEmployees(res.data);
      else if (res.success === false) setError(res.error);
    });
  }
  useEffect(reload, []);

  const visible = useMemo(() => {
    const text = search.trim().toLowerCase();
    return employees.filter(
      (e) =>
        (showLeft || e.active) &&
        (group === "ALL" || e.staffGroup === group) &&
        (!text || `${e.name} ${e.accountNo} ${e.ifsc} ${e.branchLabel} ${e.designation}`.toLowerCase().includes(text))
    );
  }, [employees, search, group, showLeft]);

  const { sorted, sortKey, sortDir, onSort } = useSort(
    visible,
    (row, key) => {
      if (key === "monthlySalary") return row.monthlySalary;
      if (key === "group") return GROUP_LABELS[row.staffGroup];
      return String((row as Record<string, unknown>)[key] ?? "");
    },
    "name"
  );

  function save(event: React.FormEvent) {
    event.preventDefault();
    if (!form) return;
    setError(null);
    setMessage(null);
    startTransition(async () => {
      const res = await saveSalaryEmployee({ ...form, monthlySalary: Number(form.monthlySalary) });
      if (res.success === false) {
        setError(res.error);
        return;
      }
      setMessage(res.warning ?? `${form.name} saved.`);
      setForm(null);
      reload();
    });
  }

  function setActive(employee: Employee, active: boolean) {
    setError(null);
    startTransition(async () => {
      const res = await setSalaryEmployeeActive(employee.id, active);
      if (res.success === false) setError(res.error);
      else reload();
    });
  }

  const header = { label: "", activeKey: sortKey, dir: sortDir, onSort };

  return (
    <div style={{ display: "grid", gap: 14 }} data-tour="salary-staff">
      {error && <Banner kind="error">{error}</Banner>}
      {message && <Banner kind="ok">{message}</Banner>}

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <button type="button" onClick={() => setForm({ ...EMPTY })} style={primaryButtonStyle}>
          + Add staff member
        </button>
        <input placeholder="Search name, account, IFSC" value={search} onChange={(e) => setSearch(e.target.value)} style={{ ...inputStyle, flex: "1 1 220px" }} />
        <select value={group} onChange={(e) => setGroup(e.target.value as "ALL" | StaffGroup)} style={inputStyle} aria-label="Group">
          <option value="ALL">Staff and sub staff</option>
          <option value="STAFF">Staff</option>
          <option value="SUB_STAFF">Sub staff</option>
        </select>
        <label style={{ fontSize: 14, color: "#1f2937", display: "flex", gap: 6, alignItems: "center" }}>
          <input type="checkbox" checked={showLeft} onChange={(e) => setShowLeft(e.target.checked)} />
          Show staff who left
        </label>
      </div>

      {form && (
        <form onSubmit={save} style={{ ...cardStyle, display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", alignItems: "end" }}>
          <label style={labelStyle}>
            Group
            <select value={form.staffGroup} onChange={(e) => setForm({ ...form, staffGroup: e.target.value as StaffGroup })} style={inputStyle}>
              <option value="STAFF">Staff</option>
              <option value="SUB_STAFF">Sub staff</option>
            </select>
          </label>
          <label style={labelStyle}>
            Name (as in the bank)
            <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} style={inputStyle} />
          </label>
          <label style={labelStyle}>
            Branch
            <input list="salary-branches" value={form.branchLabel} onChange={(e) => setForm({ ...form, branchLabel: e.target.value })} style={inputStyle} />
          </label>
          <label style={labelStyle}>
            Designation
            <input value={form.designation} onChange={(e) => setForm({ ...form, designation: e.target.value })} style={inputStyle} />
          </label>
          <label style={labelStyle}>
            Monthly salary
            <input required type="number" min={0} value={form.monthlySalary} onChange={(e) => setForm({ ...form, monthlySalary: e.target.value })} style={inputStyle} />
          </label>
          <label style={labelStyle}>
            Account number
            <input value={form.accountNo} onChange={(e) => setForm({ ...form, accountNo: e.target.value })} style={inputStyle} />
          </label>
          <label style={labelStyle}>
            IFSC
            <input value={form.ifsc} onChange={(e) => setForm({ ...form, ifsc: e.target.value })} style={{ ...inputStyle, textTransform: "uppercase" }} />
          </label>
          <datalist id="salary-branches">
            {branches.map((b) => (
              <option key={b} value={b} />
            ))}
          </datalist>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="submit" disabled={isPending} style={primaryButtonStyle}>
              {isPending ? "Saving…" : "Save"}
            </button>
            <button type="button" onClick={() => setForm(null)} style={buttonStyle}>
              Cancel
            </button>
          </div>
        </form>
      )}

      <div style={{ ...cardStyle, padding: 0, overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14, textAlign: "left" }}>
          <thead>
            <tr style={{ borderBottom: "1px solid #e5e7eb" }}>
              <th style={thStyle}>S.No</th>
              <SortHeader {...header} label="Name" sortKey="name" />
              <SortHeader {...header} label="Group" sortKey="group" />
              <SortHeader {...header} label="Branch" sortKey="branchLabel" />
              <SortHeader {...header} label="Designation" sortKey="designation" />
              <SortHeader {...header} label="Salary" sortKey="monthlySalary" />
              <SortHeader {...header} label="Account" sortKey="accountNo" />
              <SortHeader {...header} label="IFSC" sortKey="ifsc" />
              <SortHeader {...header} label="Bank" sortKey="bankName" />
              <th style={thStyle} />
            </tr>
          </thead>
          <tbody>
            {sorted.map((e, i) => (
              <tr key={e.id} style={{ borderBottom: "1px solid #f1f5f9", color: e.active ? undefined : "#6b7280" }}>
                <td style={tdStyle}>{i + 1}</td>
                <td style={{ ...tdStyle, fontWeight: 600 }}>
                  {e.name}
                  {!e.active && <span style={{ color: "#b91c1c", fontWeight: 500 }}> (left)</span>}
                </td>
                <td style={tdStyle}>{GROUP_LABELS[e.staffGroup]}</td>
                <td style={tdStyle}>{e.branchLabel}</td>
                <td style={tdStyle}>{e.designation}</td>
                <td style={tdStyle}>{rupees(e.monthlySalary)}</td>
                <td style={tdStyle}>{e.accountNo}</td>
                <td style={tdStyle}>{e.ifsc}</td>
                <td style={tdStyle}>{e.bankName}</td>
                <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>
                  <button
                    type="button"
                    onClick={() => setForm({ id: e.id, staffGroup: e.staffGroup, branchLabel: e.branchLabel, name: e.name, designation: e.designation, monthlySalary: String(e.monthlySalary), accountNo: e.accountNo, ifsc: e.ifsc })}
                    style={{ ...buttonStyle, padding: "4px 10px", fontSize: 13, marginRight: 6 }}
                  >
                    Edit
                  </button>
                  <button type="button" onClick={() => setActive(e, !e.active)} style={{ ...buttonStyle, padding: "4px 10px", fontSize: 13 }}>
                    {e.active ? "Left" : "Back"}
                  </button>
                </td>
              </tr>
            ))}
            {!sorted.length && (
              <tr>
                <td colSpan={10} style={{ ...tdStyle, color: "#4b5563", textAlign: "center", padding: 24 }}>
                  {isPending ? "Loading…" : "Nobody here yet. Add a staff member, or load a salary sheet on the Monthly salaries tab."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
