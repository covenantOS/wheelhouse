/**
 * Maps a scanned form field to what it asks for: autocomplete
 * tokens first, then input type, then name, id, label and placeholder. Credentials, one-time
 * codes, card details, SSNs and birth dates are classified so the autopilot can refuse them; they
 * never receive a profile value.
 */

export const CANONICAL_KEYS = [
  "firstName",
  "lastName",
  "fullName",
  "email",
  "phone",
  "company",
  "jobTitle",
  "website",
  "address1",
  "address2",
  "city",
  "state",
  "zip",
  "country",
  "username",
  "message",
] as const;
export type CanonicalKey = (typeof CANONICAL_KEYS)[number];

export type RefusedKind = "password" | "otp" | "payment" | "ssn" | "birthdate";
export type FieldClass =
  | { readonly kind: "profile"; readonly key: CanonicalKey; readonly confidence: number }
  | { readonly kind: "refused"; readonly why: RefusedKind }
  | { readonly kind: "unknown" };

export interface ScannedField {
  readonly marker: string;
  readonly tag: string;
  readonly type: string;
  readonly name: string;
  readonly id: string;
  readonly label: string;
  readonly placeholder: string;
  readonly autocomplete: string;
  readonly required: boolean;
  readonly filled: boolean;
  readonly maxLength: number | null;
  readonly options: ReadonlyArray<string>;
}

const AUTOCOMPLETE: Readonly<Record<string, CanonicalKey>> = {
  "given-name": "firstName",
  "additional-name": "firstName",
  "family-name": "lastName",
  name: "fullName",
  email: "email",
  tel: "phone",
  "tel-national": "phone",
  organization: "company",
  "organization-title": "jobTitle",
  url: "website",
  "street-address": "address1",
  "address-line1": "address1",
  "address-line2": "address2",
  "address-level2": "city",
  "address-level1": "state",
  "postal-code": "zip",
  country: "country",
  "country-name": "country",
  username: "username",
};

const hay = (field: ScannedField) =>
  `${field.name} ${field.id} ${field.label} ${field.placeholder}`
    .toLowerCase()
    .replace(/[_\-.[\]]+/g, " ");

const REFUSED: ReadonlyArray<{ readonly why: RefusedKind; readonly test: RegExp }> = [
  { why: "ssn", test: /\b(ssn|social security|tax id|itin|ein\b)/ },
  {
    why: "payment",
    test: /(card number|credit card|debit card|cc num|cvv|cvc|security code|card exp|expiry|expiration|routing number|bank account|account number|iban)/,
  },
  { why: "birthdate", test: /(birth ?date|date of birth|\bdob\b|birthday)/ },
  {
    why: "otp",
    test: /(one time|verification code|security code|2fa|two factor|authenticator|\botp\b|sms code|login code)/,
  },
  { why: "password", test: /(password|passcode|\bpin\b)/ },
];

const NAME_RULES: ReadonlyArray<{
  readonly key: CanonicalKey;
  readonly test: RegExp;
  readonly confidence: number;
}> = [
  {
    key: "firstName",
    test: /(first name|given name|\bfname\b|first nm|forename)/,
    confidence: 0.9,
  },
  { key: "lastName", test: /(last name|family name|surname|\blname\b|last nm)/, confidence: 0.9 },
  { key: "fullName", test: /(full name|your name|contact name|\bname\b)/, confidence: 0.75 },
  { key: "email", test: /(e ?mail)/, confidence: 0.9 },
  { key: "phone", test: /(phone|mobile|cell|telephone|\btel\b)/, confidence: 0.9 },
  {
    key: "company",
    test: /(company|business name|organization|organisation|employer)/,
    confidence: 0.85,
  },
  { key: "jobTitle", test: /(job title|position|\btitle\b|role)/, confidence: 0.6 },
  { key: "website", test: /(website|web site|\burl\b|domain|site address)/, confidence: 0.8 },
  { key: "address2", test: /(address (line )?2|apt|suite|unit|\bapartment\b)/, confidence: 0.8 },
  { key: "address1", test: /(address (line )?1|street|address)/, confidence: 0.8 },
  { key: "city", test: /(\bcity\b|town)/, confidence: 0.9 },
  { key: "state", test: /(\bstate\b|province|region)/, confidence: 0.8 },
  { key: "zip", test: /(zip|postal|postcode)/, confidence: 0.9 },
  { key: "country", test: /(country)/, confidence: 0.85 },
  { key: "username", test: /(user ?name|login|user id)/, confidence: 0.7 },
  {
    key: "message",
    test: /(message|comments?|how can we help|tell us|notes?|details|description)/,
    confidence: 0.6,
  },
];

export const classifyField = (field: ScannedField): FieldClass => {
  const type = field.type.toLowerCase();
  const tokens = field.autocomplete.toLowerCase().split(/\s+/).filter(Boolean);
  if (
    type === "password" ||
    tokens.includes("current-password") ||
    tokens.includes("new-password")
  ) {
    return { kind: "refused", why: "password" };
  }
  if (tokens.includes("one-time-code")) return { kind: "refused", why: "otp" };
  if (tokens.some((token) => token.startsWith("cc-"))) return { kind: "refused", why: "payment" };
  if (tokens.includes("bday") || tokens.some((token) => token.startsWith("bday-"))) {
    return { kind: "refused", why: "birthdate" };
  }
  const text = hay(field);
  for (const rule of REFUSED) if (rule.test.test(text)) return { kind: "refused", why: rule.why };
  for (const token of tokens) {
    const key = AUTOCOMPLETE[token];
    if (key !== undefined) return { kind: "profile", key, confidence: 0.97 };
  }
  if (type === "email") return { kind: "profile", key: "email", confidence: 0.95 };
  if (type === "tel") return { kind: "profile", key: "phone", confidence: 0.95 };
  if (type === "url") return { kind: "profile", key: "website", confidence: 0.85 };
  for (const rule of NAME_RULES) {
    if (rule.test.test(text)) {
      const textarea = field.tag === "textarea" && rule.key !== "message" ? 0.2 : 0;
      return { kind: "profile", key: rule.key, confidence: rule.confidence - textarea };
    }
  }
  if (field.tag === "textarea") return { kind: "profile", key: "message", confidence: 0.4 };
  return { kind: "unknown" };
};

export const fieldLabel = (field: ScannedField): string =>
  (field.label || field.placeholder || field.name || field.id || field.type || field.tag)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
