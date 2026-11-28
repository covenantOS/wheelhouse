import * as NodeZlib from "node:zlib";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { describe, expect, it } from "vite-plus/test";
import { it as effectIt } from "@effect/vitest";

import { sharedSecretRegistry } from "../secrets/redact.ts";
import { parseDelimited } from "./csv.ts";
import { readDocumentBuffer, readDocumentFile } from "./documents.ts";
import { extractPdfTextBuiltin } from "./pdf.ts";

const zipOf = (files: Record<string, string>, deflate = true): Buffer => {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = Buffer.from(name);
    const data = Buffer.from(content);
    const packed = deflate ? NodeZlib.deflateRawSync(data) : data;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(NodeZlib.crc32(data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt32LE(NodeZlib.crc32(data), 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
};

const XLSX = (deflate: boolean) =>
  zipOf(
    {
      "xl/workbook.xml":
        '<workbook><sheets><sheet name="Jobs &amp; Quotes" sheetId="1" r:id="rId1"/><sheet name="Empty" sheetId="2" r:id="rId2"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels":
        '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
      "xl/sharedStrings.xml":
        "<sst><si><t>Client</t></si><si><t>Amount</t></si><si><t>Kincaid &amp; Sons</t></si><si><r><t>Paid</t></r><r><t> in full</t></r></si></sst>",
      "xl/worksheets/sheet1.xml":
        '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="inlineStr"><is><t>Note</t></is></c></row>' +
        '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>1250.5</v></c><c r="C2" t="b"><v>1</v></c><c r="D2" t="s"><v>3</v></c></row></sheetData></worksheet>',
      "xl/worksheets/sheet2.xml": "<worksheet><sheetData/></worksheet>",
    },
    deflate,
  );

describe("csv", () => {
  it("handles quotes, embedded newlines, CRLF and a BOM", () => {
    expect(parseDelimited('﻿a,b\r\n"x, y","say ""hi"""\r\n"line1\nline2",\r\n')).toEqual([
      ["a", "b"],
      ["x, y", 'say "hi"'],
      ["line1\nline2", ""],
    ]);
  });
});

describe("readDocumentBuffer", () => {
  it("reads a CSV into a typed table and masks a card number in it", async () => {
    const result = await readDocumentBuffer(
      "clients.csv",
      Buffer.from("name,card\nKincaid,4242 4242 4242 4242\nAcme,none\n"),
    );
    expect(result._tag).toBe("Table");
    if (result._tag !== "Table") return;
    expect(result.sheets[0]?.headers).toEqual(["name", "card"]);
    expect(JSON.stringify(result)).not.toContain("4242 4242 4242 4242");
    expect(result.sheets[0]?.rows[0]?.[0]).toBe("Kincaid");
  });

  it.each([true, false])(
    "reads an XLSX with shared and inline strings (deflate=%s)",
    async (deflate) => {
      const result = await readDocumentBuffer("jobs.xlsx", XLSX(deflate));
      expect(result._tag).toBe("Table");
      if (result._tag !== "Table") return;
      expect(result.sheets.map((sheet) => sheet.name)).toEqual(["Jobs & Quotes", "Empty"]);
      expect(result.sheets[0]?.headers).toEqual(["Client", "Amount", "", "Note"]);
      expect(result.sheets[0]?.rows[0]).toEqual(["Kincaid & Sons", 1250.5, true, "Paid in full"]);
    },
  );

  it("reads a DOCX and a PDF with standard fonts", async () => {
    const docx = zipOf({
      "word/document.xml":
        '<w:document><w:body><w:p><w:r><w:t>Service agreement</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">Term: </w:t></w:r><w:r><w:t>12 months</w:t></w:r></w:p></w:body></w:document>',
    });
    const text = await readDocumentBuffer("contract.docx", docx);
    expect(text).toEqual({ _tag: "Text", text: "Service agreement\nTerm: 12 months", pages: null });
    const content =
      "BT /F1 18 Tf 72 720 Td (Invoice 1042) Tj 0 -24 Td [(Total due: ) -20 ($1,250.00)] TJ ET";
    const pdf = Buffer.from(
      `%PDF-1.4\n3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>\nendobj\n4 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n%%EOF`,
      "latin1",
    );
    const read = await readDocumentBuffer("invoice.pdf", pdf);
    expect(read._tag).toBe("Text");
    if (read._tag === "Text") {
      expect(read.text).toContain("Invoice 1042");
      expect(read.text).toContain("Total due: $1,250.00");
    }
  });

  it("extracts text from a Flate stream with a ToUnicode map in the built-in reader", () => {
    const cmap = "begincmap\n2 beginbfchar\n<0001> <0048>\n<0002> <0069>\nendbfchar\nendcmap";
    const content = "BT /F1 12 Tf <00010002> Tj ET";
    const { deflateSync } = require("node:zlib") as typeof import("node:zlib");
    const pack = (text: string) => deflateSync(Buffer.from(text));
    const body = Buffer.concat([
      Buffer.from(
        "%PDF-1.5\n1 0 obj\n<< /Type /Page >>\nendobj\n5 0 obj\n<< /Filter /FlateDecode >>\nstream\n",
        "latin1",
      ),
      pack(cmap),
      Buffer.from("\nendstream\nendobj\n6 0 obj\n<< /Filter /FlateDecode >>\nstream\n", "latin1"),
      pack(content),
      Buffer.from("\nendstream\nendobj\n%%EOF", "latin1"),
    ]);
    const result = extractPdfTextBuiltin(body);
    expect(result.engine).toBe("builtin");
    expect(result.text).toContain("Hi");
    expect(result.scanned).toBe(false);
  });

  it("flags a text-less PDF as scanned and refuses unknown, media and oversize inputs", async () => {
    expect(extractPdfTextBuiltin(Buffer.from("%PDF-1.4\n%%EOF", "latin1")).scanned).toBe(true);
    await expect(readDocumentBuffer("a.xyz", Buffer.from("x"))).rejects.toMatchObject({
      code: "unsupported",
    });
    await expect(readDocumentBuffer("call.mp4", Buffer.from("x"))).rejects.toMatchObject({
      _tag: "DocumentReadError",
      code: "media",
    });
    await expect(readDocumentBuffer("broken.xlsx", Buffer.from("not a zip"))).rejects.toMatchObject(
      { code: "corrupt" },
    );
  });

  it("scrubs registry values from a document", async () => {
    sharedSecretRegistry.add("Zebra-77-token", 60_000);
    const result = await readDocumentBuffer(
      "note.txt",
      Buffer.from("the key is Zebra-77-token ok"),
    );
    expect(result).toEqual({ _tag: "Text", text: "the key is [redacted] ok", pages: null });
  });
});

describe("readDocumentFile", () => {
  effectIt.live("returns images by path and reads text files from disk", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "slpb-l14-doc-" });
      yield* fs.writeFile(path.join(dir, "shot.png"), Uint8Array.from([0x89, 0x50]));
      yield* fs.writeFileString(path.join(dir, "a.txt"), "hello");
      expect(yield* readDocumentFile(path.join(dir, "shot.png"))).toEqual({
        _tag: "Image",
        path: path.join(dir, "shot.png"),
      });
      expect(yield* readDocumentFile(path.join(dir, "a.txt"))).toEqual({
        _tag: "Text",
        text: "hello",
        pages: null,
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
