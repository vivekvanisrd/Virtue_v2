import { deflateRawSync, inflateRawSync } from "node:zlib";
import { AXIS_TEMPLATE_BASE64, OTHER_TEMPLATE_BASE64 } from "./bank-templates";
import { makeNicknames, PAYMENT_MODE } from "./core";

/**
 * Writes rows into the bank's own .xlsx parts, leaving headers, styles and every other
 * part as they are. A spreadsheet library would rewrite the file in its own shape; the
 * bank accepted files of exactly this shape from the desktop tool.
 */

const SHEET_PART = "xl/worksheets/sheet1.xml";
const STRINGS_PART = "xl/sharedStrings.xml";

export type BankRow = { name: string; accountNo: string; ifsc: string; amount: number };

type ZipPart = { name: string; data: Buffer };

function readZip(file: Buffer): ZipPart[] {
  let end = file.length - 22;
  while (end >= 0 && file.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error("Bank template is not a valid file.");
  const count = file.readUInt16LE(end + 10);
  let at = file.readUInt32LE(end + 16);
  const parts: ZipPart[] = [];
  for (let i = 0; i < count; i++) {
    const method = file.readUInt16LE(at + 10);
    const compressedSize = file.readUInt32LE(at + 20);
    const nameLength = file.readUInt16LE(at + 28);
    const extraLength = file.readUInt16LE(at + 30);
    const commentLength = file.readUInt16LE(at + 32);
    const localOffset = file.readUInt32LE(at + 42);
    const name = file.toString("utf8", at + 46, at + 46 + nameLength);
    const dataStart = localOffset + 30 + file.readUInt16LE(localOffset + 26) + file.readUInt16LE(localOffset + 28);
    const raw = file.subarray(dataStart, dataStart + compressedSize);
    parts.push({ name, data: method === 0 ? Buffer.from(raw) : inflateRawSync(raw) });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return parts;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function writeZip(parts: ZipPart[]): Buffer {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const part of parts) {
    const name = Buffer.from(part.name, "utf8");
    const packed = deflateRawSync(part.data);
    const crc = crc32(part.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0x5821, 12); // 01/01/2024, a fixed date: the parts carry no real one
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(part.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, packed);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt16LE(0x5821, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(part.data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, name);
    offset += local.length + name.length + packed.length;
  }
  const centralData = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(centralData.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralData, end]);
}

function columnLetter(col: number): string {
  let letters = "";
  for (let n = col; n > 0; n = Math.floor((n - 1) / 26)) letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  return letters;
}

function escapeXml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** A cell value: text is stored as a shared string, numbers (and date serials) as they are. */
type Cell = string | number;

function fillTemplate(templateBase64: string, count: number, writeRow: (i: number) => Record<number, Cell>): Buffer {
  const parts = readZip(Buffer.from(templateBase64, "base64"));
  const sheetPart = parts.find((p) => p.name === SHEET_PART);
  const stringsPart = parts.find((p) => p.name === STRINGS_PART);
  if (!sheetPart || !stringsPart) throw new Error("Bank template is missing a part.");

  let sheet = sheetPart.data.toString("utf8");
  let strings = stringsPart.data.toString("utf8");
  const styleRow = sheet.match(/<row r="2"([^>]*)>([\s\S]*?)<\/row>/);
  if (!styleRow || styleRow.index === undefined) throw new Error("Bank template has no style row.");
  const styles: Record<string, string> = {};
  for (const m of styleRow[2].matchAll(/<c r="([A-Z]+)2" s="(\d+)"/g)) styles[m[1]] = m[2];

  const stringCount = (strings.match(/<si>/g) ?? []).length;
  const newStrings: string[] = [];
  const indexOf = new Map<string, number>();
  let totalRefs = (sheet.match(/t="s"/g) ?? []).length;
  const rows: string[] = [];

  for (let i = 0; i < count; i++) {
    const rowNumber = i + 2;
    const values = writeRow(i);
    const cells = Object.keys(values)
      .map(Number)
      .sort((a, b) => a - b)
      .map((col) => {
        const letter = columnLetter(col);
        const value = values[col];
        const style = styles[letter] ?? "0";
        if (typeof value === "string") {
          if (!indexOf.has(value)) {
            indexOf.set(value, stringCount + newStrings.length);
            newStrings.push(`<si><t>${escapeXml(value)}</t></si>`);
          }
          totalRefs++;
          return `<c r="${letter}${rowNumber}" s="${style}" t="s"><v>${indexOf.get(value)}</v></c>`;
        }
        return `<c r="${letter}${rowNumber}" s="${style}"><v>${value}</v></c>`;
      });
    rows.push(`<row r="${rowNumber}"${styleRow[1]}>${cells.join("")}</row>`);
  }

  sheet = sheet.slice(0, styleRow.index) + rows.join("") + sheet.slice(styleRow.index + styleRow[0].length);
  sheet = sheet.replace(/(<dimension ref="A1:[A-Z]+)\d+"/, `$1${count + 1}"`);
  strings = strings.replace("</sst>", newStrings.join("") + "</sst>");
  strings = strings.replace(/\bcount="\d+"/, `count="${totalRefs}"`);
  strings = strings.replace(/uniqueCount="\d+"/, `uniqueCount="${stringCount + newStrings.length}"`);

  return writeZip(
    parts.map((part) => {
      if (part.name === SHEET_PART) return { name: part.name, data: Buffer.from(sheet, "utf8") };
      if (part.name === STRINGS_PART) return { name: part.name, data: Buffer.from(strings, "utf8") };
      return part;
    })
  );
}

/** payDate is yyyy-mm-dd. Axis wants a real date cell, stored as an Excel day number. */
function excelSerial(payDate: string): number {
  const [y, m, d] = payDate.split("-").map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);
}

export function writeAxisFile(rows: BankRow[], references: string[], debitAccount: string, payDate: string): Buffer {
  const serial = excelSerial(payDate);
  return fillTemplate(AXIS_TEMPLATE_BASE64, rows.length, (i) => ({
    1: debitAccount,
    2: rows[i].amount,
    4: rows[i].accountNo,
    5: serial,
    6: references[i],
    8: rows[i].name,
  }));
}

/** The other-bank template wants the date as dd/mm/yyyy text. */
export function writeOtherBanksFile(rows: BankRow[], references: string[], debitAccount: string, payDate: string): Buffer {
  const [y, m, d] = payDate.split("-");
  const nicknames = makeNicknames(rows);
  return fillTemplate(OTHER_TEMPLATE_BASE64, rows.length, (i) => ({
    1: debitAccount,
    2: rows[i].amount,
    4: rows[i].name,
    5: rows[i].accountNo,
    6: rows[i].ifsc,
    7: `${d}/${m}/${y}`,
    8: PAYMENT_MODE,
    9: references[i],
    10: nicknames[i],
  }));
}
