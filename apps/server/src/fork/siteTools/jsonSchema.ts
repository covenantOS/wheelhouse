/**
 * Minimal JSON-Schema inference and checks for endpoint query/body/response shapes. Values are
 * already redacted by `redact.ts`, so schemas describe structure only.
 */
import type { JsonSchemaObject } from "@t3tools/contracts";

type SchemaNode = Record<string, unknown>;

const typeOf = (value: unknown): string =>
  value === null
    ? "null"
    : Array.isArray(value)
      ? "array"
      : typeof value === "number"
        ? Number.isInteger(value)
          ? "integer"
          : "number"
        : typeof value === "object"
          ? "object"
          : typeof value;

const mergeTypes = (left: unknown, right: unknown): unknown => {
  if (left === undefined) return right;
  if (right === undefined) return left;
  const types = new Set([
    ...(Array.isArray(left) ? left : [left]),
    ...(Array.isArray(right) ? right : [right]),
  ]);
  const list = [...types].sort() as string[];
  return list.length === 1 ? list[0] : list;
};

const fromValue = (value: unknown): SchemaNode => {
  const type = typeOf(value);
  if (type === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    return {
      type: "object",
      properties: Object.fromEntries(entries.map(([key, child]) => [key, fromValue(child)])),
      required: entries.map(([key]) => key),
    };
  }
  if (type === "array") {
    const items = (value as ReadonlyArray<unknown>).slice(0, 32);
    return items.length === 0
      ? { type: "array" }
      : { type: "array", items: inferSchemaNode(items) };
  }
  return { type };
};

const mergeNodes = (left: SchemaNode | undefined, right: SchemaNode): SchemaNode => {
  if (left === undefined) return right;
  const node: SchemaNode = { ...left, type: mergeTypes(left["type"], right["type"]) };
  if (left["type"] === "object" && right["type"] === "object") {
    const leftProps = (left["properties"] ?? {}) as Record<string, SchemaNode>;
    const rightProps = (right["properties"] ?? {}) as Record<string, SchemaNode>;
    const rightRequired = new Set((right["required"] ?? []) as string[]);
    node["properties"] = Object.fromEntries(
      Object.keys({ ...leftProps, ...rightProps }).map((key) => [
        key,
        mergeNodes(leftProps[key], rightProps[key] ?? { type: "null" }),
      ]),
    );
    node["required"] = ((left["required"] ?? []) as string[]).filter((key) =>
      rightRequired.has(key),
    );
    return node;
  }
  if (left["items"] !== undefined || right["items"] !== undefined) {
    const merged = mergeNodes(
      left["items"] as SchemaNode | undefined,
      (right["items"] ?? { type: "null" }) as SchemaNode,
    );
    node["items"] = merged;
  }
  return node;
};

/** The schema covering every value in `samples` (each a whole JSON document). */
const inferSchemaNode = (samples: ReadonlyArray<unknown>): SchemaNode => {
  let node: SchemaNode | undefined;
  for (const sample of samples) node = mergeNodes(node, fromValue(sample));
  return node ?? {};
};

/** Fold an additional observed document into a stored schema. */
export const mergeSchemaInto = (
  existing: JsonSchemaObject | null,
  sample: unknown,
): JsonSchemaObject | null => {
  const node = inferSchemaNode([sample]);
  if (existing === null) return Object.keys(node).length === 0 ? null : (node as JsonSchemaObject);
  return mergeNodes(existing as SchemaNode, node) as JsonSchemaObject;
};

/** Args the caller must supply: required object properties. */
export const requiredArgs = (schema: JsonSchemaObject | null): ReadonlyArray<string> =>
  schema === null ? [] : ((schema["required"] as ReadonlyArray<string> | undefined) ?? []);

/** Dotted leaf paths a schema exposes (for Keystone `response_fields`). */
export const responseFields = (
  schema: JsonSchemaObject | null,
  cap = 24,
): ReadonlyArray<string> => {
  const out: string[] = [];
  const walk = (node: SchemaNode, path: string) => {
    if (out.length >= cap) return;
    if (node["type"] === "object" && node["properties"] !== undefined) {
      for (const [key, child] of Object.entries(node["properties"] as Record<string, SchemaNode>)) {
        walk(child, path === "" ? key : `${path}.${key}`);
      }
      return;
    }
    if (node["type"] === "array" && node["items"] !== undefined) {
      walk(node["items"] as SchemaNode, `${path}[]`);
      return;
    }
    out.push(path);
  };
  if (schema !== null) walk(schema as SchemaNode, "");
  return out;
};

/** Read a dotted path (`items[].name`) out of a JSON document for network subscription checks. */
export const fieldAt = (value: unknown, dottedPath: string): unknown => {
  let current: unknown = value;
  for (const part of dottedPath.split(".")) {
    if (part.endsWith("[]")) {
      const key = part.slice(0, -2);
      const list =
        key === "" ? current : (current as Record<string, unknown> | null)?.[key as never];
      current = Array.isArray(list) ? list : undefined;
      continue;
    }
    if (Array.isArray(current)) {
      current = current.map((item) => (item as Record<string, unknown>)[part]);
      continue;
    }
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
};
