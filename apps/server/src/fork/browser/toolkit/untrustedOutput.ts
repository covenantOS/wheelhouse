import {
  UNTRUSTED_NOTICE,
  untrusted,
  untrustedBlock,
  untrustedJson,
  type PreviewAutomationStatus,
} from "@t3tools/contracts";

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const wrapFields = (
  value: unknown,
  oneLine: ReadonlyArray<string>,
  block: ReadonlyArray<string> = [],
): unknown => {
  const record = asRecord(value);
  if (record === null) return value;
  const out: Record<string, unknown> = { ...record };
  for (const key of oneLine) if (typeof out[key] === "string") out[key] = untrusted(out[key]);
  for (const key of block) if (typeof out[key] === "string") out[key] = untrustedBlock(out[key]);
  return out;
};

const wrapEach = (
  list: unknown,
  oneLine: ReadonlyArray<string>,
  block: ReadonlyArray<string> = [],
): unknown => (Array.isArray(list) ? list.map((entry) => wrapFields(entry, oneLine, block)) : list);

export const untrustedPageValue = (value: unknown): unknown => untrustedJson(value);

const TRUSTED_RESULT_KEYS = new Set([
  "tabId",
  "openerTabId",
  "toolIcon",
  "_tag",
  "path",
  "startedAt",
  "createdAt",
  "completedAt",
]);

const wrapStringsExcept = (value: unknown, trusted: ReadonlySet<string>, depth = 0): unknown => {
  if (typeof value === "string") return untrusted(value);
  if (value === null || typeof value !== "object") return value;
  if (depth >= 32) return untrusted("deeper values omitted");
  if (Array.isArray(value))
    return value.map((entry) => wrapStringsExcept(entry, trusted, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      trusted.has(key) ? entry : wrapStringsExcept(entry, trusted, depth + 1),
    ]),
  );
};

/**
 * What a page action or a wait hands back: every string in it came from the page, so all of it is
 * wrapped except the ids and the presentation icon, which the server wrote.
 */
export const untrustedPageResult = <T>(result: T): T =>
  wrapStringsExcept(result, TRUSTED_RESULT_KEYS) as T;

const originOf = (pageUrl: string): string | null => {
  try {
    const { origin } = new URL(pageUrl);
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
};

/** A tool icon names the page's site; its path and query are page text and stay out. */
export const toolIconWithOriginOnly = <T extends { readonly _tag: string }>(icon: T): T => {
  const record = icon as unknown as Record<string, unknown>;
  const pageUrl = record["pageUrl"];
  if (typeof pageUrl !== "string") return icon;
  const origin = originOf(pageUrl);
  const { pageUrl: _dropped, ...rest } = record;
  return (origin === null ? rest : { ...rest, pageUrl: origin }) as unknown as T;
};

/** A tab status: the page's address, title, dialog, chooser, downloads and tab urls are page text; ids and flags are ours. */
export const untrustedPageStatus = <T extends PreviewAutomationStatus>(status: T): T => {
  const wrapped = wrapFields(status, ["url", "title"]) as Record<string, unknown>;
  if (asRecord(wrapped["loadError"]) !== null)
    wrapped["loadError"] = wrapFields(wrapped["loadError"], ["url", "description"]);
  if (asRecord(wrapped["dialog"]) !== null)
    wrapped["dialog"] = wrapFields(wrapped["dialog"], [], ["message", "defaultValue"]);
  if (asRecord(wrapped["fileChooser"]) !== null)
    wrapped["fileChooser"] = wrapFields(wrapped["fileChooser"], ["accept"]);
  wrapped["downloads"] = wrapEach(wrapped["downloads"], ["fileName", "url"]);
  wrapped["tabs"] = wrapEach(wrapped["tabs"], ["url"]);
  if (wrapped["downloads"] === undefined) delete wrapped["downloads"];
  if (wrapped["tabs"] === undefined) delete wrapped["tabs"];
  return wrapped as T;
};

/**
 * What a model may read of a snapshot, after redaction: every string the page produced sits
 * between the untrusted delimiters, structured fields stay structured, and the notice says so.
 */
export const untrustedPageSnapshot = (
  snapshot: Record<string, unknown>,
): Record<string, unknown> => {
  const out = wrapFields(snapshot, ["url", "title"], ["visibleText"]) as Record<string, unknown>;
  if (asRecord(out["loadError"]) !== null)
    out["loadError"] = wrapFields(out["loadError"], ["url", "description"]);
  const tree = out["accessibilityTree"];
  if (tree !== undefined && tree !== null) {
    out["accessibilityTree"] =
      typeof tree === "string" ? untrustedBlock(tree) : untrustedJson(tree);
  }
  out["interactiveElements"] = wrapEach(out["interactiveElements"], ["name", "selector", "role"]);
  out["consoleEntries"] = wrapEach(out["consoleEntries"], [], ["text", "source"]);
  out["networkEntries"] = wrapEach(out["networkEntries"], ["url", "errorText"]);
  out["actionTimeline"] = wrapEach(out["actionTimeline"], ["error"]);
  return { untrustedPageText: UNTRUSTED_NOTICE, ...out };
};
