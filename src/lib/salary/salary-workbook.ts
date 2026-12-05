import ExcelJS from "exceljs";

/**
 * The salary sheet in the owner's own layout: S.No, Branch, Name, Account Number, IFSC Code,
 * Bank and Branch, Pay Via, Salary, Working Days, Days Present, Net Salary, Reason.
 * Net Salary is a formula (Salary / Working Days x Days Present, nearest rupee) and is locked,
 * like S.No; everything else can be typed. The protection has no password: it only stops
 * accidental typing. The data sheet comes first so the page can read the file back.
 */

export type WorkbookLine = {
  branch: string;
  name: string;
  accountNo: string;
  ifsc: string;
  bankName: string;
  payVia: string;
  salary: number | null;
  workingDays: number | null;
  daysPresent: number | null;
  reason: string;
  duplicate: boolean;
};

const HEADERS = ["S.No", "Branch", "Name", "Account Number", "IFSC Code", "Bank and Branch", "Pay Via", "Salary", "Working Days", "Days Present", "Net Salary", "Reason"];
const WIDTHS = [6, 10, 28, 20, 14, 34, 18, 11, 10, 10, 12, 60];
const EXTRA_ROWS = 25;
const FONT = "Arial";
const fill = (argb: string): ExcelJS.Fill => ({ type: "pattern", pattern: "solid", fgColor: { argb } });
const HEAD_FILL = fill("FF1F3A5F");
const DUP_FILL = fill("FFFCE4D6");
const LOCKED_FILL = fill("FFE5E7EB");
const TOTAL_FILL = fill("FFDBEAFE");
const thin = { style: "thin" as const, color: { argb: "FF9CA3AF" } };
const BOX = { top: thin, left: thin, bottom: thin, right: thin };

/** Excel ROUND (half away from zero), so the cached value matches what Excel shows. */
function excelRound(value: number): number {
  return Math.sign(value) * Math.round(Math.abs(value));
}

export async function buildSalaryWorkbook(input: { sheetName: string; title: string; lines: WorkbookLine[] }): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Virtue ERP";
  const ws = wb.addWorksheet(input.sheetName.slice(0, 31), {
    views: [{ state: "frozen", xSplit: 3, ySplit: 1 }],
    pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: "1:1" },
  });

  ws.columns = WIDTHS.map((width) => ({ width }));
  const head = ws.getRow(1);
  HEADERS.forEach((text, i) => {
    const cell = head.getCell(i + 1);
    cell.value = text;
    cell.font = { name: FONT, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = HEAD_FILL;
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    cell.border = BOX;
  });
  head.height = 30;

  const last = 1 + input.lines.length + EXTRA_ROWS;
  let total = 0;
  for (let i = 0; i < input.lines.length + EXTRA_ROWS; i++) {
    const r = i + 2;
    const line = input.lines[i];
    const row = ws.getRow(r);
    const net =
      line && line.salary !== null && line.workingDays && line.daysPresent !== null ? excelRound((line.salary / line.workingDays) * line.daysPresent) : null;
    if (net !== null) total += net;
    const values: ExcelJS.CellValue[] = [
      line ? i + 1 : { formula: `IF(C${r}="","",ROW()-1)`, result: "" },
      line?.branch || null,
      line?.name || null,
      line?.accountNo || null,
      line?.ifsc || null,
      line?.bankName || null,
      line?.payVia || null,
      line?.salary ?? null,
      line?.workingDays ?? null,
      line?.daysPresent ?? null,
      { formula: `IF(OR(H${r}="",I${r}="",J${r}="",I${r}=0),"",ROUND(H${r}/I${r}*J${r},0))`, result: net ?? "" },
      line?.reason || null,
    ];
    values.forEach((value, c) => {
      const cell = row.getCell(c + 1);
      cell.value = value;
      const isReason = c === 11;
      const dup = !!line?.duplicate;
      cell.font = { name: FONT, color: { argb: isReason && dup ? "FF9F1239" : "FF111827" }, bold: isReason && dup };
      cell.border = BOX;
      cell.alignment = { vertical: "middle", wrapText: c === 5 || isReason };
      if (c === 3 || c === 4) cell.numFmt = "@";
      if (c === 7 || c === 10) cell.numFmt = "#,##0";
      const locked = c === 0 || c === 10;
      cell.protection = { locked };
      if (locked) cell.fill = LOCKED_FILL;
      else if (dup) cell.fill = DUP_FILL;
      if (c === 6) cell.dataValidation = { type: "list", allowBlank: true, formulae: ['"Axis,Other bank (IMPS)"'] };
      if (c >= 7 && c <= 9)
        cell.dataValidation = { type: "decimal", operator: "greaterThanOrEqual", allowBlank: true, formulae: [0], showErrorMessage: true, error: "Enter a number, 0 or more." };
    });
  }

  const totalRow = ws.getRow(last + 1);
  for (let c = 1; c <= HEADERS.length; c++) {
    const cell = totalRow.getCell(c);
    cell.fill = TOTAL_FILL;
    cell.border = BOX;
    cell.font = { name: FONT, bold: true };
  }
  totalRow.getCell(10).value = "Total";
  totalRow.getCell(11).value = { formula: `SUM(K2:K${last})`, result: total };
  totalRow.getCell(11).numFmt = "#,##0";

  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: last, column: HEADERS.length } };
  await ws.protect("", { selectLockedCells: true, selectUnlockedCells: true, formatCells: true, formatColumns: true, formatRows: true, sort: true, autoFilter: true, insertRows: true });

  const guide = wb.addWorksheet("How to fill");
  guide.getColumn(1).width = 120;
  const notes: [string, boolean, ExcelJS.Fill?][] = [
    [input.title, true],
    ["", false],
    ["What to fill", true],
    ["Type in: Branch, Name, Account Number, IFSC Code, Bank and Branch, Pay Via, Salary, Working Days, Days Present, Reason.", false],
    ["Net Salary works itself out: Salary / Working Days x Days Present, rounded to the nearest rupee. It is locked (grey) so it can't be typed over.", false],
    ["Reason can stay blank. Use it to say why a line is different, for example 'second salary' or 'advance recovery'.", false],
    ["Pay Via: Axis for IFSC codes starting UTIB, otherwise Other bank (IMPS).", false],
    ["Empty rows under the list are ready for new staff; S.No and Net Salary fill in by themselves.", false],
    ["When this file is loaded back on the Salaries page, Net Salary is what gets paid.", false],
    ["", false],
    ["Colours", true],
    ["Orange row with red reason = duplicate: same account paid twice, or the same name on two different accounts.", false, DUP_FILL],
    ["Grey cells = worked out for you and locked.", false, LOCKED_FILL],
    ["", false],
    ["The sheet is protected without a password, only to stop accidental changes. Review > Unprotect Sheet removes it.", false],
  ];
  notes.forEach(([text, bold, cellFill], i) => {
    const cell = guide.getCell(i + 1, 1);
    cell.value = text;
    cell.font = { name: FONT, bold, size: i === 0 ? 13 : 11 };
    cell.alignment = { wrapText: true, vertical: "top" };
    if (cellFill) cell.fill = cellFill;
  });

  return Buffer.from(await wb.xlsx.writeBuffer());
}
