/**
 * Authenticator seeds out of Bitwarden's unencrypted export (CSV `login_totp`, JSON
 * `login.totp`), keyed by the login's origin and username so a `totp:<origin>#<username>`
 * reference resolves. Items without a valid seed or an http(s) URI are skipped.
 */
import { parseCsv } from "../browser/import/bitwarden.ts";
import { parseTotpSecret, type TotpSecret } from "./totp.ts";

export interface ImportedSeed {
  readonly origin: string;
  readonly username: string;
  readonly seed: TotpSecret;
  readonly raw: string;
}

const originOf = (uri: string): string | null => {
  const trimmed = uri.trim();
  if (trimmed === "") return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
  } catch {
    return null;
  }
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const seedsFromBitwardenCsv = (text: string): ReadonlyArray<ImportedSeed> => {
  const [header, ...rows] = parseCsv(text);
  if (header === undefined) return [];
  const column = (name: string) => header.indexOf(name);
  const uri = column("login_uri");
  const user = column("login_username");
  const totp = column("login_totp");
  if (uri < 0 || totp < 0) return [];
  const out: ImportedSeed[] = [];
  for (const row of rows) {
    const raw = (row[totp] ?? "").trim();
    const origin = originOf((row[uri] ?? "").split(/\s+/)[0] ?? "");
    const seed = raw === "" ? null : parseTotpSecret(raw);
    if (origin !== null && seed !== null) {
      out.push({ origin, username: user < 0 ? "" : (row[user] ?? ""), seed, raw });
    }
  }
  return out;
};

export const seedsFromBitwardenJson = (text: string): ReadonlyArray<ImportedSeed> => {
  const parsed: unknown = JSON.parse(text);
  const items = isObject(parsed) && Array.isArray(parsed["items"]) ? parsed["items"] : [];
  const out: ImportedSeed[] = [];
  for (const item of items) {
    if (!isObject(item) || !isObject(item["login"])) continue;
    const login = item["login"];
    const raw = typeof login["totp"] === "string" ? login["totp"].trim() : "";
    const uris = Array.isArray(login["uris"]) ? login["uris"] : [];
    const first = uris.find(isObject);
    const origin = originOf(
      first !== undefined && typeof first["uri"] === "string" ? first["uri"] : "",
    );
    const seed = raw === "" ? null : parseTotpSecret(raw);
    if (origin !== null && seed !== null) {
      out.push({
        origin,
        username: typeof login["username"] === "string" ? login["username"] : "",
        seed,
        raw,
      });
    }
  }
  return out;
};
