// Read phone numbers out of an Excel (.xlsx) or CSV file. No library: an .xlsx is a zip of small XML files.
import "server-only";
import zlib from "node:zlib";

const MAX_XML = 40 * 1024 * 1024;

function unzip(buf: Buffer): Map<string, () => string> {
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error("not a zip");
  const files = new Map<string, () => string>();
  let p = buf.readUInt32LE(end + 16);
  for (let i = buf.readUInt16LE(end + 10); i > 0; i--) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("damaged zip");
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), at = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    files.set(name, () => {
      const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
      const raw = buf.subarray(start, start + size);
      return (method === 0 ? raw : zlib.inflateRawSync(raw, { maxOutputLength: MAX_XML })).toString("utf8");
    });
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return files;
}

const unescape = (s: string) => s.replace(/&#(x?)([0-9a-f]+);/gi, (_, x, n) => String.fromCodePoint(parseInt(n, x ? 16 : 10)))
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const texts = (xml: string) => unescape([...xml.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([^<]*)<\/(?:\w+:)?t>/g)].map((m) => m[1]).join(""));
const colNo = (ref: string) => [...ref.replace(/\d/g, "")].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

function readXlsx(buf: Buffer): string[][] {
  const files = unzip(buf);
  const shared = [...(files.get("xl/sharedStrings.xml")?.() ?? "").matchAll(/<(?:\w+:)?si(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?si>/g)].map((m) => texts(m[1]));
  const rows: string[][] = [];
  for (const [name, read] of files) {
    if (!/^xl\/worksheets\/[^/]+\.xml$/.test(name)) continue;
    for (const r of read().matchAll(/<(?:\w+:)?row(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?row>/g)) {
      const row: string[] = [];
      for (const c of r[1].matchAll(/<(?:\w+:)?c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
        const type = /\bt="(\w+)"/.exec(c[1])?.[1], ref = /\br="([A-Z]+)\d+"/.exec(c[1])?.[1];
        const v = /<(?:\w+:)?v(?:\s[^>]*)?>([^<]*)</.exec(c[2] ?? "")?.[1] ?? "";
        let value = type === "s" ? shared[Number(v)] ?? "" : type === "inlineStr" ? texts(c[2] ?? "") : unescape(v);
        // Excel may store a long number as 9.19876543210E11.
        if (!type && /^\d(\.\d+)?E\+?\d+$/i.test(value)) value = String(Math.round(Number(value)));
        row[ref ? colNo(ref) : row.length] = value;
      }
      rows.push(Array.from(row, (x) => x ?? ""));
    }
  }
  return rows;
}

function readCsv(text: string): string[][] {
  const head = text.slice(0, 2000);
  const sep = [",", ";", "\t"].sort((a, b) => head.split(b).length - head.split(a).length)[0];
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") { if (cell || row.length) rows.push([...row, cell]); row = []; cell = ""; }
    else cell += ch;
  }
  if (cell || row.length) rows.push([...row, cell]);
  return rows;
}

/** 91XXXXXXXXXX for an Indian mobile, "abroad" for another country's number, null for anything else. */
function readPhone(s: string): string | null {
  const t = s.trim();
  if (!/^\+?[\d\s().-]{8,22}$/.test(t)) return null;
  let d = t.replace(/\D/g, "");
  const plus = t.startsWith("+");
  if (!plus) d = d.replace(/^0+/, "");
  if (!plus && /^[6-9]\d{9}$/.test(d)) return "91" + d;
  if (/^91[6-9]\d{9}$/.test(d)) return d;
  if (d.startsWith("91") && d.length === 12) return null;
  return plus && d.length >= 8 && d.length <= 15 ? "abroad" : null;
}

export type ContactFile = { people: { phone: string; name: string }[]; abroad: number; duplicates: number };

/** Finds the column that holds the numbers, and a name column if there is one. */
export function readContactFile(buf: Buffer): ContactFile {
  const rows = buf.subarray(0, 2).toString() === "PK" ? readXlsx(buf) : readCsv(buf.toString("utf8").replace(/^\uFEFF/, ""));
  const width = rows.reduce((n, r) => Math.max(n, r.length), 0);
  let best = -1, most = 0;
  for (let c = 0; c < width; c++) {
    const n = rows.filter((r) => readPhone(r[c] ?? "")).length;
    if (n > most) { most = n; best = c; }
  }
  const header = rows.slice(0, 15).find((r) => r.some((x) => /^\s*(full |customer |contact )?name\s*$/i.test(x ?? "")));
  const nameCol = header ? header.findIndex((x) => /^\s*(full |customer |contact )?name\s*$/i.test(x ?? "")) : -1;
  const people = new Map<string, string>();
  let abroad = 0, duplicates = 0;
  if (best >= 0) for (const r of rows) {
    const phone = readPhone(r[best] ?? "");
    if (!phone) continue;
    if (phone === "abroad") { abroad++; continue; }
    if (people.has(phone)) duplicates++;
    const name = nameCol >= 0 ? (r[nameCol] ?? "").replace(/\s+/g, " ").trim().slice(0, 80) : "";
    people.set(phone, people.get(phone) || name);
  }
  return { people: [...people].map(([phone, name]) => ({ phone, name })), abroad, duplicates };
}
