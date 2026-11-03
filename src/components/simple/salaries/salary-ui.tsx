"use client";

import { useState } from "react";

/** Small pieces shared by the salary screens. */

export const buttonStyle: React.CSSProperties = { fontSize: 14, fontWeight: 600, padding: "8px 14px", borderRadius: 8, border: "1px solid #d1d5db", background: "#ffffff", color: "#1f2937", cursor: "pointer" };
export const primaryButtonStyle: React.CSSProperties = { ...buttonStyle, border: "none", background: "#2563eb", color: "#ffffff" };
export const greenButtonStyle: React.CSSProperties = { ...buttonStyle, border: "none", background: "#15803d", color: "#ffffff" };
export const inputStyle: React.CSSProperties = { fontSize: 14, padding: "7px 9px", borderRadius: 7, border: "1px solid #cbd5e1", background: "#ffffff", color: "#111827" };
export const cardStyle: React.CSSProperties = { background: "#ffffff", border: "1px solid #e5e7eb", borderRadius: 12, padding: 16 };
export const labelStyle: React.CSSProperties = { fontSize: 13, fontWeight: 600, color: "#374151", display: "grid", gap: 4 };

export function downloadBase64(fileName: string, base64: string) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

export function Banner({ kind, children }: { kind: "error" | "ok" | "warn" | "info"; children: React.ReactNode }) {
  const colors = {
    error: { background: "#fef2f2", border: "#fecaca", color: "#991b1b" },
    ok: { background: "#f0fdf4", border: "#bbf7d0", color: "#166534" },
    warn: { background: "#fffbeb", border: "#fde68a", color: "#92400e" },
    info: { background: "#eff6ff", border: "#bfdbfe", color: "#1e40af" },
  }[kind];
  return <div style={{ background: colors.background, border: `1px solid ${colors.border}`, color: colors.color, borderRadius: 10, padding: "10px 14px", fontSize: 14 }}>{children}</div>;
}

export function StatCard({ label, value, detail, tone }: { label: string; value: string; detail?: string; tone?: "bad" | "good" }) {
  const color = tone === "bad" ? "#b91c1c" : tone === "good" ? "#15803d" : "#111827";
  return (
    <div style={{ ...cardStyle, padding: "12px 14px", flex: "1 1 150px" }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: "#4b5563", textTransform: "uppercase" }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 700, color, marginTop: 2 }}>{value}</div>
      {detail && <div style={{ fontSize: 12, color: "#4b5563", marginTop: 2 }}>{detail}</div>}
    </div>
  );
}

export type AskRequest = {
  title: string;
  message?: string;
  label: string;
  initial?: string;
  confirmText: string;
  /** Returns an error message to keep the box open. */
  onConfirm: (value: string) => void;
};

export function AskDialog({ request, onClose }: { request: AskRequest; onClose: () => void }) {
  const [value, setValue] = useState(request.initial ?? "");
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 1500, background: "rgba(15, 23, 42, 0.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!value.trim()) return;
          request.onConfirm(value.trim());
          onClose();
        }}
        style={{ ...cardStyle, width: "min(460px, 100%)", display: "grid", gap: 12 }}
      >
        <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: "#111827" }}>{request.title}</h3>
        {request.message && <p style={{ margin: 0, fontSize: 14, color: "#374151" }}>{request.message}</p>}
        <label style={labelStyle}>
          {request.label}
          <input autoFocus value={value} onChange={(event) => setValue(event.target.value)} style={inputStyle} />
        </label>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button type="button" onClick={onClose} style={buttonStyle}>
            Cancel
          </button>
          <button type="submit" disabled={!value.trim()} style={{ ...primaryButtonStyle, opacity: value.trim() ? 1 : 0.5 }}>
            {request.confirmText}
          </button>
        </div>
      </form>
    </div>
  );
}
