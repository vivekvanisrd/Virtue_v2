"use client";

import { useState } from "react";
import { GuidedTour, type TourStep } from "../GuidedTour";
import { EarlierFilesTab } from "./EarlierFilesTab";
import { MonthlySalariesTab } from "./MonthlySalariesTab";
import { RecoveriesTab } from "./RecoveriesTab";
import { StaffDetailsTab } from "./StaffDetailsTab";

type Tab = "month" | "staff" | "recoveries" | "earlier";

const TOUR_STEPS: TourStep[] = [
  { target: '[data-tour="salary-tabs"]', title: "The parts", body: "Monthly salaries is the sheet for each month. Staff details holds names, salaries and bank details. Recoveries holds money to take back from salary, such as pay sent twice. Earlier bank files records references used before this page." },
  { target: '[data-tour="salary-month"]', title: "Choose the month", body: "Pick Staff or Sub staff and the salary month. Staff and sub staff have separate sheets and separate bank files, as they do today." },
  { target: '[data-tour="salary-load"]', title: "Load salary sheets", body: "Choose one or more Excel salary sheets, for example the Axis and the other banks file, and check every line before loading. Duplicates are shown in orange with the reason. New people are added to Staff details. You can also start a month straight from Staff details." },
  { target: '[data-tour="salary-runs"]', title: "Payment runs", body: "A month can have more than one upload. Each extra upload is its own run, with its own approval and its own Axis and non-Axis files, so it never mixes with the main salary. Pick the run here." },
  { target: '[data-tour="salary-download"]', title: "Download Excel", body: "The month in the school's layout, ending with Net Salary and Reason. Net Salary is worked out and locked, so it can't be typed over. Before a month starts, Download Excel to fill gives the staff list to fill and load back." },
  { target: '[data-tour="salary-summary"]', title: "Totals and duplicates", body: "What to pay, the Axis and other bank totals, lines to fix, and the number of duplicates: the same account paid twice, or one name on two accounts. Tick Only duplicates to see just those lines." },
  { target: '[data-tour="salary-table"]', title: "Type the month's details", body: "Net pay is salary divided by working days, times days present, plus arrears, minus advance recovery, to the nearest rupee. Advance recovery is typed by hand. If someone received pay for a staff member with no bank account, type that staff member's name under On behalf of. Reason can stay blank." },
  { target: '[data-tour="salary-save"]', title: "Save your changes", body: "Changing salary, arrears or advance recovery needs a short reason. Every change is recorded with who made it, under the Changes button." },
  { target: '[data-tour="salary-approve"]', title: "Owner approves", body: "The month is sent to the Owner. Approving locks it. Lines marked in red must be fixed first. To correct an approved month, press Unlock to change and give the reason; the Owner approves it again." },
  { target: '[data-tour="salary-recover"]', title: "Recoveries", body: "Money to take back, added from the Recoveries tab, is put into Advance recovery on the main run when a month is started or loaded. Press Apply recoveries to take it again after changes. Anything not covered by this month's pay carries to the next month." },
  { target: '[data-tour="salary-bank"]', title: "Bank files", body: "After approval, the Owner chooses a payment date of today or later and creates the Axis and other bank files. Customer references never repeat." },
];

export function SalariesClient({ canApprove, branches, today, debitAccount, referenceCount }: { canApprove: boolean; branches: string[]; today: string; debitAccount: string; referenceCount: number }) {
  const [tab, setTab] = useState<Tab>("month");
  const tabs: { id: Tab; label: string }[] = [
    { id: "month", label: "Monthly salaries" },
    { id: "staff", label: "Staff details" },
    { id: "recoveries", label: "Recoveries" },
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
      {tab === "recoveries" && <RecoveriesTab canApprove={canApprove} today={today} />}
      {tab === "earlier" && canApprove && <EarlierFilesTab referenceCount={referenceCount} />}

      <GuidedTour tourId="salaries" steps={TOUR_STEPS} />
    </div>
  );
}
