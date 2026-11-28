// @effect-diagnostics extendsNativeError:off - The import maps this to a tagged error at its boundary.
/**
 * Bitwarden's unencrypted export, JSON or CSV, as the user picks it from Bitwarden's own
 * "Export vault" dialog. Only login items with an http(s) URI and a password are kept.
 */

export interface BitwardenCredential {
  readonly origin: string;
  readonly username: string;
  readonly password: string;
  readonly name: string;
}

export class BitwardenExportError extends Error {
  override readonly name = "BitwardenExportError";
}

const originOf = (uri: string): string | null => {
  const trimmed = uri.trim();
  if (trimmed === "") return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.hostname === "") return null;
    return url.origin;
  } catch {
    return null;
  }
};

/** RFC 4180 with quoted fields, doubled quotes and CRLF or LF row ends. */
export const parseCsv = (text: string): ReadonlyArray<ReadonlyArray<string>> => {
  const rows: Array<Array<string>> = [];
  let row: Array<string> = [];
  let field = "";
  let quoted = false;
  let index = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const endRow = () => {
    row.push(field);
    field = "";
    if (!(row.length === 1 && row[0] === "")) rows.push(row);
    row = [];
  };
  while (index < text.length) {
    const character = text[index] ?? "";
    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 2;
          continue;
        }
        quoted = false;
        index += 1;
        continue;
      }
      field += character;
      index += 1;
      continue;
    }
    if (character === '"' && field === "") {
      quoted = true;
      index += 1;
      continue;
    }
    if (character === ",") {
      row.push(field);
      field = "";
      index += 1;
      continue;
    }
    if (character === "\r" || character === "\n") {
      index += character === "\r" && text[index + 1] === "\n" ? 2 : 1;
      endRow();
      continue;
    }
    field += character;
    index += 1;
  }
  if (field !== "" || row.length > 0) endRow();
  return rows;
};

const URL_KEYS = ["login_uri", "url", "uri", "website"];
const USERNAME_KEYS = ["login_username", "username", "login"];
const PASSWORD_KEYS = ["login_password", "password"];
const NAME_KEYS = ["name", "title"];

const columnIndex = (header: ReadonlyArray<string>, keys: ReadonlyArray<string>): number => {
  for (const key of keys) {
    const index = header.indexOf(key);
    if (index >= 0) return index;
  }
  return -1;
};

/**
 * Chromium's own password export (`name,url,username,password,note`), which Arc's password
 * settings produce, and Bitwarden's CSV share these columns.
 */
export const parsePasswordCsv = (
  text: string,
  options: { readonly loginOnly?: boolean } = {},
): ReadonlyArray<BitwardenCredential> => {
  const rows = parseCsv(text);
  const header = (rows[0] ?? []).map((cell) => cell.trim().toLowerCase());
  const urlColumn = columnIndex(header, URL_KEYS);
  const passwordColumn = columnIndex(header, PASSWORD_KEYS);
  if (urlColumn < 0 || passwordColumn < 0) {
    throw new BitwardenExportError("This CSV has no url and password columns");
  }
  const usernameColumn = columnIndex(header, USERNAME_KEYS);
  const nameColumn = columnIndex(header, NAME_KEYS);
  const typeColumn = options.loginOnly === true ? header.indexOf("type") : -1;
  const out: Array<BitwardenCredential> = [];
  for (const row of rows.slice(1)) {
    if (typeColumn >= 0 && (row[typeColumn] ?? "").trim().toLowerCase() !== "login") continue;
    const origin = originOf(row[urlColumn] ?? "");
    const password = row[passwordColumn] ?? "";
    if (origin === null || password === "") continue;
    out.push({
      origin,
      username: usernameColumn >= 0 ? (row[usernameColumn] ?? "") : "",
      password,
      name: nameColumn >= 0 ? (row[nameColumn] ?? "") : "",
    });
  }
  return out;
};

/** @public */
export const parseBitwardenCsv = (text: string): ReadonlyArray<BitwardenCredential> =>
  parsePasswordCsv(text, { loginOnly: true });

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asString = (value: unknown): string => (typeof value === "string" ? value : "");

export const parseBitwardenJson = (text: string): ReadonlyArray<BitwardenCredential> => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new BitwardenExportError("This file is not valid JSON");
  }
  if (!isObject(parsed)) throw new BitwardenExportError("This file is not a Bitwarden export");
  if (parsed["encrypted"] === true) {
    throw new BitwardenExportError("This export is encrypted; export an unencrypted JSON file");
  }
  const items = Array.isArray(parsed["items"]) ? parsed["items"] : [];
  const out: Array<BitwardenCredential> = [];
  for (const item of items) {
    if (!isObject(item)) continue;
    if (item["type"] !== 1 && item["type"] !== "login") continue;
    const login = isObject(item["login"]) ? item["login"] : undefined;
    if (login === undefined) continue;
    const password = asString(login["password"]);
    if (password === "") continue;
    const uris = Array.isArray(login["uris"]) ? login["uris"] : [];
    const origin = uris
      .map((entry) => (isObject(entry) ? originOf(asString(entry["uri"])) : null))
      .find((candidate) => candidate !== null);
    if (origin === undefined || origin === null) continue;
    out.push({
      origin,
      username: asString(login["username"]),
      password,
      name: asString(item["name"]),
    });
  }
  return out;
};

/** Picks the parser from the file's first non-space character. */
export const parseBitwardenExport = (text: string): ReadonlyArray<BitwardenCredential> => {
  const trimmed = text.trimStart();
  if (trimmed === "") throw new BitwardenExportError("The file is empty");
  return trimmed.startsWith("{") || trimmed.startsWith("[")
    ? parseBitwardenJson(text)
    : parseBitwardenCsv(text);
};
