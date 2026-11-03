"use client";

import { useState } from "react";
import { GuidedTour, type TourStep } from "../GuidedTour";
import { EarlierFilesTab } from "./EarlierFilesTab";
import { MonthlySalariesTab } from "./MonthlySalariesTab";
import { StaffDetailsTab } from "./StaffDetailsTab";

type Tab = "month" | "staff" | "earlier";

const TOUR_STEPS: TourStep[] = [
  { target: '[data-tour="salary-tabs"]', title: "Three parts", body: "Monthly salaries is the sheet for each month. Staff details holds names, salaries and bank details. Earlier bank files records references used before this page." },
  { target: '[data-tour="salary-month"]', title: "Choose the month", body: "Pick Staff or Sub staff and the salary month. Staff and sub staff have separate sheets and separate bank files, as they do today." },
  { target: '[data-tour="salary-load"]', title: "Load a salary sheet", body: "Choose an Excel salary sheet and check what was read before loading it. New people are added to Staff details. You can also start a month straight from Staff details." },
  { target: '[data-tour="salary-table"]', title: "Type the month's details", body: "Net pay is salary divided by working days, times days present, plus arrears, minus advance recovery, to the nearest rupee. Advance recovery is typed by hand. If someone received pay for a staff member with no bank account, type that staff member's name under On behalf of." },
  { target: '[data-tour="salary-save"]', title: "Save your changes", body: "Changing salary, arrears or advance recovery needs a short note. Every change is recorded with who made it, under the Changes button." },
  { target: '[data-tour="salary-approve"]', title: "Owner approves", body: "The Accountant sends the month to the Owner. Approving locks it. Lines marked in red must be fixed first." },
  { target: '[data-tour="salary-bank"]', title: "Bank files", body: "After approval, the Owner chooses a payment date of today or later and creates the Axis and other bank files. Customer references never repeat." },
];

export function SalariesClient({ canApprove, branches, today, debitAccount, referenceCount }: { canApprove: boolean; branches: string[]; today: string; debitAccount: string; referenceCount: number }) {
  const [tab, setTab] = useState<Tab>("month");
  const tabs: { id: Tab; label: string }[] = [
    { id: "month", label: "Monthly salaries" },
    { id: "staff", label: "Staff details" },
    ...(canApprove ? [{ id: "earlier" as Tab, label: "Earlier bank files" }] : []),
  ];

  return (
    <div style={{ display: "grid", gap: 16, minWidth: 0 }}>
      <div style={{ display: "flex", gap: 4, borderBottom: "1px solid #d1d5db", flexWrap: "wrap" }} data-tour="salary-tabs">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            style={{
              fontSize: 15,
              fontWeight: 600,
              padding: "9px 16px",
              border: "none",
              borderBottom: tab === t.id ? "3px solid #2563eb" : "3px solid transparent",
              background: "transparent",
              color: tab === t.id ? "#1d4ed8" : "#374151",
              cursor: "pointer",
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Kept mounted so unsaved typing survives a look at another tab. */}
      <div style={{ display: tab === "month" ? "block" : "none", minWidth: 0 }}>
        <MonthlySalariesTab canApprove={canApprove} branches={branches} today={today} debitAccount={debitAccount} />
      </div>
      {tab === "staff" && <StaffDetailsTab branches={branches} />}
      {tab === "earlier" && canApprove && <EarlierFilesTab referenceCount={referenceCount} />}

      <GuidedTour tourId="salaries" steps={TOUR_STEPS} />
    </div>
  );
}
