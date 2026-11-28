/** XLSX into typed tables: sheet names, shared strings, inline strings, numbers and booleans. */
import { readZip, ZipError, type ZipEntry } from "./zip.ts";

export interface TableSheet {
  readonly name: string;
  readonly headers: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<ReadonlyArray<string | number | boolean | null>>;
}

export const MAX_SHEET_ROWS = 5_000;
const MAX_SHEET_COLUMNS = 200;

const decodeEntities = (text: string): string =>
  text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&amp;/g, "&");

const textOf = (xml: string): string =>
  [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)]
    .map((match) => decodeEntities(match[1] ?? ""))
    .join("");

const columnIndex = (ref: string): number => {
  let value = 0;
  for (const char of ref.replace(/[^A-Z]/gi, "").toUpperCase())
    value = value * 26 + (char.charCodeAt(0) - 64);
  return value - 1;
};

const attr = (tag: string, name: string): string | null =>
  new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? null;

const entryText = (entries: ReadonlyMap<string, ZipEntry>, name: string): string | null =>
  entries.get(name)?.read().toString("utf8") ?? null;

export const readXlsx = (buffer: Buffer): ReadonlyArray<TableSheet> => {
  const entries = readZip(buffer);
  const workbook = entryText(entries, "xl/workbook.xml");
  if (workbook === null) throw new ZipError({ message: "Not an Excel workbook." });
  const rels = entryText(entries, "xl/_rels/workbook.xml.rels") ?? "";
  const targets = new Map<string, string>();
  for (const match of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(match[0], "Id");
    const target = attr(match[0], "Target");
    if (id !== null && target !== null) {
      targets.set(
        id,
        target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`,
      );
    }
  }
  const sharedXml = entryText(entries, "xl/sharedStrings.xml");
  const shared =
    sharedXml === null
      ? []
      : [...sharedXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((match) =>
          textOf(match[1] ?? ""),
        );
  const sheets: TableSheet[] = [];
  let ordinal = 0;
  for (const match of workbook.matchAll(/<sheet\b[^>]*>/g)) {
    ordinal += 1;
    const name = decodeEntities(attr(match[0], "name") ?? `Sheet${ordinal}`);
    const relId = attr(match[0], "r:id");
    const path =
      (relId === null ? null : targets.get(relId)) ?? `xl/worksheets/sheet${ordinal}.xml`;
    const xml = entryText(entries, path);
    if (xml === null) continue;
    const grid: Array<Array<string | number | boolean | null>> = [];
    for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      if (grid.length >= MAX_SHEET_ROWS + 1) break;
      const row: Array<string | number | boolean | null> = [];
      for (const cellMatch of (rowMatch[1] ?? "").matchAll(
        /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g,
      )) {
        const tag = cellMatch[1] ?? "";
        const body = cellMatch[2] ?? "";
        const at = columnIndex(attr(` ${tag}`, "r") ?? "");
        if (at < 0 || at >= MAX_SHEET_COLUMNS) continue;
        const type = attr(` ${tag}`, "t");
        const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? null;
        let value: string | number | boolean | null = null;
        if (type === "s" && raw !== null) value = shared[Number(raw)] ?? null;
        else if (type === "inlineStr") value = textOf(body);
        else if (type === "b") value = raw === "1";
        else if (type === "str" || type === "e") value = raw === null ? null : decodeEntities(raw);
        else if (raw !== null)
          value = Number.isNaN(Number(raw)) ? decodeEntities(raw) : Number(raw);
        while (row.length < at) row.push(null);
        row[at] = value;
      }
      grid.push(row);
    }
    const [head = [], ...rest] = grid;
    sheets.push({
      name,
      headers: head.map((cell) => (cell === null ? "" : String(cell))),
      rows: rest,
    });
  }
  return sheets;
};

/** DOCX body text: paragraphs joined by newlines. */
export const readDocx = (buffer: Buffer): string => {
  const entries = readZip(buffer);
  const xml = entryText(entries, "word/document.xml");
  if (xml === null) throw new ZipError({ message: "Not a Word document." });
  return [...xml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)]
    .map((paragraph) =>
      decodeEntities(
        [...(paragraph[1] ?? "").matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>/g)]
          .map((part) => (part[0] === "<w:tab/>" ? "\t" : (part[1] ?? "")))
          .join(""),
      ),
    )
    .join("\n");
};
