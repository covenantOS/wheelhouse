/**
 * URL → path templates: `/contacts/{contactId}` so one endpoint
 * covers every observed id. Single URLs use a variable-segment heuristic; a set of URLs that
 * share a shape refine it by diffing segments.
 */

import * as Schema from "effect/Schema";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LONG_OPAQUE = /^[A-Za-z0-9_-]{20,}$/;
const PREFIXED_ID = /^[a-z]{1,8}[_-][A-Za-z0-9]{3,}$/; // `pi_...`, `clu_...`, `c_100`
const NUMERIC_ID = /^\d{2,}$/;
const ALNUM_ID = /^(?=.*\d)(?=.*[A-Za-z])[A-Za-z0-9]{6,}$/;
const DATE_PART = /^(19|20)\d{2}(-\d{2}(-\d{2})?)?$/;
const VERSION = /^v\d+(\.\d+)*$/;
const BIG_NUMBER = /^\d{4,}$/;
const EXT = /\.(json|xml|html?|csv)$/i;

const ROUTE_WORD = /^[A-Za-z](?:[A-Za-z_-]{0,46}[A-Za-z])?\d{0,2}$/;
const SENSITIVE_ROUTE =
  /^(tokens?|reset|reset[-_]?password|verify|verification|confirm|confirmation|invites?|invitations?|magic|magic[-_]?links?|unsubscribe|keys?|api[-_]?keys?|secrets?|sessions?|oauth|password|passwords|otp|codes?|share|shared|signatures?|sig|activate|activation|login[-_]?links?)$/i;
const UNSAFE_DECODED = /[/\\?#\u0000-\u001f\u007f]/;

/** A tap placeholder for a word Will has not named: a literal that can never be replayed. */
export const UNNAMED_WORD = /^\{[wk]-[0-9a-f]{8}\}$/;

/** Any placeholder the tap sends in place of a word, key or value. */
export const TAP_PLACEHOLDER = /^\{(?:[wk]-[0-9a-f]{8}|num|uuid|date|email|hex|id|token|text)\}$/;

/** A path that decodes to a separator, a dot segment or a control character. */
export class UnsafePathError extends Schema.TaggedError<UnsafePathError>()("UnsafePathError", {
  message: Schema.String,
}) {}

const decodeSegment = (raw: string): string => {
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    throw new UnsafePathError({ message: "A path segment is not valid percent-encoding." });
  }
  if (decoded === "." || decoded === ".." || UNSAFE_DECODED.test(decoded))
    throw new UnsafePathError({
      message: "A path segment decodes to a separator or a dot segment.",
    });
  return decoded;
};

const isRouteWord = (segment: string): boolean =>
  VERSION.test(segment) || DATE_PART.test(segment) || ROUTE_WORD.test(segment.replace(EXT, ""));

/**
 * A segment that holds a record id, slug or anything that is not plainly a route word. Only route
 * words stay literal in a template, so a short secret in a path never becomes stored text.
 */
const isVariableSegment = (segment: string): boolean => {
  if (segment.length === 0) return false;
  if (segment === "{}") return true;
  if (UNNAMED_WORD.test(segment)) return false;
  if (VERSION.test(segment) || DATE_PART.test(segment)) return false;
  return (
    UUID.test(segment) ||
    PREFIXED_ID.test(segment) ||
    NUMERIC_ID.test(segment) ||
    BIG_NUMBER.test(segment) ||
    ALNUM_ID.test(segment) ||
    (LONG_OPAQUE.test(segment) && !/^[a-z]+$/.test(segment)) ||
    !isRouteWord(segment)
  );
};

/** Variable by shape, or the value right after a route word that names a secret (`/reset/<x>`). */
export const isVariableAt = (segments: ReadonlyArray<string>, index: number): boolean => {
  const segment = segments[index]!;
  if (isArg(segment) || isVariableSegment(segment)) return true;
  const previous = index > 0 ? segments[index - 1]! : undefined;
  return previous !== undefined && !isArg(previous) && SENSITIVE_ROUTE.test(previous);
};

const singular = (word: string): string =>
  word.endsWith("ies")
    ? `${word.slice(0, -3)}y`
    : word.endsWith("sses") || word.endsWith("shes") || word.endsWith("ches")
      ? word.slice(0, -2)
      : word.endsWith("s") && !word.endsWith("ss")
        ? word.slice(0, -1)
        : word;

const argNameFor = (segments: ReadonlyArray<string>, index: number): string => {
  const previous = [...segments]
    .slice(0, index)
    .reverse()
    .find((part) => !isArg(part) && !part.startsWith("{"));
  if (previous === undefined) return "id";
  const base = singular(previous.replace(EXT, "")).replace(/[^A-Za-z0-9]/g, " ");
  const words = base.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "id";
  const first = words[0]!.toLowerCase();
  const rest = words.slice(1).map((word) => word[0]!.toUpperCase() + word.slice(1).toLowerCase());
  return `${first}${rest.join("")}Id`;
};

const isArg = (segment: string) => /^\{[A-Za-z][A-Za-z0-9]*\}$/.test(segment);

/**
 * Path segments of a URL or path string, no query, no empty parts. Throws `UnsafePathError` when
 * a segment decodes to `/`, `\\`, `?`, `#`, a control character or a dot segment.
 */
export const pathSegments = (urlOrPath: string): ReadonlyArray<string> => {
  const path = urlOrPath.includes("://")
    ? new URL(urlOrPath).pathname
    : urlOrPath.split(/[?#]/, 1)[0]!;
  return path.split("/").filter(Boolean).map(decodeSegment);
};

/** True when every segment of the URL or path decodes safely. */
export const isSafePath = (urlOrPath: string): boolean => {
  try {
    pathSegments(urlOrPath);
    return true;
  } catch {
    return false;
  }
};

/** The deterministic template for one URL: variable-looking segments become `{<name>Id}`. */
export const templateOf = (url: string): string =>
  `/${pathSegments(url)
    .map((segment, index, segments) =>
      isVariableAt(segments, index) ? `{${argNameFor(segments, index)}}` : segment,
    )
    .join("/")}`;

/**
 * The template a group of same-shaped URLs shares: segments constant across every URL stay
 * literal; differing positions become `{<name>Id}`. Positions that differ and look variable in
 * any single URL also become args.
 */
export const templateFromUrls = (urls: ReadonlyArray<string>): string => {
  const all = urls.map(pathSegments);
  const length = all[0]?.length ?? 0;
  const out: string[] = [];
  for (let index = 0; index < length; index++) {
    const column = all.map((segments) => segments[index]!);
    const constant =
      column.every((segment) => segment === column[0]) && !isVariableAt(all[0]!, index);
    if (constant) {
      out.push(column[0]!);
      continue;
    }
    const reference = all[0]!;
    out.push(`{${argNameFor(reference, index)}}`);
  }
  return `/${out.join("/")}`;
};

const ARG_NAME = /^\{([A-Za-z][A-Za-z0-9]*)\}$/;

/** The arg names a template declares, in order. */
export const templateArgs = (template: string): ReadonlyArray<string> =>
  pathSegments(template)
    .map((segment) => ARG_NAME.exec(segment)?.[1])
    .filter((name): name is string => name !== undefined);

/**
 * Match a URL against a template; returns `{pathArgs, query}` or null. Arg names compare by
 * position, not name, so two spellings of the same endpoint still group together.
 */
export const matchTemplate = (
  template: string,
  url: string,
): { readonly pathArgs: Record<string, string>; readonly query: URLSearchParams } | null => {
  if (!isSafePath(template) || !isSafePath(url)) return null;
  const want = pathSegments(template);
  const got = pathSegments(url);
  if (want.length !== got.length) return null;
  const pathArgs: Record<string, string> = {};
  for (let index = 0; index < want.length; index++) {
    const slot = ARG_NAME.exec(want[index]!);
    if (slot !== null) {
      pathArgs[slot[1]!] = got[index]!;
      continue;
    }
    if (want[index] !== got[index]) return null;
  }
  const query = url.includes("://")
    ? new URL(url).searchParams
    : new URLSearchParams(url.split("?")[1] ?? "");
  return { pathArgs, query };
};

/** Two templates describe the same endpoint when literal positions agree and arg positions align. */
export const sameShape = (left: string, right: string): boolean => {
  if (!isSafePath(left) || !isSafePath(right)) return false;
  const a = pathSegments(left);
  const b = pathSegments(right);
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    const aArg = isArg(a[index]!);
    const bArg = isArg(b[index]!);
    if (aArg !== bArg) return false;
    if (!aArg && a[index] !== b[index]) return false;
  }
  return true;
};

/** The canonical arg spelling for a shape: the longer, more descriptive names win. */
export const mergeTemplates = (existing: string, incoming: string): string => {
  const a = pathSegments(existing);
  const b = pathSegments(incoming);
  const out = a.map((segment, index) => {
    if (!isArg(segment)) return segment;
    const other = b[index]!;
    if (!isArg(other)) return segment;
    return other.length > segment.length ? other : segment;
  });
  return `/${out.join("/")}`;
};
