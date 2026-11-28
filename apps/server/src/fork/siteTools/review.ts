/**
 * Will's site tools review: the placeholders an endpoint still carries, and the rewrite that
 * applies a name he gave one. Nothing here infers trust; it only applies what he approved.
 */
import type { SiteEndpoint } from "@t3tools/contracts";

import { pathSegments, templateOf, UNNAMED_WORD } from "./pathTemplate.ts";
import type { WordKind } from "./tapCore.ts";

export type ReviewWhere = "path" | "query" | "body" | "response";

export interface UnnamedPart {
  readonly placeholder: string;
  readonly kind: WordKind;
  readonly where: ReadonlyArray<ReviewWhere>;
}

type SchemaNode = Record<string, unknown>;

const MAX_DEPTH = 16;

const isNode = (value: unknown): value is SchemaNode =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const schemaKeys = (node: unknown, found: Set<string>, depth = 0): void => {
  if (!isNode(node) || depth >= MAX_DEPTH) return;
  const properties = node["properties"];
  if (isNode(properties))
    for (const [key, child] of Object.entries(properties)) {
      found.add(key);
      schemaKeys(child, found, depth + 1);
    }
  schemaKeys(node["items"], found, depth + 1);
};

export const kindOfPlaceholder = (placeholder: string): WordKind | null =>
  UNNAMED_WORD.test(placeholder) ? (placeholder[1] === "w" ? "segment" : "key") : null;

/** Every word placeholder the endpoint holds, with where it appears. */
export const unnamedParts = (endpoint: SiteEndpoint): ReadonlyArray<UnnamedPart> => {
  const where = new Map<string, Set<ReviewWhere>>();
  const note = (placeholder: string, place: ReviewWhere) => {
    if (kindOfPlaceholder(placeholder) === null) return;
    const places = where.get(placeholder) ?? new Set<ReviewWhere>();
    places.add(place);
    where.set(placeholder, places);
  };
  for (const segment of pathSegments(endpoint.pathTemplate)) note(segment, "path");
  const schemas: ReadonlyArray<readonly [ReviewWhere, unknown]> = [
    ["query", endpoint.querySchema],
    ["body", endpoint.bodySchema],
    ["response", endpoint.responseSchema],
  ];
  for (const [place, schema] of schemas) {
    const keys = new Set<string>();
    schemaKeys(schema, keys);
    for (const key of keys) note(key, place);
  }
  return [...where].map(([placeholder, places]) => ({
    placeholder,
    kind: kindOfPlaceholder(placeholder)!,
    where: [...places],
  }));
};

const renameKey = (node: unknown, from: string, to: string, depth = 0): unknown => {
  if (!isNode(node) || depth >= MAX_DEPTH) return node;
  const out: SchemaNode = { ...node };
  const properties = node["properties"];
  if (isNode(properties)) {
    const renamed: SchemaNode = {};
    for (const [key, child] of Object.entries(properties)) {
      const name = key === from ? to : key;
      if (Object.hasOwn(renamed, name)) continue;
      renamed[name] = renameKey(child, from, to, depth + 1);
    }
    out["properties"] = renamed;
  }
  if (Array.isArray(node["required"]))
    out["required"] = [
      ...new Set((node["required"] as unknown[]).map((key) => (key === from ? to : key))),
    ];
  if (node["items"] !== undefined) out["items"] = renameKey(node["items"], from, to, depth + 1);
  return out;
};

/** The endpoint with one placeholder replaced by the word Will named; null when it has none. */
export const applyName = (
  endpoint: SiteEndpoint,
  placeholder: string,
  word: string,
): SiteEndpoint | null => {
  const kind = kindOfPlaceholder(placeholder);
  if (kind === null) return null;
  if (!unnamedParts(endpoint).some((part) => part.placeholder === placeholder)) return null;
  if (kind === "segment") {
    const path = `/${pathSegments(endpoint.pathTemplate)
      .map((segment) => (segment === placeholder ? word : segment))
      .join("/")}`;
    return { ...endpoint, pathTemplate: templateOf(path) as SiteEndpoint["pathTemplate"] };
  }
  const rename = <S>(schema: S): S =>
    schema === null ? schema : (renameKey(schema, placeholder, word) as S);
  return {
    ...endpoint,
    querySchema: rename(endpoint.querySchema),
    bodySchema: rename(endpoint.bodySchema),
    responseSchema: rename(endpoint.responseSchema),
  };
};
