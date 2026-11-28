/**
 * Deterministic page-map assembly (ARCHITECTURE-W2 2.3): AX tree lines + the extractor's DOM
 * facts + learned site tools + a manual excerpt → one `PageMap` under `PAGE_MAP_MAX_TOKENS`.
 * Nothing in here is model output; the model only ever sees a map after it's built.
 */
import {
  PAGE_KINDS,
  PAGE_MAP_MAX_TOKENS,
  type PreviewTabId,
  type SpaceReadResult,
  type PageAction,
  type PageEntity,
  type PageForm,
  type PageKind,
  type PageMap,
  type PageTable,
  type RiskClass,
} from "@t3tools/contracts";

import { templateOf } from "../siteTools/pathTemplate.ts";
import { reclip, untrusted } from "./untrusted.ts";

export interface PageExtract {
  readonly kind: Record<string, number>;
  readonly entities: ReadonlyArray<{
    type: string;
    name: string;
    source: string;
    fields: Record<string, string>;
  }>;
  readonly tables: ReadonlyArray<{ ref: string; headers: string[]; rowCount: number }>;
  readonly forms: ReadonlyArray<{
    ref: string;
    name: string;
    fields: ReadonlyArray<{
      ref: string;
      label: string;
      type: string;
      required: boolean;
      autocomplete: string | null;
      secret: boolean;
    }>;
  }>;
  readonly pagination: { current: number; total: number | null } | null;
  readonly signedIn: boolean | null;
  readonly meta: { description: string | null; ogType: string | null; siteName: string | null };
  readonly signature: string;
  readonly navLinks: number;
  readonly searchBoxes: number;
  readonly headingText: string;
  readonly listItems: number;
}

const ACTION_ROLES = new Set([
  "button",
  "link",
  "checkbox",
  "combobox",
  "listbox",
  "menuitem",
  "option",
  "radio",
  "searchbox",
  "spinbutton",
  "switch",
  "tab",
  "textbox",
]);

const REF_PATTERN = /\[ref=([^\]\s]+)\]/;
const AX_LINE = /^\s*-?\s*([a-zA-Z]+)\s+(?:"([^"]*)")?/;
const QUOTED_NAME = /"(?:[^"\\]|\\.)*"/g;
const REF_SHAPE = /^[A-Za-z0-9._-]{1,32}$/;

const INPUT_TYPES = new Set([
  "text",
  "email",
  "password",
  "tel",
  "url",
  "number",
  "search",
  "date",
  "datetime-local",
  "month",
  "week",
  "time",
  "color",
  "range",
  "checkbox",
  "radio",
  "select",
  "select-one",
  "select-multiple",
  "textarea",
]);

const AUTOFILL_FIELDS = new Set([
  "name",
  "honorific-prefix",
  "given-name",
  "additional-name",
  "family-name",
  "honorific-suffix",
  "nickname",
  "username",
  "new-password",
  "current-password",
  "one-time-code",
  "organization-title",
  "organization",
  "street-address",
  "address-line1",
  "address-line2",
  "address-line3",
  "address-level4",
  "address-level3",
  "address-level2",
  "address-level1",
  "country",
  "country-name",
  "postal-code",
  "cc-name",
  "cc-given-name",
  "cc-additional-name",
  "cc-family-name",
  "cc-number",
  "cc-exp",
  "cc-exp-month",
  "cc-exp-year",
  "cc-csc",
  "cc-type",
  "transaction-currency",
  "transaction-amount",
  "language",
  "bday",
  "bday-day",
  "bday-month",
  "bday-year",
  "sex",
  "url",
  "photo",
  "tel",
  "tel-country-code",
  "tel-national",
  "tel-area-code",
  "tel-local",
  "tel-local-prefix",
  "tel-local-suffix",
  "tel-extension",
  "email",
  "impp",
]);
const CONTACT_FIELDS = new Set([
  "tel",
  "tel-country-code",
  "tel-national",
  "tel-area-code",
  "tel-local",
  "tel-local-prefix",
  "tel-local-suffix",
  "tel-extension",
  "email",
  "impp",
]);

/** The page's autocomplete attribute only when it is a valid WHATWG autofill token list. */
const autofillTokens = (raw: unknown): string | null => {
  if (typeof raw !== "string") return null;
  const tokens = raw.normalize("NFKC").trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 1 && (tokens[0] === "on" || tokens[0] === "off")) return tokens[0]!;
  const out: string[] = [];
  let index = 0;
  if (/^section-[a-z0-9-]{1,32}$/.test(tokens[index] ?? "")) out.push(tokens[index++]!);
  if (tokens[index] === "shipping" || tokens[index] === "billing") out.push(tokens[index++]!);
  const contact = ["home", "work", "mobile", "fax", "pager"].includes(tokens[index] ?? "")
    ? tokens[index++]!
    : null;
  const field = tokens[index++];
  if (field === undefined || !AUTOFILL_FIELDS.has(field)) return null;
  if (contact !== null && !CONTACT_FIELDS.has(field)) return null;
  if (contact !== null) out.push(contact);
  out.push(field);
  if (tokens[index] === "webauthn") out.push(tokens[index++]!);
  return index === tokens.length ? out.join(" ") : null;
};

const refOr = (raw: unknown, fallback: string): string =>
  typeof raw === "string" && REF_SHAPE.test(raw) ? raw : fallback;

const countOf = (raw: unknown): number => {
  const value = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.min(Math.floor(value), 1_000_000) : 0;
};

const textOf = (raw: unknown): string => (typeof raw === "string" ? raw : String(raw ?? ""));

const MONEY_WORD = /pay|checkout|invoice|buy|purchase|order|subscribe|billing|charge|tip|donate/i;
const PEOPLE_WORD = /send|message|email|reply|comment|post|share|invite|dm|tweet|publish|review/i;
const DESTRUCTIVE_WORD =
  /delete|remove|cancel|close account|deactivate|archive|revoke|sign out|log out|reset/i;
const ACCOUNT_WORD = /sign in|log in|sign up|register|password|account|profile|settings/i;
const SUBMIT_WORD =
  /save|submit|apply|confirm|update|create|add|upload|import|continue|next|search|filter/i;

const actionRisk = (role: string, name: string): RiskClass => {
  const text = `${role} ${name}`;
  if (MONEY_WORD.test(text)) return "money";
  if (DESTRUCTIVE_WORD.test(text)) return "destructive";
  if (PEOPLE_WORD.test(text)) return "people";
  if (ACCOUNT_WORD.test(text)) return "account";
  if (role === "link") return "navigate";
  if (SUBMIT_WORD.test(text)) return "submit";
  return "input";
};

/** Interactive lines of an `ariaSnapshot({mode:"ai"})` tree with their generated refs. */
export const actionsFromAxTree = (tree: string): ReadonlyArray<PageAction> => {
  const actions: PageAction[] = [];
  const seen = new Set<string>();
  for (const line of tree.split("\n")) {
    if (actions.length >= 24) break;
    const ref = REF_PATTERN.exec(line.replace(QUOTED_NAME, '""'))?.[1];
    const match = AX_LINE.exec(line);
    if (ref === undefined || match === null) continue;
    const role = match[1]!.toLowerCase();
    if (!ACTION_ROLES.has(role)) continue;
    const rawName = match[2] ?? "";
    const label = `${role}${rawName === "" ? "" : ` ${untrusted(rawName, 80)}`}`;
    if (seen.has(label)) continue;
    seen.add(label);
    actions.push({
      ref: ref as PageAction["ref"],
      label: label as PageAction["label"],
      risk: actionRisk(role, rawName),
    });
  }
  return actions;
};

const kindFor = (extract: PageExtract, actionsCount: number): PageKind => {
  const votes = { ...extract.kind };
  if (extract.signedIn === false && (votes["login"] ?? 0) > 0)
    votes["login"] = (votes["login"] ?? 0) + 2;
  if (actionsCount > 20) votes["app"] = (votes["app"] ?? 0) + 1;
  const entries = Object.entries(votes)
    .filter(([kind]) => (PAGE_KINDS as ReadonlyArray<string>).includes(kind))
    .sort((a, b) => b[1]! - a[1]!);
  return entries.length > 0 && entries[0]![1]! > 0
    ? (entries[0]![0] as PageKind)
    : extract.navLinks > 8
      ? "app"
      : "unknown";
};

/** Cache keys need determinism, not cryptographic strength — 64-bit FNV-1a over the shape. */
const fnv1a = (text: string): string => {
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < text.length; index++) {
    hash ^= BigInt(text.charCodeAt(index));
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, "0");
};

/**
 * The cache key a page map lives under: the URL path template plus the DOM structure the
 * pre-snapshot extract already knows (signature, table headers, form labels). The same inputs
 * drive the pre-snapshot lookup in `Perception.mapForTab`, so this must stay extract-derived.
 */
export const structureHashOf = (input: {
  readonly template: string;
  readonly signature: string;
  readonly tables: ReadonlyArray<{ readonly headers: ReadonlyArray<string> }>;
  readonly forms: ReadonlyArray<{
    readonly fields: ReadonlyArray<{ readonly label: string }>;
  }>;
}): string =>
  fnv1a(
    JSON.stringify([
      input.template,
      input.signature,
      input.tables.map((table) => table.headers),
      input.forms.map((form) => form.fields.map((field) => field.label)),
    ]),
  );

/** ~4 characters per token, rounded up — a stable bound the cache can compare. */
export const estimateTokens = (map: PageMap): number => Math.ceil(JSON.stringify(map).length / 4);

/** The estimate counts `tokenEstimate` itself — converge so the stored number is true. */
const withEstimate = (map: PageMap): PageMap => {
  let estimate = estimateTokens(map);
  let next = estimateTokens({ ...map, tokenEstimate: estimate });
  while (next !== estimate) {
    estimate = next;
    next = estimateTokens({ ...map, tokenEstimate: estimate });
  }
  return { ...map, tokenEstimate: next };
};

const clip = (map: PageMap): PageMap => {
  // Cumulative degrade order: excerpt → action count → entity/table count → field sizes →
  // forms → a hard minimal map the budget cannot exceed.
  const stages: ReadonlyArray<(m: PageMap) => PageMap> = [
    (m) => ({ ...m, manualExcerpt: null }),
    (m) => ({ ...m, actions: m.actions.slice(0, 12) }),
    (m) => ({ ...m, entities: m.entities.slice(0, 3), tables: m.tables.slice(0, 4) }),
    (m) => ({
      ...m,
      title: reclip(m.title, 120) as PageMap["title"],
      entities: m.entities.map((entity) => ({
        ...entity,
        name: reclip(entity.name, 128) as PageEntity["name"],
        fields: Object.fromEntries(
          Object.entries(entity.fields)
            .slice(0, 6)
            .map(([key, value]) => [reclip(key, 40), reclip(value, 160)]),
        ) as PageEntity["fields"],
      })),
      forms: m.forms.map((form) => ({
        ...form,
        fields: form.fields
          .slice(0, 8)
          .map((field) => ({ ...field, label: reclip(field.label, 96) as never })),
      })),
      actions: m.actions.slice(0, 8),
    }),
    (m) => ({ ...m, entities: m.entities.slice(0, 1), tables: m.tables.slice(0, 2) }),
    (m) => ({
      ...m,
      entities: [],
      tables: [],
      forms: m.forms.slice(0, 2),
      actions: m.actions.slice(0, 6),
    }),
    (m) => ({ ...m, forms: [], actions: m.actions.slice(0, 4) }),
  ];
  let next = withEstimate(map);
  if (next.tokenEstimate <= PAGE_MAP_MAX_TOKENS) return next;
  for (const stage of stages) {
    next = withEstimate(stage(next));
    if (next.tokenEstimate <= PAGE_MAP_MAX_TOKENS) return next;
  }
  return next;
};

/** The URL's path template, or `/` when its path is unsafe to template. */
export const safeTemplateOf = (url: string): string => {
  try {
    return templateOf(url);
  } catch {
    return "/";
  }
};

export interface BuildMapInput {
  readonly url: string;
  readonly title: string;
  readonly accessibilityTree: string;
  readonly extract: PageExtract;
  readonly siteToolIds: ReadonlyArray<string>;
  readonly manualExcerpt: string | null;
  readonly builtAt: string;
  /** A cache hit reuses the structure's actions; entities and title always come from this page. */
  readonly cachedActions?: ReadonlyArray<PageAction> | undefined;
}

/** The page-map cache key: the URL's template, wrapped like every other page string. */
export const wrappedTemplateOf = (url: string): string => untrusted(safeTemplateOf(url), 2_000);

export const buildPageMap = (input: BuildMapInput): PageMap => {
  const actions = input.cachedActions ?? actionsFromAxTree(input.accessibilityTree);
  const entities: PageEntity[] = input.extract.entities.slice(0, 8).map((entity) => ({
    type: untrusted(textOf(entity.type), 120) as PageEntity["type"],
    name: untrusted(textOf(entity.name), 500) as PageEntity["name"],
    source: (["schema.org", "opengraph", "nap", "dom"].includes(entity.source)
      ? entity.source
      : "dom") as PageEntity["source"],
    fields: Object.fromEntries(
      Object.entries(entity.fields ?? {})
        .slice(0, 24)
        .map(([key, value]) => [untrusted(key, 64), untrusted(textOf(value), 1_000)]),
    ) as PageEntity["fields"],
  }));
  const tables: PageTable[] = input.extract.tables.slice(0, 8).map((table, index) => ({
    ref: refOr(table.ref, `tbl${index}`) as PageTable["ref"],
    headers: table.headers.slice(0, 10).map((header) => untrusted(textOf(header), 112) as never),
    rowCount: countOf(table.rowCount) as PageTable["rowCount"],
  }));
  const forms: PageForm[] = input.extract.forms.slice(0, 8).map((form, formIndex) => ({
    ref: refOr(form.ref, `form${formIndex}`) as PageForm["ref"],
    name: untrusted(textOf(form.name), 500) as PageForm["name"],
    fields: form.fields.slice(0, 16).map((field, fieldIndex) => {
      const type = textOf(field.type).toLowerCase();
      const autocomplete = autofillTokens(field.autocomplete);
      return {
        ref: refOr(field.ref, `f${formIndex}e${fieldIndex}`) as PageForm["fields"][number]["ref"],
        label: untrusted(textOf(field.label), 500) as PageForm["fields"][number]["label"],
        type: (INPUT_TYPES.has(type) ? type : "text") as PageForm["fields"][number]["type"],
        required: field.required === true,
        autocomplete: (autocomplete === null
          ? null
          : untrusted(autocomplete, 62)) as PageForm["fields"][number]["autocomplete"],
        secret: field.secret === true || type === "password",
      };
    }),
  }));
  const template = safeTemplateOf(input.url);
  const pagination = input.extract.pagination;
  const map: PageMap = {
    url: input.url as PageMap["url"],
    pathTemplate: wrappedTemplateOf(input.url),
    structureHash: structureHashOf({
      template,
      signature: input.extract.signature,
      tables: input.extract.tables,
      forms: input.extract.forms,
    }) as PageMap["structureHash"],
    kind: kindFor(input.extract, actions.length),
    title: untrusted(input.title, 240) as PageMap["title"],
    entities,
    tables,
    forms,
    actions,
    pagination:
      pagination === null || typeof pagination !== "object"
        ? null
        : {
            current: countOf(pagination.current) as never,
            total: (pagination.total === null ? null : countOf(pagination.total)) as never,
          },
    signedIn: typeof input.extract.signedIn === "boolean" ? input.extract.signedIn : null,
    siteTools: input.siteToolIds.slice(0, 24) as never,
    manualExcerpt: input.manualExcerpt === null ? null : input.manualExcerpt.slice(0, 8_000),
    tokenEstimate: 0 as PageMap["tokenEstimate"],
    builtAt: input.builtAt as PageMap["builtAt"],
  };
  return clip(map);
};

const QUESTION_FIELDS: Record<string, ReadonlyArray<string>> = {
  price: ["price", "priceCurrency", "cost", "amount", "total", "subtotal"],
  rating: ["rating", "ratingValue", "stars", "score", "reviewCount"],
  name: ["name", "title", "headline"],
  author: ["author", "by", "creator"],
  date: ["datePublished", "date", "created", "updated"],
  status: ["status", "state"],
  email: ["email"],
  phone: ["telephone", "phone"],
  address: ["address"],
};

/** `space_read`'s merged rows: every key and value is page text, already wrapped. */
export const mergedRows = (
  maps: ReadonlyArray<{ readonly tabId: PreviewTabId; readonly map: PageMap }>,
  question: string | null,
): SpaceReadResult["merged"] => {
  if (question === null) return [];
  const tokens = question
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((word) => word.length >= 3);
  const wanted = new Set<string>();
  for (const token of tokens) {
    for (const [key, aliases] of Object.entries(QUESTION_FIELDS)) {
      if (key.startsWith(token) || aliases.some((alias) => alias.toLowerCase() === token)) {
        wanted.add(key);
        for (const alias of aliases) wanted.add(alias.toLowerCase());
      }
    }
    wanted.add(token);
  }
  const rows: Array<Record<string, string>> = [];
  for (const { map } of maps) {
    const row: Record<string, string> = {
      tab: reclip(map.title, 120),
      page: reclip(map.pathTemplate, 120),
    };
    for (const entity of map.entities) {
      for (const [key, value] of Object.entries(entity.fields)) {
        if ([...wanted].some((token) => key.toLowerCase().includes(token)))
          row[reclip(key, 64)] = reclip(value, 256);
      }
      if ([...wanted].some((token) => entity.name.toLowerCase().includes(token)))
        row["entity"] = reclip(entity.name, 200);
    }
    rows.push(row);
  }
  return rows as SpaceReadResult["merged"];
};
