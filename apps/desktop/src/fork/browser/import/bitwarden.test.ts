import { describe, expect, it } from "vite-plus/test";

import {
  BitwardenExportError,
  parseBitwardenExport,
  parseBitwardenJson,
  parseCsv,
  parsePasswordCsv,
} from "./bitwarden.ts";

const jsonExport = JSON.stringify({
  encrypted: false,
  folders: [{ id: "f1", name: "Work" }],
  items: [
    {
      type: 1,
      name: "Mail",
      login: {
        uris: [{ uri: "https://mail.example/login" }, { uri: "https://alt.example" }],
        username: "will@example.com",
        password: "first password",
      },
    },
    {
      type: 1,
      name: "No URI",
      login: { uris: [], username: "will", password: "orphan" },
    },
    {
      type: 1,
      name: "No password",
      login: { uris: [{ uri: "https://empty.example" }], username: "will", password: "" },
    },
    { type: 2, name: "Note", notes: "not a login" },
    {
      type: 1,
      name: "Non-web",
      login: { uris: [{ uri: "ssh://host" }], username: "will", password: "secret" },
    },
  ],
});

const csvExport = [
  "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp",
  'Work,,login,Mail,,"",0,https://mail.example/login,will@example.com,"pass, with comma"',
  ",,note,Note,,,,,,,",
  ",,login,Bank,,,0,https://bank.example,will,bank password",
].join("\r\n");

describe("parseBitwardenJson", () => {
  it("keeps login items with an http URI and a password", () => {
    expect(parseBitwardenJson(jsonExport)).toEqual([
      {
        origin: "https://mail.example",
        username: "will@example.com",
        password: "first password",
        name: "Mail",
      },
    ]);
  });

  it("refuses an encrypted export", () => {
    expect(() => parseBitwardenJson(JSON.stringify({ encrypted: true, items: [] }))).toThrow(
      /encrypted/,
    );
  });

  it("refuses a file that is not a Bitwarden export", () => {
    expect(() => parseBitwardenJson("[]")).toThrow(BitwardenExportError);
    expect(() => parseBitwardenJson("not json")).toThrow(/not valid JSON/);
  });
});

describe("parseCsv", () => {
  it("handles quoted fields, doubled quotes and CRLF", () => {
    expect(parseCsv('a,b\r\n"x, y","he said ""hi"""\r\n')).toEqual([
      ["a", "b"],
      ["x, y", 'he said "hi"'],
    ]);
  });

  it("drops a byte order mark and a trailing empty row", () => {
    expect(parseCsv("\uFEFFa,b\n1,2\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });
});

describe("parsePasswordCsv", () => {
  it("reads Bitwarden's CSV export and skips non-login rows", () => {
    expect(parsePasswordCsv(csvExport, { loginOnly: true })).toEqual([
      {
        origin: "https://mail.example",
        username: "will@example.com",
        password: "pass, with comma",
        name: "Mail",
      },
      {
        origin: "https://bank.example",
        username: "will",
        password: "bank password",
        name: "Bank",
      },
    ]);
  });

  it("reads Chromium's own password export, which Arc produces", () => {
    const chromium = [
      "name,url,username,password,note",
      "Mail,https://mail.example/login,will@example.com,first password,",
      "Bank,https://bank.example,will,bank password,",
    ].join("\n");
    expect(parsePasswordCsv(chromium).map((entry) => entry.origin)).toEqual([
      "https://mail.example",
      "https://bank.example",
    ]);
  });

  it("refuses a CSV without url and password columns", () => {
    expect(() => parsePasswordCsv("name,note\nA,B")).toThrow(/url and password/);
  });
});

describe("parseBitwardenExport", () => {
  it("picks the parser from the file's first character", () => {
    expect(parseBitwardenExport(jsonExport)).toHaveLength(1);
    expect(parseBitwardenExport(csvExport)).toHaveLength(2);
  });

  it("refuses an empty file", () => {
    expect(() => parseBitwardenExport("   ")).toThrow(/empty/);
  });
});
