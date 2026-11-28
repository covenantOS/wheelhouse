/**
 * Turns what Keystone, Flow, the vault and the saved preferences know into canonical facts with
 * their provenance. Each extractor is tolerant of the source's shape: it walks the JSON or text
 * for known keys and keeps the path it found the value under, so a chip can say where it came
 * from ("client_profile.contacts[0].phone, updated 2 days ago").
 */
import type { JsonValue } from "@t3tools/contracts";

import type { CanonicalKey } from "./fieldMap.ts";

export type FactSource = "keystone" | "flow" | "vault" | "prefs" | "human";

export interface Fact {
  readonly key: CanonicalKey;
  readonly value: string;
  readonly source: FactSource;
  readonly detail: string;
  readonly updatedAt: string | null;
  readonly confidence: number;
}

export type FactMap = Partial<Record<CanonicalKey, Fact>>;

const ALIASES: Readonly<Record<CanonicalKey, ReadonlyArray<string>>> = {
  firstName: ["firstname", "first_name", "givenname", "given_name"],
  lastName: ["lastname", "last_name", "familyname", "family_name", "surname"],
  fullName: [
    "fullname",
    "full_name",
    "contactname",
    "contact_name",
    "ownername",
    "owner_name",
    "owner",
    "contact",
  ],
  email: ["email", "emailaddress", "email_address", "contactemail", "contact_email"],
  phone: [
    "phone",
    "phonenumber",
    "phone_number",
    "telephone",
    "mobile",
    "contactphone",
    "contact_phone",
    "cell",
  ],
  company: [
    "company",
    "companyname",
    "company_name",
    "businessname",
    "business_name",
    "organization",
    "legalname",
    "legal_name",
    "name",
  ],
  jobTitle: ["jobtitle", "job_title", "title", "role", "position"],
  website: [
    "website",
    "url",
    "site",
    "domain",
    "websiteurl",
    "website_url",
    "maindomain",
    "main_domain",
  ],
  address1: [
    "address",
    "address1",
    "address_1",
    "street",
    "streetaddress",
    "street_address",
    "addressline1",
    "address_line1",
  ],
  address2: ["address2", "address_2", "addressline2", "address_line2", "suite", "unit"],
  city: ["city", "town"],
  state: ["state", "province", "region"],
  zip: ["zip", "zipcode", "zip_code", "postalcode", "postal_code", "postcode"],
  country: ["country", "countrycode", "country_code"],
  username: ["username", "user_name", "login"],
  message: [],
};

const UPDATED_KEYS = [
  "updatedAt",
  "updated_at",
  "lastUpdated",
  "last_updated",
  "modifiedAt",
  "asOf",
];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const scalar = (value: unknown): string | null => {
  if (typeof value === "string") {
    const text = value.trim();
    return text === "" || text.length > 500 ? null : text;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
};

const normalizeKey = (key: string): string => key.toLowerCase().replace(/[\s-]+/g, "_");

const keyOf = (rawKey: string): CanonicalKey | null => {
  const key = normalizeKey(rawKey);
  for (const [canonical, names] of Object.entries(ALIASES) as Array<
    [CanonicalKey, ReadonlyArray<string>]
  >) {
    if (names.includes(key)) return canonical;
  }
  return null;
};

const SOURCE_CONFIDENCE: Readonly<Record<FactSource, number>> = {
  prefs: 0.98,
  human: 0.99,
  keystone: 0.92,
  flow: 0.88,
  vault: 0.78,
};

const updatedOf = (node: Record<string, unknown>): string | null => {
  for (const key of UPDATED_KEYS) {
    const value = scalar(node[key]);
    if (value !== null && !Number.isNaN(Date.parse(value))) return value;
  }
  return null;
};

/** Walks a JSON document; shallower paths win, so the top-level phone beats one nested in a note. */
export const factsFromJson = (
  root: unknown,
  source: FactSource,
  label: string,
  inheritedUpdatedAt: string | null = null,
): FactMap => {
  const found: Array<{ fact: Fact; depth: number }> = [];
  const walk = (node: unknown, path: string, depth: number, updatedAt: string | null) => {
    if (depth > 5) return;
    if (Array.isArray(node)) {
      node
        .slice(0, 5)
        .forEach((entry, index) => walk(entry, `${path}[${index}]`, depth + 1, updatedAt));
      return;
    }
    if (!isRecord(node)) return;
    const here = updatedOf(node) ?? updatedAt;
    for (const [rawKey, value] of Object.entries(node)) {
      const key =
        normalizeKey(rawKey) === "name" && /contact|owner|person|people/i.test(path)
          ? "fullName"
          : keyOf(rawKey);
      const text = scalar(value);
      if (key !== null && text !== null) {
        found.push({
          depth,
          fact: {
            key,
            value: text,
            source,
            detail: `${label}.${path === "" ? rawKey : `${path}.${rawKey}`}`,
            updatedAt: here,
            confidence: SOURCE_CONFIDENCE[source],
          },
        });
      } else if (typeof value === "object" && value !== null) {
        walk(value, path === "" ? rawKey : `${path}.${rawKey}`, depth + 1, here);
      }
    }
  };
  walk(root, "", 0, inheritedUpdatedAt);
  const map: FactMap = {};
  for (const entry of found.toSorted((a, b) => a.depth - b.depth)) {
    if (map[entry.fact.key] === undefined) map[entry.fact.key] = entry.fact;
  }
  return map;
};

/** "Email: a@example.com" lines and YAML front matter in a vault People note. */
export const factsFromNote = (
  text: string,
  noteName: string,
  updatedAt: string | null,
): FactMap => {
  const map: FactMap = {};
  for (const line of text.split(/\r?\n/).slice(0, 200)) {
    const match = /^\s*[-*]?\s*\**([A-Za-z][A-Za-z _-]{1,30})\**\s*:\s*(.+?)\s*$/.exec(line);
    if (match === null) continue;
    const key = keyOf(match[1] ?? "");
    const value = scalar(match[2]?.replace(/^\[\[|\]\]$/g, ""));
    if (key !== null && value !== null && map[key] === undefined) {
      map[key] = {
        key,
        value,
        source: "vault",
        detail: `${noteName}: ${(match[1] ?? "").trim()}`,
        updatedAt,
        confidence: SOURCE_CONFIDENCE.vault,
      };
    }
  }
  return map;
};

/** `defaults` preference (an object of canonical keys) and `default.<key>` entries. */
export const factsFromPrefs = (
  prefs: ReadonlyArray<{
    readonly key: string;
    readonly value: JsonValue;
    readonly updatedAt: string;
  }>,
): FactMap => {
  const map: FactMap = {};
  for (const pref of prefs) {
    if (pref.key === "defaults" && isRecord(pref.value)) {
      for (const [rawKey, value] of Object.entries(pref.value)) {
        const key = keyOf(rawKey);
        const text = scalar(value);
        if (key !== null && text !== null) {
          map[key] = {
            key,
            value: text,
            source: "prefs",
            detail: rawKey,
            updatedAt: pref.updatedAt,
            confidence: SOURCE_CONFIDENCE.prefs,
          };
        }
      }
    } else if (pref.key.startsWith("default.")) {
      const key = keyOf(pref.key.slice("default.".length));
      const text = scalar(pref.value);
      if (key !== null && text !== null) {
        map[key] = {
          key,
          value: text,
          source: "prefs",
          detail: pref.key.slice("default.".length),
          updatedAt: pref.updatedAt,
          confidence: SOURCE_CONFIDENCE.prefs,
        };
      }
    }
  }
  return map;
};

const SOURCE_PRECEDENCE: ReadonlyArray<FactSource> = [
  "human",
  "prefs",
  "keystone",
  "flow",
  "vault",
];

/** Merges maps; an earlier source in `order` wins a key. Splits a full name when only that exists. */
export const mergeFacts = (
  maps: Readonly<Partial<Record<FactSource, FactMap>>>,
  order: ReadonlyArray<FactSource> = SOURCE_PRECEDENCE,
): FactMap => {
  const out: FactMap = {};
  for (const source of order) {
    const map = maps[source];
    if (map === undefined) continue;
    for (const fact of Object.values(map)) {
      if (fact !== undefined && out[fact.key] === undefined) out[fact.key] = fact;
    }
  }
  const full = out.fullName;
  if (full !== undefined) {
    const parts = full.value.split(/\s+/);
    if (parts.length >= 2) {
      const first = parts[0] ?? "";
      const last = parts.slice(1).join(" ");
      out.firstName ??= {
        ...full,
        key: "firstName",
        value: first,
        confidence: full.confidence - 0.1,
      };
      out.lastName ??= { ...full, key: "lastName", value: last, confidence: full.confidence - 0.1 };
    }
  }
  const first = out.firstName;
  const last = out.lastName;
  if (out.fullName === undefined && first !== undefined && last !== undefined) {
    out.fullName = { ...first, key: "fullName", value: `${first.value} ${last.value}` };
  }
  return out;
};
