/**
 * PDF text. pdf.js gives the layout-aware reading when it can be
 * loaded; otherwise a built-in extractor reads standard-font text and ToUnicode-mapped fonts from
 * the content streams. Scans (no text) report `scanned: true` so the caller can route them to OCR.
 */
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";
import * as NodeZlib from "node:zlib";

export interface PdfText {
  readonly text: string;
  readonly pages: number;
  readonly engine: "pdfjs" | "builtin";
  readonly scanned: boolean;
}

const MAX_CHARS = 1_000_000;

const PDFJS_ENTRY = "pdfjs-dist/legacy/build/pdf.mjs";

const parentOf = (dir: string): string => dir.replace(/[\\/][^\\/]*$/, "");

/** Each place pdf.js may live: an explicit path, this package's install, then a sibling app's. */
const pdfjsSpecifiers = (): ReadonlyArray<string> => {
  const specifiers: string[] = [];
  const fromEnv = process.env["SLP_PDFJS_PATH"];
  if (fromEnv !== undefined && fromEnv !== "") specifiers.push(NodeURL.pathToFileURL(fromEnv).href);
  specifiers.push(PDFJS_ENTRY);
  const require = NodeModule.createRequire(import.meta.url);
  let dir = import.meta.dirname;
  for (let depth = 0; depth < 10; depth += 1) {
    for (const base of [dir, `${dir}/apps/web`]) {
      try {
        specifiers.push(
          NodeURL.pathToFileURL(require.resolve(PDFJS_ENTRY, { paths: [base] })).href,
        );
      } catch {
        continue;
      }
    }
    const parent = parentOf(dir);
    if (parent === dir || parent === "") break;
    dir = parent;
  }
  return specifiers;
};

const loadPackagedPdfjs = () => import("pdfjs-dist/legacy/build/pdf.mjs");

const importPdfjs = async (): Promise<unknown | null> => {
  for (const specifier of pdfjsSpecifiers()) {
    try {
      return specifier === PDFJS_ENTRY ? await loadPackagedPdfjs() : await import(specifier);
    } catch {
      continue;
    }
  }
  return null;
};

interface PdfjsTextItem {
  readonly str?: string;
  readonly hasEOL?: boolean;
}

const viaPdfjs = async (data: Buffer): Promise<PdfText | null> => {
  try {
    const loaded = await importPdfjs();
    if (loaded === null) return null;
    const pdfjs = loaded as {
      getDocument: (options: Record<string, unknown>) => {
        promise: Promise<{
          numPages: number;
          getPage: (n: number) => Promise<{
            getTextContent: () => Promise<{ items: ReadonlyArray<PdfjsTextItem> }>;
          }>;
          destroy: () => Promise<void>;
        }>;
      };
    };
    const doc = await pdfjs.getDocument({
      data: new Uint8Array(data),
      useSystemFonts: false,
      isEvalSupported: false,
      disableFontFace: true,
      verbosity: 0,
    }).promise;
    const pages: string[] = [];
    let length = 0;
    for (let number = 1; number <= doc.numPages && length < MAX_CHARS; number += 1) {
      const content = await (await doc.getPage(number)).getTextContent();
      const text = content.items
        .map((item) => `${item.str ?? ""}${item.hasEOL === true ? "\n" : ""}`)
        .join("");
      pages.push(text);
      length += text.length;
    }
    const pageCount = doc.numPages;
    await doc.destroy();
    const text = pages
      .map((page, index) => `--- page ${index + 1} ---\n${page.trim()}`)
      .join("\n\n");
    return {
      text: text.slice(0, MAX_CHARS),
      pages: pageCount,
      engine: "pdfjs",
      scanned: text.replace(/--- page \d+ ---|\s/g, "") === "",
    };
  } catch {
    return null;
  }
};

const latin1 = (buffer: Buffer): string => buffer.toString("latin1");

const unescapePdfString = (raw: string): string =>
  raw
    .replace(
      /\\([nrtbf()\\])/g,
      (_m, c: string) => ({ n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" })[c] ?? c,
    )
    .replace(/\\(\d{1,3})/g, (_m, octal: string) => String.fromCharCode(Number.parseInt(octal, 8)));

const parseToUnicode = (cmap: string): Map<number, string> => {
  const map = new Map<number, string>();
  const hexText = (hex: string) =>
    (hex.match(/.{1,4}/g) ?? [])
      .map((unit) => String.fromCharCode(Number.parseInt(unit, 16)))
      .join("");
  for (const block of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of (block[1] ?? "").matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]+)>/gi)) {
      map.set(Number.parseInt(pair[1] ?? "0", 16), hexText(pair[2] ?? ""));
    }
  }
  for (const block of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const range of (block[1] ?? "").matchAll(
      /<([0-9a-f]+)>\s*<([0-9a-f]+)>\s*<([0-9a-f]+)>/gi,
    )) {
      const start = Number.parseInt(range[1] ?? "0", 16);
      const end = Number.parseInt(range[2] ?? "0", 16);
      const base = Number.parseInt(range[3] ?? "0", 16);
      for (let code = start; code <= end && code - start < 65_536; code += 1) {
        map.set(code, String.fromCharCode(base + (code - start)));
      }
    }
  }
  return map;
};

const decodeStreams = (pdf: string): { dict: string; body: Buffer }[] => {
  const out: { dict: string; body: Buffer }[] = [];
  const raw = Buffer.from(pdf, "latin1");
  for (const match of pdf.matchAll(/<<((?:(?!>>\s*stream)[\s\S])*?)>>\s*stream\r?\n/g)) {
    const start = (match.index ?? 0) + match[0].length;
    const end = pdf.indexOf("endstream", start);
    if (end < 0) continue;
    let body = raw.subarray(start, end);
    if (/\/FlateDecode/.test(match[1] ?? "")) {
      try {
        body = NodeZlib.inflateSync(body);
      } catch {
        continue;
      }
    }
    out.push({ dict: match[1] ?? "", body });
  }
  return out;
};

const viaBuiltin = (data: Buffer): PdfText => {
  const pdf = latin1(data);
  const pageCount = Math.max(1, [...pdf.matchAll(/\/Type\s*\/Page\b(?!s)/g)].length);
  const streams = decodeStreams(pdf);
  const unicode = new Map<number, string>();
  for (const stream of streams) {
    const text = latin1(stream.body);
    if (/begincmap/.test(text))
      for (const [code, char] of parseToUnicode(text)) unicode.set(code, char);
  }
  const hex = (digits: string) => {
    const clean = digits.replace(/\s+/g, "");
    if (unicode.size === 0) {
      return (clean.match(/.{1,2}/g) ?? [])
        .map((byte) => String.fromCharCode(Number.parseInt(byte, 16)))
        .join("");
    }
    return (clean.match(/.{1,4}/g) ?? [])
      .map((unit) => unicode.get(Number.parseInt(unit, 16)) ?? "")
      .join("");
  };
  const pages: string[] = [];
  for (const stream of streams) {
    const text = latin1(stream.body);
    if (!/\bBT\b/.test(text)) continue;
    let out = "";
    for (const block of text.matchAll(/BT([\s\S]*?)ET/g)) {
      for (const token of (block[1] ?? "").matchAll(
        /\[((?:\\.|[^\]])*)\]\s*TJ|\(((?:\\.|[^()\\])*)\)\s*(?:Tj|'|")|<([0-9a-fA-F\s]+)>\s*Tj|(T\*|Td|TD|ET)\b/g,
      )) {
        if (token[1] !== undefined) {
          out += [
            ...token[1].matchAll(/\(((?:\\.|[^()\\])*)\)|<([0-9a-fA-F\s]+)>|(-?\d+(?:\.\d+)?)/g),
          ]
            .map((part) =>
              part[1] !== undefined
                ? unescapePdfString(part[1])
                : part[2] !== undefined
                  ? hex(part[2])
                  : Number(part[3]) < -250
                    ? " "
                    : "",
            )
            .join("");
        } else if (token[2] !== undefined) out += unescapePdfString(token[2]);
        else if (token[3] !== undefined) out += hex(token[3]);
        else if (token[4] !== undefined) out += "\n";
      }
      out += "\n";
    }
    if (out.trim() !== "") pages.push(out.replace(/\n{3,}/g, "\n\n").trim());
  }
  const text = pages.map((page, index) => `--- page ${index + 1} ---\n${page}`).join("\n\n");
  return {
    text: text.slice(0, MAX_CHARS),
    pages: pageCount,
    engine: "builtin",
    scanned: pages.length === 0,
  };
};

export const extractPdfText = async (data: Buffer): Promise<PdfText> =>
  (await viaPdfjs(data)) ?? viaBuiltin(data);

/** Exposed so tests can pin the fallback regardless of whether pdf.js resolves. */
export const extractPdfTextBuiltin = viaBuiltin;
