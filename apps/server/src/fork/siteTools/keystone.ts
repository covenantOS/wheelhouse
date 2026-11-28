/**
 * Export shape for Keystone site-tools (`src/site-tools/model.ts`, read-only contract): `{arg}` path placeholders in an absolute https URL, flat args,
 * query args for GET/DELETE, body args otherwise, header *names* only, dotted response fields.
 */
import {
  SITE_ENDPOINT_VERIFIED_TTL_MS,
  type JsonSchemaObject,
  type RiskClass,
  type SiteEndpoint,
} from "@t3tools/contracts";

import { responseFields } from "./jsonSchema.ts";
import { templateArgs } from "./pathTemplate.ts";

const KEYSTONE_RISK: Record<RiskClass, "read" | "write" | "people" | "money"> = {
  read: "read",
  navigate: "read",
  input: "read",
  submit: "write",
  publish: "write",
  account: "write",
  destructive: "write",
  people: "people",
  money: "money",
};

/** `app.gohighlevel.com` → `gohighlevel.com`; SITE_KEY-compatible. */
export const siteKeyFor = (origin: string): string => {
  const host = new URL(origin).hostname.toLowerCase();
  const labels = host.split(".");
  const key =
    labels.length > 2 && ["app", "api", "www", "my", "go", "web"].includes(labels[0]!)
      ? labels.slice(1).join(".")
      : host;
  return /^[a-z0-9][a-z0-9.-]{1,120}$/.test(key) ? key : `site.${key.replace(/[^a-z0-9.-]/g, "")}`;
};

/** Keystone tool names allow letters/digits/_ only — `ghl.searchContacts` → `ghl_searchContacts`. */
export const keystoneName = (name: string): string => {
  const clean = name
    .replace(/[^a-zA-Z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60);
  return /^[a-zA-Z]/.test(clean) ? clean : `site_${clean}`;
};

const titleFor = (endpoint: SiteEndpoint): string => {
  const words = endpoint.name.split(".")[1] ?? endpoint.name;
  return words.replace(/([a-z0-9])([A-Z])/g, "$1 $2").slice(0, 120);
};

/** Flat args: path placeholders + query/body properties merged into one schema. */
const argsSchemaOf = (endpoint: SiteEndpoint): JsonSchemaObject => {
  const properties: Record<string, unknown> = {};
  const required = new Set<string>();
  for (const arg of templateArgs(endpoint.pathTemplate)) {
    properties[arg] = { type: "string", description: `Path argument in ${endpoint.pathTemplate}` };
    required.add(arg);
  }
  for (const schema of [endpoint.querySchema, endpoint.bodySchema]) {
    if (schema === null) continue;
    for (const [key, value] of Object.entries(
      (schema["properties"] ?? {}) as Record<string, unknown>,
    ))
      properties[key] = value;
    for (const key of (schema["required"] ?? []) as string[]) required.add(key);
  }
  return {
    type: "object",
    properties,
    ...(required.size > 0 ? { required: [...required].sort() } : {}),
  } as JsonSchemaObject;
};

const isVerified = (endpoint: SiteEndpoint, now: number): boolean =>
  endpoint.verification.status === "verified" &&
  endpoint.verification.verifiedAt !== null &&
  now - Date.parse(endpoint.verification.verifiedAt) < SITE_ENDPOINT_VERIFIED_TTL_MS;

/** One `EndpointDef` (the shape `site_publish` accepts) for a stored endpoint. */
export const toEndpointDef = (endpoint: SiteEndpoint, now: number) => ({
  name: keystoneName(endpoint.name),
  title: titleFor(endpoint),
  description: endpoint.description.slice(0, 1_000),
  method: endpoint.method,
  url: `${endpoint.origin}${endpoint.pathTemplate}`.replace("http://", "https://"),
  ...(endpoint.headers.filter((header) => header.source !== "none").length > 0
    ? {
        header_names: endpoint.headers
          .filter((header) => header.source !== "none")
          .map((header) => header.name)
          .slice(0, 20),
      }
    : {}),
  args_schema: argsSchemaOf(endpoint) as Record<string, unknown>,
  ...(responseFields(endpoint.responseSchema).length > 0
    ? {
        // Keystone's field regex allows dotted names only — `items[].name` → `items.name`.
        response_fields: responseFields(endpoint.responseSchema).map((field) =>
          field.replaceAll("[]", ""),
        ),
      }
    : {}),
  risk: KEYSTONE_RISK[endpoint.risk],
  execution: "auto" as const,
  status: (isVerified(endpoint, now) ? "verified" : "draft") as "verified" | "draft",
  connector: "wheelhouse",
});

/** The whole site's publishable bundle: origin key + defs, no stored secrets anywhere. */
export const toSiteToolRows = (endpoints: ReadonlyArray<SiteEndpoint>, now: number) =>
  endpoints.map((endpoint) => {
    const def = toEndpointDef(endpoint, now);
    return {
      site: siteKeyFor(endpoint.origin),
      name: def.name,
      title: def.title,
      description: def.description,
      method: def.method,
      url: def.url,
      header_names: JSON.stringify(def.header_names ?? []),
      args_schema: JSON.stringify(def.args_schema),
      response_fields: JSON.stringify(def.response_fields ?? []),
      risk: def.risk,
      execution: def.execution,
      status: def.status,
      connector: def.connector,
      origin: endpoint.origin,
      source: "taught",
      created_by: "wheelhouse",
      verified_at: endpoint.verification.verifiedAt,
    };
  });
