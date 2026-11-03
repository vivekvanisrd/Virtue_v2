import { getSalaryStart } from "@/lib/actions/simple/salary-actions";
import { SalariesClient } from "@/components/simple/salaries/SalariesClient";

export default async function SalariesPage() {
  const start = await getSalaryStart();

  if (start.success === false) {
    return (
      <div style={{ display: "grid", gap: 8 }}>
        <h1 style={{ fontSize: 26, fontWeight: 700, margin: 0, color: "#111827" }}>Salaries</h1>
        <p style={{ color: "#b91c1c" }}>{start.error}</p>
      </div>
    );
  }

  return (
    <div style={{ display: "grid", gap: 16, minWidth: 0 }}>
      <div>
        <h1 style={{ fontSize: 26, fontWeight: 700, margin: 0, color: "#111827" }}>Salaries</h1>
        <p style={{ color: "#374151", margin: "4px 0 0" }}>Enter each month's salaries, get the Owner's approval, and create the Axis and other bank upload files.</p>
      </div>
      <SalariesClient {...start.data} />
    </div>
  );
}
