"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { cancelSalaryRecovery, createSalaryRecovery, listSalaryEmployees, listSalaryRecoveries } from "@/lib/actions/simple/salary-actions";
import { GROUP_LABELS, MONTH_NAMES, rupees } from "@/lib/salary/core";
import { SortHeader, tdStyle, thStyle, useSort } from "../table-helpers";
import { AskDialog, Banner, buttonStyle, cardStyle, inputStyle, labelStyle, primaryButtonStyle, StatCard, type AskRequest } from "./salary-ui";

type RecoveriesResult = Awaited<ReturnType<typeof listSalaryRecoveries>>;
type Recovery = Extract<RecoveriesResult, { success: true }>["data"][number];
type EmployeesResult = Awaited<ReturnType<typeof listSalaryEmployees>>;
type Employee = Extract<EmployeesResult, { success: true }>["data"][number];
type Form = { employeeId: string; amount: string; reason: string; startYear: number; startMonth: number; sourceYear: number; sourceMonth: number };

const STATUS_COLORS: Record<string, string> = { Cancelled: "#6b7280", Recovered: "#15803d", Recovering: "#1d4ed8", Waiting: "#b45309" };

function newForm(today: string): Form {
  const [y, m] = today.split("-").map(Number);
  const prevY = m === 1 ? y - 1 : y;
  const prevM = m === 1 ? 12 : m - 1;
  return { employeeId: "", amount: "", reason: "", startYear: y, startMonth: m, sourceYear: prevY, sourceMonth: prevM };
}

/** Money to take back from salary (for example pay sent twice). It is taken as advance recovery from the main salary run. */
export function RecoveriesTab({ canApprove, today }: { canApprove: boolean; today: string }) {
  const [rows, setRows] = useState<Recovery[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [staffSearch, setStaffSearch] = useState("");
  const [showCancelled, setShowCancelled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [ask, setAsk] = useState<AskRequest | null>(null);
  const [isPending, startTransition] = useTransition();

  function reload() {
    startTransition(async () => {
      const res = await listSalaryRecoveries();
      if (res.success === true) setRows(res.data);
      else if (res.success === false) setError(res.error);
    });
  }
  useEffect(reload, []);

  function openForm() {
    setError(null);
    setMessage(null);
    setForm(newForm(today));
    if (employees.length === 0) {
      startTransition(async () => {
        const res = await listSalaryEmployees();
        if (res.success === true) setEmployees(res.data.filter((e) => e.active));
        else if (res.success === false) setError(res.error);
      });
    }
  }

  const visible = useMemo(() => rows.filter((r) => showCancelled || r.status !== "Cancelled"), [rows, showCancelled]);
  const { sorted, sortKey, sortDir, onSort } = useSort(
    visible,
    (row, key) => {
      if (key === "amount" || key === "recovered" || key === "pending" || key === "left" || key === "startKey") return row[key];
      if (key === "group") return GROUP_LABELS[row.staffGroup];
      return String((row as Record<string, unknown>)[key] ?? "");
    },
    "name"
  );
  const header = { label: "", activeKey: sortKey, dir: sortDir, onSort };

  const open = rows.filter((r) => r.status !== "Cancelled");
  const totals = {
    amount: open.reduce((s, r) => s + r.amount, 0),
    recovered: open.reduce((s, r) => s + r.recovered, 0),
    pending: open.reduce((s, r) => s + r.pending, 0),
    left: open.reduce((s, r) => s + r.left, 0),
  };

  const staffChoices = useMemo(() => {
    const text = staffSearch.trim().toLowerCase();
    return employees.filter((e) => !text || `${e.name} ${e.accountNo}`.toLowerCase().includes(text)).slice(0, 200);
  }, [employees, staffSearch]);

  function save(event: React.FormEvent) {
    event.preventDefault();
    if (!form) return;
    setError(null);
    startTransition(async () => {
      const res = await createSalaryRecovery({ ...form, amount: Number(form.amount) });
      if (res.success === false) {
        setError(res.error);
        return;
      }
      const person = employees.find((e) => e.id === form.employeeId);
      setRows(res.data);
      setMessage(`Recovery saved for ${person?.name ?? "the staff member"}. It is taken from ${MONTH_NAMES[form.startMonth - 1]} ${form.startYear} salary when that month is started or loaded, or when you press Apply recoveries on the month.`);
      setForm(null);
    });
  }

  function askCancel(row: Recovery) {
    setAsk({
      title: `Cancel recovery for ${row.name}?`,
      message: "Months not yet approved give the money back. Approved months stay as they were paid.",
      label: "Why is it cancelled?",
      confirmText: "Cancel recovery",
      onConfirm: (reason) => {
        setAsk(null);
        startTransition(async () => {
          const res = await cancelSalaryRecovery(row.id, reason);
          if (res.success === false) setError(res.error);
          else {
            setRows(res.data);
            setMessage(`Recovery for ${row.name} cancelled.`);
          }
        });
      },
    });
  }

  const years = Array.from({ length: 4 }, (_, i) => Number(today.slice(0, 4)) - 1 + i);

  return (
    <div style={{ display: "grid", gap: 14, minWidth: 0 }} data-tour="salary-recoveries">
      <Banner kind="info">
        A recovery is money to take back from a staff member&apos;s salary, for example pay sent twice. It is added to <b>Advance recovery</b> on the
        main salary run (run 1) from the month you choose, up to that month&apos;s pay. Anything left carries to the next month by itself. The Reason
        column of the month shows it.
      </Banner>
      {error && <Banner kind="error">{error}</Banner>}
      {message && <Banner kind="ok">{message}</Banner>}

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <StatCard label="To recover" value={rupees(totals.amount)} detail={`${open.length} open`} />
        <StatCard label="Recovered" value={rupees(totals.recovered)} detail="in approved months" tone="good" />
        <StatCard label="In months not approved" value={rupees(totals.pending)} />
        <StatCard label="Still to take" value={rupees(totals.left - totals.pending > 0 ? totals.left - totals.pending : 0)} tone={totals.left - totals.pending > 0 ? "bad" : undefined} />
      </div>

      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        {canApprove && !form && (
          <button type="button" style={primaryButtonStyle} onClick={openForm} disabled={isPending}>
            Add a recovery
          </button>
        )}
        <label style={{ fontSize: 14, display: "flex", gap: 6, alignItems: "center", color: "#374151" }}>
          <input type="checkbox" checked={showCancelled} onChange={(e) => setShowCancelled(e.target.checked)} /> Show cancelled
        </label>
        {isPending && <span style={{ fontSize: 13, color: "#4b5563" }}>Working…</span>}
      </div>

      {form && (
        <form onSubmit={save} style={{ ...cardStyle, display: "grid", gap: 12 }}>
          <div style={{ fontSize: 16, fontWeight: 700, color: "#111827" }}>Add a recovery</div>
          <div style={{ display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))" }}>
            <label style={labelStyle}>
              Find staff
              <input style={inputStyle} value={staffSearch} onChange={(e) => setStaffSearch(e.target.value)} placeholder="Name or account number" />
            </label>
            <label style={labelStyle}>
              Staff member
              <select style={inputStyle} value={form.employeeId} onChange={(e) => setForm({ ...form, employeeId: e.target.value })} required>
                <option value="">Choose…</option>
                {staffChoices.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name} · {GROUP_LABELS[e.staffGroup]} · {e.accountNo || "no account"}
                  </option>
                ))}
              </select>
            </label>
            <label style={labelStyle}>
              Amount to recover (₹)
              <input style={inputStyle} type="number" min={1} step={1} value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} required />
            </label>
            <label style={labelStyle}>
              Start taking from
              <span style={{ display: "flex", gap: 6 }}>
                <select style={inputStyle} value={form.startMonth} onChange={(e) => setForm({ ...form, startMonth: Number(e.target.value) })}>
                  {MONTH_NAMES.map((n, i) => (
                    <option key={n} value={i + 1}>{n}</option>
                  ))}
                </select>
                <select style={inputStyle} value={form.startYear} onChange={(e) => setForm({ ...form, startYear: Number(e.target.value) })}>
                  {years.map((y) => (
                    <option key={y} value={y}>{y}</option>
                  ))}
                </select>
              </span>
            </label>
            <label style={labelStyle}>
              Relates to month
              <span style={{ display: "flex", gap: 6 }}>
                <select style={inputStyle} value={form.sourceMonth} onChange={(e) => setForm({ ...form, sourceMonth: Number(e.target.value) })}>
                  <option value={0}>—</option>
                  {MONTH_NAMES.map((n, i) => (
                    <option key={n} value={i + 1}>{n}</option>
                  ))}
                </select>
                <select style={inputStyle} value={form.sourceYear} onChange={(e) => setForm({ ...form, sourceYear: Number(e.target.value) })}>
                  {years.map((y) => (
                    <option key={y} value={y}>{y}</option>
                  ))}
                </select>
              </span>
            </label>
          </div>
          <label style={labelStyle}>
            Reason
            <input style={inputStyle} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="For example: November 2026 salary paid twice" required />
          </label>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="submit" style={primaryButtonStyle} disabled={isPending}>Save recovery</button>
            <button type="button" style={buttonStyle} onClick={() => setForm(null)}>Close</button>
          </div>
        </form>
      )}

      <div style={{ ...cardStyle, padding: 0, overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
          <thead>
            <tr>
              <th style={thStyle}>S.No</th>
              <SortHeader {...header} label="Name" sortKey="name" />
              <SortHeader {...header} label="Group" sortKey="group" />
              <SortHeader {...header} label="Account" sortKey="accountNo" />
              <SortHeader {...header} label="Amount" sortKey="amount" />
              <SortHeader {...header} label="Reason" sortKey="reason" />
              <SortHeader {...header} label="Starts" sortKey="startKey" />
              <SortHeader {...header} label="Recovered" sortKey="recovered" />
              <SortHeader {...header} label="In open months" sortKey="pending" />
              <SortHeader {...header} label="Left" sortKey="left" />
              <SortHeader {...header} label="Status" sortKey="status" />
              <th style={thStyle}>Where</th>
              {canApprove && <th style={thStyle} />}
            </tr>
          </thead>
          <tbody>
            {sorted.length === 0 && (
              <tr>
                <td style={{ ...tdStyle, color: "#4b5563" }} colSpan={13}>No recoveries.</td>
              </tr>
            )}
            {sorted.map((r, i) => (
              <tr key={r.id} style={{ opacity: r.status === "Cancelled" ? 0.6 : 1 }}>
                <td style={tdStyle}>{i + 1}</td>
                <td style={{ ...tdStyle, fontWeight: 600 }}>{r.name}</td>
                <td style={tdStyle}>{GROUP_LABELS[r.staffGroup]}</td>
                <td style={tdStyle}>{r.accountNo}</td>
                <td style={{ ...tdStyle, textAlign: "right" }}>{rupees(r.amount)}</td>
                <td style={tdStyle}>
                  {r.reason}
                  {r.from && <div style={{ fontSize: 12, color: "#4b5563" }}>For {r.from}</div>}
                  {r.cancelReason && <div style={{ fontSize: 12, color: "#b91c1c" }}>Cancelled: {r.cancelReason}</div>}
                </td>
                <td style={tdStyle}>{r.starts}</td>
                <td style={{ ...tdStyle, textAlign: "right" }}>{rupees(r.recovered)}</td>
                <td style={{ ...tdStyle, textAlign: "right" }}>{rupees(r.pending)}</td>
                <td style={{ ...tdStyle, textAlign: "right", fontWeight: 600 }}>{rupees(r.left)}</td>
                <td style={{ ...tdStyle, fontWeight: 700, color: STATUS_COLORS[r.status] ?? "#111827" }}>{r.status}</td>
                <td style={{ ...tdStyle, fontSize: 12, color: "#374151" }}>{r.where || "—"}</td>
                {canApprove && (
                  <td style={tdStyle}>
                    {r.status !== "Cancelled" && r.status !== "Recovered" && (
                      <button type="button" style={{ ...buttonStyle, padding: "4px 10px", fontSize: 13 }} onClick={() => askCancel(r)}>
                        Cancel
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {ask && <AskDialog request={ask} onClose={() => setAsk(null)} />}
    </div>
  );
}
