/**
 * Sample → endpoint inference (ARCHITECTURE-W2 2.4.2): group observed calls into endpoint rows
 * with path templates, query/body/response schemas, header sources and a risk class. Pure: the
 * service applies the rows it returns.
 */
import type { CapturedHeader, HttpMethod, RiskClass, SiteEndpoint } from "@t3tools/contracts";

import { endpointRiskFloor, riskFor } from "./riskFloor.ts";

export { riskFor };

import { mergeSchemaInto } from "./jsonSchema.ts";
import { headerStub, mergeHeaders } from "./headers.ts";
import {
  isSafePath,
  isVariableAt,
  mergeTemplates,
  pathSegments,
  sameShape,
  templateFromUrls,
} from "./pathTemplate.ts";
import type { CapturedSample } from "./samples.ts";

/** Mutable accumulation record produced while folding samples; rows store copies. */
export interface EndpointDraft {
  origin: string;
  method: HttpMethod;
  pathTemplate: string;
  name: string;
  description: string;
  querySchema: Record<string, unknown> | null;
  bodySchema: Record<string, unknown> | null;
  responseSchema: Record<string, unknown> | null;
  headers: ReadonlyArray<CapturedHeader>;
  risk: RiskClass;
}

const queryPairsOf = (url: string): Record<string, unknown>[] => {
  const parsed = new URL(url);
  const entries: Record<string, unknown> = {};
  for (const key of new Set(parsed.searchParams.keys())) {
    const values = parsed.searchParams.getAll(key);
    entries[key] = values.length === 1 ? values[0] : values;
  }
  return Object.keys(entries).length === 0 ? [] : [entries];
};

const NAMESPACE_SKIP = new Set(["app", "api", "www", "my", "go", "web", "dashboard", "portal"]);

/** `app.gohighlevel.com` → `gohighlevel`; `localhost:3173` → `localhost`. */
export const namespaceFor = (origin: string): string => {
  const host = new URL(origin).hostname.toLowerCase();
  const labels = host.split(".").filter(Boolean);
  if (labels.length === 0) return "site";
  const pick =
    labels.length === 1
      ? labels[0]!
      : NAMESPACE_SKIP.has(labels[0]!)
        ? labels[1]!
        : labels[labels.length - 2]!;
  const clean = pick.replace(/[^a-z0-9]/g, "");
  return clean.length === 0 ? "site" : clean;
};

const camel = (words: ReadonlyArray<string>): string =>
  words
    .filter(Boolean)
    .map((word, index) => {
      const lower = word.toLowerCase();
      return index === 0 ? lower : lower[0]!.toUpperCase() + lower.slice(1);
    })
    .join("");

const singularWord = (word: string): string =>
  word.endsWith("ies")
    ? `${word.slice(0, -3)}y`
    : word.endsWith("s") && !word.endsWith("ss")
      ? word.slice(0, -1)
      : word;

const RESOURCE_WORDS =
  /^(search|query|find|filter|export|import|send|post|create|new|edit|update|count|list|all|me|current|bulk)$/;

/** The last constant path words the action names itself after. */
const nameWords = (template: string): ReadonlyArray<string> => {
  const constants = pathSegments(template).filter((segment) => !segment.startsWith("{"));
  const tail = constants
    .join(" ")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((word) => !VERSION_WORD.test(word) && word.length > 0);
  if (tail.length === 0) return ["root"];
  const last = tail[tail.length - 1]!;
  return RESOURCE_WORDS.test(last.toLowerCase()) && tail.length > 1
    ? tail.slice(-2)
    : tail.slice(-1);
};

const VERSION_WORD = /^v?\d+$/;

const VERBS: Record<string, { collection: string; item: string }> = {
  GET: { collection: "list", item: "get" },
  POST: { collection: "create", item: "create" },
  PUT: { collection: "update", item: "update" },
  PATCH: { collection: "update", item: "update" },
  DELETE: { collection: "delete", item: "delete" },
};

/** `ghl.searchContacts`-style: namespace + verb + resource, item reads singularize. */
export const nameFor = (namespace: string, method: HttpMethod, template: string): string => {
  const segments = pathSegments(template);
  const endsInArg = segments[segments.length - 1]?.startsWith("{") ?? false;
  const words = nameWords(template);
  const verb = VERBS[method]?.[endsInArg ? "item" : "collection"] ?? method.toLowerCase();
  const resource =
    method === "GET" && endsInArg ? words.map(singularWord) : words.map((word) => word);
  const special =
    method === "GET" && !endsInArg && RESOURCE_WORDS.test(words[words.length - 1]!.toLowerCase());
  const verbWord = method === "GET" && special ? words[words.length - 1]!.toLowerCase() : verb;
  const rest = special ? words.slice(0, -1).concat(words.slice(-1).map(singularWord)) : resource;
  const action = camel([verbWord, ...rest.map((word) => word)]);
  return `${namespace}.${action}`;
};

const descriptionFor = (method: HttpMethod, template: string, count: number): string =>
  `${method} ${template} learned from ${count} observed call${count === 1 ? "" : "s"}.`;

const groupByShape = (samples: ReadonlyArray<CapturedSample>): Map<string, CapturedSample[]> => {
  const groups = new Map<string, CapturedSample[]>();
  for (const sample of samples) {
    const segments = pathSegments(sample.url);
    const shape = `${sample.method}:${segments
      .map((segment, index) => (isVariableAt(segments, index) ? "{}" : segment))
      .join("/")}`;
    const bucket = groups.get(shape) ?? [];
    bucket.push(sample);
    groups.set(shape, bucket);
  }
  return groups;
};

/**
 * Fold one batch of samples into draft endpoints. Returns updated drafts keyed by a stable
 * grouping (method + template shape); the store merges drafts into existing rows.
 */
export const inferEndpoints = (
  origin: string,
  existing: ReadonlyArray<SiteEndpoint>,
  samples: ReadonlyArray<CapturedSample>,
  markedRead: ReadonlySet<string> = new Set(),
): {
  readonly updated: ReadonlyArray<EndpointDraft & { matchesId: string; observed: number }>;
  readonly created: ReadonlyArray<EndpointDraft & { observed: number }>;
} => {
  const updated: (EndpointDraft & { matchesId: string; observed: number })[] = [];
  const created: (EndpointDraft & { observed: number })[] = [];
  const pending = samples.filter((sample) => isSafePath(sample.url));
  const namespace = namespaceFor(origin);

  const claim = (
    drafts: (EndpointDraft & { matchesId?: string; observed: number })[],
    sample: CapturedSample,
  ) => {
    const template = templateFromUrls([sample.url]);
    return drafts.find(
      (draft) => draft.method === sample.method && sameShape(draft.pathTemplate, template),
    );
  };

  // First try existing stored endpoints.
  const unmatched: CapturedSample[] = [];
  for (const sample of pending) {
    const template = templateFromUrls([sample.url]);
    const row = existing.find(
      (endpoint) => endpoint.method === sample.method && sameShape(endpoint.pathTemplate, template),
    );
    if (row === undefined) {
      unmatched.push(sample);
      continue;
    }
    const draft = updated.find((entry) => entry.matchesId === row.id) ?? {
      origin: row.origin,
      method: row.method,
      pathTemplate: row.pathTemplate,
      name: row.name,
      description: row.description,
      querySchema: (row.querySchema ?? null) as Record<string, unknown> | null,
      bodySchema: (row.bodySchema ?? null) as Record<string, unknown> | null,
      responseSchema: (row.responseSchema ?? null) as Record<string, unknown> | null,
      headers: row.headers,
      risk: row.risk,
      matchesId: row.id,
      observed: 0,
    };
    if (!updated.includes(draft)) updated.push(draft);
    draft.observed += 1;
    draft.pathTemplate = mergeTemplates(draft.pathTemplate, template);
    for (const query of queryPairsOf(sample.url))
      draft.querySchema = mergeSchemaInto(draft.querySchema, query) as Record<
        string,
        unknown
      > | null;
    if (sample.requestBody !== null)
      draft.bodySchema = mergeSchemaInto(draft.bodySchema, sample.requestBody) as Record<
        string,
        unknown
      > | null;
    if (sample.responseBody !== null)
      draft.responseSchema = mergeSchemaInto(draft.responseSchema, sample.responseBody) as Record<
        string,
        unknown
      > | null;
    draft.headers = mergeHeaders(
      draft.headers,
      sample.requestHeaders.map((header) => headerStub(header.name, header)),
    ) as CapturedHeader[];
    if (!row.riskOverriddenByWill)
      draft.risk = endpointRiskFloor(
        {
          method: row.method,
          pathTemplate: draft.pathTemplate,
          bodySchema: draft.bodySchema as SiteEndpoint["bodySchema"],
          responseSchema: draft.responseSchema as SiteEndpoint["responseSchema"],
        },
        markedRead.has(row.id),
      );
  }

  // Group the rest by shape, then infer each group's template from all its URLs.
  const groups = groupByShape(unmatched);
  for (const group of groups.values()) {
    const template = templateFromUrls(group.map((sample) => sample.url));
    const seen = claim(created, group[0]!);
    const draft: EndpointDraft & { observed: number } = seen ?? {
      origin,
      method: group[0]!.method,
      pathTemplate: template,
      name: "",
      description: "",
      querySchema: null,
      bodySchema: null,
      responseSchema: null,
      headers: [],
      risk: "submit",
      observed: 0,
    };
    if (seen === undefined) created.push(draft);
    draft.observed += group.length;
    for (const sample of group) {
      for (const query of queryPairsOf(sample.url))
        draft.querySchema = mergeSchemaInto(draft.querySchema, query) as Record<
          string,
          unknown
        > | null;
      if (sample.requestBody !== null)
        draft.bodySchema = mergeSchemaInto(draft.bodySchema, sample.requestBody) as Record<
          string,
          unknown
        > | null;
      if (sample.responseBody !== null)
        draft.responseSchema = mergeSchemaInto(draft.responseSchema, sample.responseBody) as Record<
          string,
          unknown
        > | null;
      draft.headers = mergeHeaders(
        draft.headers,
        sample.requestHeaders.map((header) => headerStub(header.name, header)),
      ) as CapturedHeader[];
    }
    draft.pathTemplate = template;
    draft.name = nameFor(namespace, draft.method, template);
    draft.risk = endpointRiskFloor({
      method: draft.method,
      pathTemplate: template,
      bodySchema: draft.bodySchema as SiteEndpoint["bodySchema"],
      responseSchema: draft.responseSchema as SiteEndpoint["responseSchema"],
    });
    draft.description = descriptionFor(draft.method, template, group.length);
  }

  // Dedup names inside this batch (and against existing rows) with a counter suffix.
  const used = new Set(existing.map((endpoint) => endpoint.name));
  for (const draft of created) {
    let name = draft.name;
    let suffix = 2;
    while (used.has(name)) name = `${draft.name}${suffix++}`;
    used.add(name);
    (draft as { name: string }).name = name;
  }
  return { updated, created };
};
