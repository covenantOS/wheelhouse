// @effect-diagnostics globalDate:off globalJsonInEffect:off effectFnOpportunity:off - the proposer stamps wall-clock time and parses the model's JSON reply.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  BrowserTitle as BrowserTitleSchema,
  type BrowserItem,
  type BrowserItemId,
  type TidyChange,
  type TidyProposal,
} from "@t3tools/contracts";

type BrowserTitle = typeof BrowserTitleSchema.Type;

export class TidyError extends Schema.TaggedError<TidyError>()("TidyError", {
  operation: Schema.String,
  message: Schema.String,
}) {}

/** What the proposer is allowed to see: a title and an origin. Never page text. */
export interface TidyCandidate {
  readonly itemId: BrowserItemId;
  readonly title: string;
  readonly origin: string;
  readonly kind: BrowserItem["kind"];
  readonly spaceId: string | null;
  readonly lastShownAt: string | null;
}

export interface TidyProposer {
  readonly propose: (
    candidates: ReadonlyArray<TidyCandidate>,
  ) => Effect.Effect<TidyProposal, TidyError>;
}

export const candidateOf = (item: BrowserItem): TidyCandidate => ({
  itemId: item.id,
  title: item.customTitle ?? item.title,
  origin: originOfUrl(item.url),
  kind: item.kind,
  spaceId: item.spaceId,
  lastShownAt: item.lastShownAt,
});

const originOfUrl = (url: string | null): string => {
  if (url === null) return "";
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
};

const STOP_WORDS = new Set([
  "the",
  "a",
  "an",
  "and",
  "or",
  "of",
  "for",
  "to",
  "in",
  "on",
  "at",
  "by",
  "with",
  "from",
  "your",
  "my",
  "our",
  "is",
  "are",
  "how",
  "what",
  "why",
  "new",
  "home",
  "page",
  "official",
  "site",
  "www",
  "com",
]);

const words = (value: string): ReadonlyArray<string> =>
  value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2 && !STOP_WORDS.has(word));

const titleCase = (value: string): string =>
  value
    .split(/\s+/)
    .filter((word) => word !== "")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");

/**
 * The deterministic proposer: no model, no network. It renames a tab whose title is a bare URL or
 * a long tail of site chrome down to its origin and the words that carry meaning, groups tabs that
 * share an origin, and archives today tabs nobody has shown in a week. It is the fallback when the
 * model is unavailable and the reference the model's output is validated against.
 */
export const heuristicProposal = (
  candidates: ReadonlyArray<TidyCandidate>,
  now: Date = new Date(),
): TidyProposal => {
  const changes: TidyChange[] = [];
  const byOrigin = new Map<string, TidyCandidate[]>();
  for (const candidate of candidates) {
    if (candidate.kind !== "today") continue;
    const list = byOrigin.get(candidate.origin) ?? [];
    list.push(candidate);
    byOrigin.set(candidate.origin, list);
  }

  for (const [origin, list] of byOrigin) {
    if (origin === "") continue;
    if (list.length >= 3) {
      changes.push({
        _tag: "Group",
        folderTitle: titleCase(origin.split(".").slice(-2, -1)[0] ?? origin) as BrowserTitle,
        itemIds: list.map((candidate) => candidate.itemId),
      });
      continue;
    }
    for (const candidate of list) {
      const meaningful = words(candidate.title);
      const looksLikeChrome =
        candidate.title.trim() === "" || candidate.title.includes(origin) || meaningful.length <= 1;
      if (!looksLikeChrome) continue;
      const renamed = titleCase(meaningful.slice(0, 4).join(" ") || origin);
      if (renamed === candidate.title) continue;
      changes.push({
        _tag: "Rename",
        itemId: candidate.itemId,
        title: renamed as BrowserTitle,
      });
    }
  }

  const weekAgo = now.getTime() - 7 * 24 * 60 * 60 * 1_000;
  const stale = candidates.filter(
    (candidate) =>
      candidate.kind === "today" &&
      candidate.lastShownAt !== null &&
      Date.parse(candidate.lastShownAt) < weekAgo,
  );
  if (stale.length > 0) {
    changes.push({ _tag: "Archive", itemIds: stale.map((candidate) => candidate.itemId) });
  }

  return { changes, proposedAt: now.toISOString() };
};

/**
 * A model proposer over an injected completion function. The prompt carries titles and origins
 * only, and the answer is validated against the candidate set, so a
 * model that invents an item id or a rename for a page it never saw changes nothing.
 */
export const makeModelProposer = (
  complete: (prompt: string) => Effect.Effect<string, TidyError>,
  now: () => Date = () => new Date(),
): TidyProposer => ({
  propose: Effect.fn("TidyProposer.propose")(function* (candidates: ReadonlyArray<TidyCandidate>) {
    const prompt = buildPrompt(candidates);
    const answer = yield* complete(prompt);
    const parsed = yield* Effect.try({
      try: () => JSON.parse(answer) as unknown,
      catch: () =>
        new TidyError({ operation: "propose", message: "The model did not answer JSON." }),
    });
    return validateProposal(parsed, candidates, now());
  }),
});

export const buildPrompt = (candidates: ReadonlyArray<TidyCandidate>): string =>
  [
    "You tidy a browser sidebar. You see tab titles and site hosts only, never page content.",
    'Answer with JSON: {"changes":[{"tag":"Rename","itemId":"...","title":"..."},',
    '{"tag":"Group","folderTitle":"...","itemIds":["...","..."]},',
    '{"tag":"Archive","itemIds":["..."]}]}',
    "Rules: rename only when the title is site chrome or a bare URL; group three or more tabs of",
    "one site; archive only tabs that are clearly finished. Use only the item ids listed.",
    "",
    ...candidates.map(
      (candidate) =>
        `${candidate.itemId}\t${candidate.kind}\t${candidate.origin}\t${candidate.title}`,
    ),
  ].join("\n");

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;

/** Drops anything the model invented: unknown ids, empty groups, renames of unseen items. */
export const validateProposal = (
  raw: unknown,
  candidates: ReadonlyArray<TidyCandidate>,
  now: Date,
): TidyProposal => {
  const known = new Set(candidates.map((candidate) => candidate.itemId as string));
  const body = asRecord(raw);
  const list = Array.isArray(body?.changes) ? body.changes : [];
  const changes: TidyChange[] = [];
  for (const entry of list) {
    const change = asRecord(entry);
    if (change === null) continue;
    const tag = change.tag ?? change._tag;
    if (tag === "Rename") {
      const itemId = typeof change.itemId === "string" ? change.itemId : null;
      const title = typeof change.title === "string" ? change.title.trim() : "";
      if (itemId === null || !known.has(itemId) || title === "") continue;
      changes.push({
        _tag: "Rename",
        itemId: itemId as BrowserItemId,
        title: title as BrowserTitle,
      });
      continue;
    }
    if (tag === "Group") {
      const folderTitle = typeof change.folderTitle === "string" ? change.folderTitle.trim() : "";
      const itemIds = Array.isArray(change.itemIds)
        ? change.itemIds.filter((id): id is string => typeof id === "string" && known.has(id))
        : [];
      if (folderTitle === "" || itemIds.length < 2) continue;
      changes.push({
        _tag: "Group",
        folderTitle: folderTitle as BrowserTitle,
        itemIds: itemIds as unknown as ReadonlyArray<BrowserItemId>,
      });
      continue;
    }
    if (tag === "Archive") {
      const itemIds = Array.isArray(change.itemIds)
        ? change.itemIds.filter((id): id is string => typeof id === "string" && known.has(id))
        : [];
      if (itemIds.length === 0) continue;
      changes.push({
        _tag: "Archive",
        itemIds: itemIds as unknown as ReadonlyArray<BrowserItemId>,
      });
    }
  }
  return { changes, proposedAt: now.toISOString() };
};
