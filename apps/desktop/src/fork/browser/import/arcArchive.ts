/**
 * Arc's `StorableArchiveItems.json`. The exact schema is not documented and the PC inventory
 * recorded only its size and item count, so this walk is shape-tolerant: it accepts a flat
 * alternating `[id, object, ...]` array, a plain array of items, or an object holding either
 * under any key, and takes every object that carries a saved URL.
 */

export interface ArcArchivedItem {
  readonly url: string;
  readonly title: string;
  readonly archivedAt: number | null;
}

const APPLE_EPOCH_OFFSET_SECONDS = 978_307_200;
const MAX_DEPTH = 12;

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asString = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

const asNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

const toMillis = (seconds: number | undefined): number | null =>
  seconds === undefined ? null : (seconds + APPLE_EPOCH_OFFSET_SECONDS) * 1_000;

const itemFrom = (value: JsonObject): ArcArchivedItem | undefined => {
  const tab = isObject(value["tab"]) ? value["tab"] : value;
  const url = asString(tab["savedURL"]) ?? asString(tab["url"]);
  if (url === undefined || !/^https?:\/\//i.test(url)) return undefined;
  const title = asString(tab["savedTitle"]) ?? asString(tab["title"]) ?? "";
  const archivedAt =
    toMillis(asNumber(tab["timeArchivedAt"])) ??
    toMillis(asNumber(tab["archivedAt"])) ??
    toMillis(asNumber(tab["timeLastActiveAt"])) ??
    toMillis(asNumber(value["timeArchivedAt"]));
  return { url, title, archivedAt };
};

const collect = (value: unknown, out: Array<ArcArchivedItem>, depth: number): void => {
  if (depth >= MAX_DEPTH) return;
  if (Array.isArray(value)) {
    for (const entry of value) collect(entry, out, depth + 1);
    return;
  }
  if (!isObject(value)) return;
  const item = itemFrom(value);
  if (item !== undefined) {
    out.push(item);
    return;
  }
  for (const entry of Object.values(value)) collect(entry, out, depth + 1);
};

export const parseArcArchive = (text: string): ReadonlyArray<ArcArchivedItem> => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const out: Array<ArcArchivedItem> = [];
  collect(parsed, out, 0);
  const seen = new Set<string>();
  return out.filter((item) => {
    const key = `${item.url}\u0000${item.title}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};
