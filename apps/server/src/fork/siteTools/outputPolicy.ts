/**
 * Site-call output discloses nothing by default: only the HTTP status class and whether the call
 * succeeded, never the live response's fields, types, counts or size. Only fields Will approved for
 * the endpoint, at their approved types, come back, and approved strings are still scrubbed for
 * tokens and secrets and length-capped.
 */
import type { JsonSchemaObject, JsonValue } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { SECRET_KEY } from "./redact.ts";

const SECRET = "[secret]";
const MAX_DEPTH = 16;
const MAX_ITEMS = 64;
export const OUTPUT_STRING_MAX = 512;

const SECRET_WORD =
  "[A-Za-z0-9_.-]*(?:passw|secret|token|api[-_]?key|apikey|authoriz|credential|private[-_]?key|session|cookie|csrf|xsrf|cvv|cvc|ssn|otp|bearer|jwt|signat|access[-_]?key|refresh|client[-_]?secret|pin)[A-Za-z0-9_.-]*";
const PAIR = new RegExp(`(["']?)(${SECRET_WORD})\\1(\\s*[:=]\\s*)(["']?)([^\\s"'&,;<>]+)\\4`, "gi");
const AUTH_SCHEME = /\b(Bearer|Basic|Token|Digest)\s+[A-Za-z0-9._~+/=-]+/g;
const USERINFO = /([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/g;
const INPUT_TAG = /<input\b[^>]*>/gi;
const VALUE_ATTRIBUTE = /(\bvalue\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)/i;
const KNOWN_TOKENS: ReadonlyArray<RegExp> = [
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{6,}/g,
  /\bwhsec_[A-Za-z0-9]{6,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bglpat-[A-Za-z0-9_-]{16,}/g,
  /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g,
];
const OPAQUE = /(?<![A-Za-z0-9_+/=-])[A-Za-z0-9_+/=-]{32,}(?![A-Za-z0-9_+/=-])/g;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CARD = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g;
const FORM_NAME_KEYS = ["name", "key", "field", "label", "id", "param", "type"];
const FORM_VALUE_KEYS = new Set(["value", "val", "content", "data", "default", "defaultValue"]);

const looksOpaque = (candidate: string): boolean => {
  if (UUID.test(candidate)) return false;
  const hasDigit = /\d/.test(candidate);
  if (/^[0-9a-f]+$/i.test(candidate)) return hasDigit && /[a-f]/i.test(candidate);
  return hasDigit && /[a-z]/.test(candidate) && /[A-Z]/.test(candidate);
};

const passesLuhn = (digits: string): boolean => {
  let sum = 0;
  for (let index = 0; index < digits.length; index++) {
    let digit = Number(digits[digits.length - 1 - index]);
    if (index % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return sum % 10 === 0;
};

const scrubInputTag = (tag: string): string => {
  const type = /\btype\s*=\s*["']?([A-Za-z]+)/i.exec(tag)?.[1]?.toLowerCase();
  const name = /\b(?:name|id)\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1] ?? "";
  if (type !== "password" && type !== "hidden" && !SECRET_KEY.test(name)) return tag;
  return tag.replace(VALUE_ATTRIBUTE, `$1"${SECRET}"`);
};

/** Scrubs secrets out of free text: auth schemes, userinfo, key=value pairs, tokens, cards. */
const scrubText = (text: string): string => {
  let out = text.replace(INPUT_TAG, scrubInputTag);
  out = out.replace(AUTH_SCHEME, (_match, scheme: string) => `${scheme} ${SECRET}`);
  out = out.replace(USERINFO, `$1${SECRET}@`);
  out = out.replace(
    PAIR,
    (_match, quote: string, key: string, separator: string, valueQuote: string) =>
      `${quote}${key}${quote}${separator}${valueQuote}${SECRET}${valueQuote}`,
  );
  for (const pattern of KNOWN_TOKENS) out = out.replace(pattern, SECRET);
  out = out.replace(OPAQUE, (candidate) => (looksOpaque(candidate) ? SECRET : candidate));
  out = out.replace(CARD, (candidate) => {
    const digits = candidate.replace(/[ -]/g, "");
    return digits.length >= 13 && digits.length <= 19 && passesLuhn(digits) ? "[card]" : candidate;
  });
  return out;
};

const namesASecret = (record: Record<string, unknown>): boolean =>
  FORM_NAME_KEYS.some((key) => {
    const value = record[key];
    if (typeof value !== "string") return false;
    return key === "type" ? value.toLowerCase() === "password" : SECRET_KEY.test(value);
  });

const PLACEHOLDER_KEY = /^\{[^}]*\}$/;
const ID_KEY = /^(id|uuid|guid)$|(Id|_id|Uuid|_uuid)$/;
const ID_VALUE = /^[A-Za-z0-9_:.-]{1,64}$/;
const TOKEN_PIECE = /[A-Za-z0-9_+=.~-]+/g;
const WHOLE_TOKEN = /^[A-Za-z0-9_+/=.~-]+$/;

const entropyOf = (text: string): number => {
  const counts = new Map<string, number>();
  for (const char of text) counts.set(char, (counts.get(char) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) {
    const share = count / text.length;
    bits -= share * Math.log2(share);
  }
  return bits;
};

/** A run of token characters that reads as a credential rather than a word, number or id. */
const isTokenShaped = (piece: string): boolean => {
  if (piece.length < 10) return false;
  const hasDigit = /\d/.test(piece);
  const hasLetter = /[A-Za-z]/.test(piece);
  if (piece.length >= 20) return (hasDigit && hasLetter) || entropyOf(piece) >= 3.9;
  if (!hasDigit || !hasLetter) return false;
  return entropyOf(piece) / Math.log2(piece.length) >= 0.85;
};

const knownToken = (text: string): boolean =>
  KNOWN_TOKENS.some((pattern) => {
    pattern.lastIndex = 0;
    const hit = pattern.test(text);
    pattern.lastIndex = 0;
    return hit;
  });

const cap = (text: string): string =>
  text.length > OUTPUT_STRING_MAX ? `${text.slice(0, OUTPUT_STRING_MAX)}…` : text;

const DROP = Symbol("drop");

const discloseString = (value: string, key: string | null): string | typeof DROP => {
  if (UUID.test(value)) return value;
  if (WHOLE_TOKEN.test(value) && !value.includes("/")) {
    if (knownToken(value) || scrubText(value) !== value) return DROP;
    if (key !== null && ID_KEY.test(key) && ID_VALUE.test(value)) return value;
    if (isTokenShaped(value)) return DROP;
    return cap(value);
  }
  const scrubbed = scrubText(value).replace(TOKEN_PIECE, (piece) =>
    UUID.test(piece) || !isTokenShaped(piece) ? piece : SECRET,
  );
  return cap(scrubbed);
};

type SchemaNode = Record<string, unknown>;

export const DisclosedType = Schema.Literals(["string", "number", "integer", "boolean"]);
export type DisclosedType = typeof DisclosedType.Type;

export const DisclosureField = Schema.Struct({
  path: Schema.String.check(Schema.isMaxLength(512)),
  type: DisclosedType,
});
export type DisclosureField = typeof DisclosureField.Type;

const MAX_FIELDS = 256;
const DISCLOSABLE: ReadonlyArray<DisclosedType> = ["string", "integer", "number", "boolean"];

const typesOf = (node: SchemaNode): ReadonlyArray<string> => {
  const declared = node["type"];
  return (Array.isArray(declared) ? declared : [declared]).filter(
    (entry): entry is string => typeof entry === "string",
  );
};

const isNode = (value: unknown): value is SchemaNode =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const hiddenKey = (key: string) => PLACEHOLDER_KEY.test(key) || SECRET_KEY.test(key);

/** The named leaf fields of a response schema Will can approve, with their types. */
export const disclosableFields = (
  schema: JsonSchemaObject | null,
): ReadonlyArray<DisclosureField> => {
  const out: DisclosureField[] = [];
  const walk = (node: unknown, path: string, depth: number) => {
    if (!isNode(node) || depth > MAX_DEPTH || out.length >= MAX_FIELDS) return;
    const types = typesOf(node);
    const leaf = DISCLOSABLE.find((type) => types.includes(type));
    if (leaf !== undefined && path !== "") out.push({ path, type: leaf });
    if (types.includes("array")) walk(node["items"], `${path}[]`, depth + 1);
    const properties = node["properties"];
    if (types.includes("object") && isNode(properties))
      for (const [key, child] of Object.entries(properties)) {
        if (hiddenKey(key) || key.includes(".") || key.includes("[")) continue;
        walk(child, path === "" ? key : `${path}.${key}`, depth + 1);
      }
  };
  walk(schema, "", 0);
  return out;
};

interface PolicyNode {
  readonly children: Map<string, PolicyNode>;
  leaf: DisclosedType | null;
}

const ARRAY_STEP = "[]";

const stepsOf = (path: string): ReadonlyArray<string> =>
  path.split(".").flatMap((part) => {
    const steps: string[] = [];
    let rest = part;
    const name = rest.replace(/(\[\])+$/, "");
    if (name !== "") steps.push(name);
    rest = rest.slice(name.length);
    while (rest.startsWith(ARRAY_STEP)) {
      steps.push(ARRAY_STEP);
      rest = rest.slice(ARRAY_STEP.length);
    }
    return steps;
  });

const policyTree = (fields: ReadonlyArray<DisclosureField>): PolicyNode => {
  const root: PolicyNode = { children: new Map(), leaf: null };
  for (const field of fields.slice(0, MAX_FIELDS)) {
    let node = root;
    for (const step of stepsOf(field.path)) {
      let next = node.children.get(step);
      if (next === undefined) {
        next = { children: new Map(), leaf: null };
        node.children.set(step, next);
      }
      node = next;
    }
    if (node !== root) node.leaf = field.type;
  }
  return root;
};

const leafValue = (type: DisclosedType, value: unknown, key: string | null) => {
  if (type === "string") return typeof value === "string" ? discloseString(value, key) : DROP;
  if (type === "boolean") return typeof value === "boolean" ? value : DROP;
  if (typeof value !== "number" || !Number.isFinite(value)) return DROP;
  return type === "integer" && !Number.isInteger(value) ? DROP : value;
};

const projectNode = (
  node: PolicyNode,
  value: unknown,
  key: string | null,
  depth: number,
): JsonValue | typeof DROP => {
  if (depth > MAX_DEPTH || value === null || value === undefined) return DROP;
  if (node.leaf !== null && (typeof value !== "object" || value === null))
    return leafValue(node.leaf, value, key);
  if (Array.isArray(value)) {
    const items = node.children.get(ARRAY_STEP);
    if (items === undefined) return DROP;
    const out: JsonValue[] = [];
    for (const item of value.slice(0, MAX_ITEMS)) {
      const projected = projectNode(items, item, key, depth + 1);
      if (projected !== DROP) out.push(projected);
    }
    return out;
  }
  if (typeof value !== "object") return DROP;
  const record = value as Record<string, unknown>;
  const formSecret = namesASecret(record);
  const out: Record<string, JsonValue> = {};
  for (const [name, child] of node.children) {
    if (name === ARRAY_STEP || hiddenKey(name) || !Object.hasOwn(record, name)) continue;
    if (formSecret && FORM_VALUE_KEYS.has(name)) continue;
    const projected = projectNode(child, record[name], name, depth + 1);
    if (projected !== DROP) out[name] = projected;
  }
  return out;
};

/** The approved fields of a site-call body, at their approved types, scrubbed and capped. */
export const projectDisclosed = (
  fields: ReadonlyArray<DisclosureField>,
  value: unknown,
): JsonValue => {
  const projected = projectNode(policyTree(fields), value, null, 0);
  if (projected !== DROP) return projected;
  return Array.isArray(value) ? [] : {};
};

const STATUS_CLASSES: Readonly<Record<number, string>> = { 2: "2xx", 4: "4xx", 5: "5xx" };

/**
 * What an undisclosed site call hands back: the HTTP status class and whether the call succeeded,
 * the same for every body, so the live response's structure, counts and size never reach the model.
 */
export const undisclosedResult = (status: number) => {
  const family = Math.floor(status / 100);
  const statusClass = STATUS_CLASSES[family] ?? "other";
  return {
    status: STATUS_CLASSES[family] === undefined ? 0 : family * 100,
    outcome: family === 2 ? ("succeeded" as const) : ("failed" as const),
    statusClass,
  };
};

const schemaOf = (node: PolicyNode): SchemaNode => {
  const items = node.children.get(ARRAY_STEP);
  if (items !== undefined) return { type: "array", items: schemaOf(items) };
  if (node.leaf !== null) return { type: node.leaf };
  const properties: Record<string, SchemaNode> = {};
  for (const [name, child] of node.children) properties[name] = schemaOf(child);
  return { type: "object", properties };
};

/** The schema of exactly the approved fields, from the store; null while nothing is approved. */
export const approvedSchema = (fields: ReadonlyArray<DisclosureField>): JsonSchemaObject | null => {
  const root = policyTree(fields);
  return root.children.size === 0 ? null : (schemaOf(root) as JsonSchemaObject);
};

const covers = (steps: ReadonlyArray<string>, value: unknown): boolean => {
  const [step, ...rest] = steps;
  if (step === undefined) return value !== undefined && value !== null;
  if (step === ARRAY_STEP) return Array.isArray(value) && value.some((item) => covers(rest, item));
  return isNode(value) && Object.hasOwn(value, step) && covers(rest, value[step]);
};

/** True when every approved field is present in a projected body (arrays need one item with it). */
export const projectionCovers = (
  fields: ReadonlyArray<DisclosureField>,
  projected: unknown,
): boolean => fields.length > 0 && fields.every((field) => covers(stepsOf(field.path), projected));
