import type {
  BrowserHistoryMatch,
  BrowserItem,
  BrowserItemId,
  BrowserStoreSnapshot,
  BrowserWindowId,
  SearchEngine,
} from "@t3tools/contracts";

import { routeOmniboxInput, searchEngineLabel, searchUrlFor } from "./omnibox";

export type CommandBarMode = "new-tab" | "location" | "commands";
export type CommandBarAction =
  | "activate-item"
  | "restore-item"
  | "open-history"
  | "new-tab"
  | "new-space"
  | "copy-url"
  | "pin-item"
  | "favorite-item"
  | "archive-item"
  | "split-item"
  | "toggle-sidebar"
  | "toggle-panel"
  | "separate-profile"
  | "ask-agent"
  | "search"
  | "provider";

export interface CommandBarCommand {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly action: CommandBarAction;
  readonly shortcut?: string;
}

export interface CommandBarResult {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly action: CommandBarAction;
  readonly itemId?: BrowserItemId;
  readonly url?: string;
  readonly text?: string;
  readonly shortcut?: string;
  readonly keywords?: readonly string[];
  readonly source:
    | "favorite"
    | "pinned"
    | "today"
    | "archived"
    | "history"
    | "command"
    | "agent"
    | "search"
    | "suggestion"
    | "provider";
  readonly score: number;
  /** Provider results run themselves (`providers.ts`); the shell never sees them. */
  readonly run?: () => Promise<void> | void;
}

const BROWSER_COMMANDS: readonly CommandBarCommand[] = [
  {
    id: "new-tab",
    title: "New tab",
    subtitle: "Open a tab in this space",
    action: "new-tab",
    shortcut: "Ctrl T",
  },
  { id: "new-space", title: "New space", subtitle: "Create a space", action: "new-space" },
  {
    id: "copy-url",
    title: "Copy URL",
    subtitle: "Copy the active tab address",
    action: "copy-url",
    shortcut: "Ctrl Shift C",
  },
  {
    id: "pin-item",
    title: "Pin active tab",
    subtitle: "Keep it in this space",
    action: "pin-item",
  },
  {
    id: "favorite-item",
    title: "Add active tab to favorites",
    subtitle: "Show it above your spaces",
    action: "favorite-item",
  },
  {
    id: "archive-item",
    title: "Archive active tab",
    subtitle: "Find it later in the command bar",
    action: "archive-item",
  },
  {
    id: "split-item",
    title: "Split with the next tab",
    subtitle: "Show two tabs together",
    action: "split-item",
  },
  {
    id: "toggle-sidebar",
    title: "Toggle sidebar",
    subtitle: "Show or hide the sidebar",
    action: "toggle-sidebar",
    shortcut: "Ctrl S",
  },
  {
    id: "toggle-panel",
    title: "Toggle agent panel",
    subtitle: "Show or hide the agent panel",
    action: "toggle-panel",
    shortcut: "Ctrl Shift A",
  },
  {
    id: "separate-profile",
    title: "Use a separate profile for this space",
    subtitle: "Give this space its own signed-in sessions",
    action: "separate-profile",
  },
];

function wordsOf(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");
}

/** True when every word of the query starts some word of the text. */
function wordPrefixMatch(query: string, text: string): boolean {
  const tokens = wordsOf(query);
  if (tokens.length === 0) return false;
  const words = wordsOf(text);
  return tokens.every((token) => words.some((word) => word.startsWith(token)));
}

function matchScore(query: string, title: string, address: string): number | null {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return 1;
  if (title.toLowerCase() === normalizedQuery) return 1_000;
  const tokens = wordsOf(normalizedQuery);
  if (tokens.length === 0) return null;
  const titleWords = wordsOf(title);
  if (tokens.every((token) => titleWords[0]?.startsWith(token) === true)) return 700;
  if (wordPrefixMatch(normalizedQuery, title)) return 480;
  if (wordPrefixMatch(normalizedQuery, address.replace(/^[a-z]+:\/\//i, ""))) return 250;
  return null;
}

function recencyScore(timestamp: string | null, now: number): number {
  if (!timestamp) return 0;
  const parsed = Date.parse(timestamp);
  if (!Number.isFinite(parsed)) return 0;
  const days = Math.max(0, now - parsed) / 86_400_000;
  return 100 / (1 + days / 3);
}

const sourceWeight = {
  favorite: 56,
  pinned: 52,
  today: 50,
  archived: 32,
  history: 22,
  command: 46,
  agent: -1_000,
  search: -300,
  suggestion: 0,
  provider: 0,
} as const;

export function rankCommandBarResults(input: {
  readonly snapshot: BrowserStoreSnapshot;
  readonly windowId: BrowserWindowId;
  readonly history?: readonly BrowserHistoryMatch[];
  readonly archived?: readonly BrowserItem[];
  readonly commands?: readonly CommandBarCommand[];
  readonly providerResults?: readonly CommandBarResult[];
  readonly suggestions?: readonly string[];
  readonly query: string;
  readonly mode: CommandBarMode;
  readonly searchEngine?: SearchEngine;
  readonly now?: number;
  readonly limit?: number;
}): CommandBarResult[] {
  const {
    snapshot,
    windowId,
    history = [],
    archived = [],
    commands = BROWSER_COMMANDS,
    providerResults = [],
    suggestions = [],
    query,
    mode,
    searchEngine: engine = "google",
    now = Date.parse("2026-11-16T16:00:00.000Z"),
    limit = 14,
  } = input;
  const typed = query.trim() !== "";
  const activeItemId = snapshot.windows.find((window) => window.id === windowId)?.activeItemId;
  const results: CommandBarResult[] = [];
  const actions: CommandBarResult[] = [];
  const add = (
    result: Omit<CommandBarResult, "score">,
    timestamp: string | null,
    frequency = 0,
  ) => {
    const isAction = result.source === "command";
    const match = isAction
      ? !typed
        ? 1
        : wordPrefixMatch(query, result.title)
          ? 480
          : null
      : matchScore(query, result.title, result.url ?? "");
    if (match === null) return;
    const activePenalty = result.itemId === activeItemId && typed ? 24 : 0;
    (isAction ? actions : results).push({
      ...result,
      score:
        match +
        sourceWeight[result.source] +
        recencyScore(timestamp, now) +
        Math.log2(frequency + 1) * 8 -
        activePenalty,
    });
  };

  if (mode !== "commands") {
    const seenUrls = new Set<string>();
    for (const item of snapshot.items) {
      if (item.kind === "folder") continue;
      const space = snapshot.spaces.find((candidate) => candidate.id === item.spaceId);
      const title = item.customTitle || item.title || item.url || "New tab";
      const subtitle =
        item.kind === "favorite"
          ? "Favorite"
          : item.kind === "app"
            ? "App"
            : `${space?.name ?? "Browser"} · ${item.kind === "pinned" ? "Pinned" : "Tab"}`;
      add(
        {
          id: `item:${item.id}`,
          title,
          subtitle,
          action: "activate-item",
          itemId: item.id,
          ...(item.url !== null ? { url: item.url } : {}),
          source: item.kind === "app" ? "pinned" : item.kind === "agent" ? "today" : item.kind,
        },
        item.lastShownAt ?? item.createdAt,
      );
      if (item.url) seenUrls.add(item.url);
    }
    for (const item of archived) {
      const title = item.customTitle || item.title || item.url || "Archived tab";
      add(
        {
          id: `archived:${item.id}`,
          title,
          subtitle: "Archived tab",
          action: "restore-item",
          itemId: item.id,
          ...(item.url !== null ? { url: item.url } : {}),
          source: "archived",
        },
        item.archivedAt ?? item.lastShownAt ?? item.createdAt,
      );
      if (item.url) seenUrls.add(item.url);
    }
    for (const entry of history) {
      if (seenUrls.has(entry.url)) continue;
      add(
        {
          id: `history:${entry.url}`,
          title: entry.title || entry.url,
          subtitle: "History",
          action: "open-history",
          url: entry.url,
          source: "history",
        },
        entry.lastVisitedAt,
        entry.visitCount + entry.typedCount * 2,
      );
    }
  }

  for (const command of commands) {
    add(
      {
        id: `command:${command.id}`,
        title: command.title,
        subtitle: command.subtitle,
        action: command.action,
        ...(command.shortcut !== undefined ? { shortcut: command.shortcut } : {}),
        source: "command",
      },
      null,
    );
  }

  for (const result of providerResults) {
    const named =
      wordPrefixMatch(query, result.title) ||
      (result.keywords ?? []).some((keyword) => wordPrefixMatch(query, keyword));
    if (typed && !named) continue;
    actions.push(result);
  }

  const byScore = (left: CommandBarResult, right: CommandBarResult) =>
    right.score - left.score || left.title.localeCompare(right.title);

  const intent =
    mode === "commands" ? ({ kind: "none" } as const) : routeOmniboxInput(query, engine);
  if (intent.kind === "agent") return [agentResult(intent.text, AGENT_TOP_SCORE)];
  const pinned: CommandBarResult[] = [];
  if (intent.kind === "navigate") {
    pinned.push({
      id: `open:${intent.url}`,
      title: `Open ${query.trim()}`,
      subtitle: mode === "location" ? "Go to this address in this tab" : "Open in a new tab",
      action: "search",
      url: intent.url,
      source: "search",
      score: LITERAL_TOP_SCORE,
    });
  } else if (intent.kind === "search") {
    pinned.push({
      id: `search:${intent.query}`,
      title: `Search ${searchEngineLabel(engine)} for ${intent.query}`,
      subtitle: mode === "location" ? "Search in this tab" : "Search in a new tab",
      action: "search",
      url: intent.url,
      source: "search",
      score: LITERAL_TOP_SCORE,
    });
  }
  if (mode === "commands" || !typed) {
    return [...results, ...actions].toSorted(byScore).slice(0, limit);
  }

  const seenText = new Set([query.trim().toLowerCase()]);
  const suggested: CommandBarResult[] = [];
  for (const text of suggestions) {
    const key = text.trim().toLowerCase();
    if (key === "" || seenText.has(key) || suggested.length >= MAX_SUGGESTIONS) continue;
    seenText.add(key);
    suggested.push({
      id: `suggest:${text}`,
      title: text,
      subtitle: "",
      action: "search",
      url: searchUrlFor(engine, text),
      source: "suggestion",
      score: LITERAL_TOP_SCORE - 10 - suggested.length,
    });
  }

  return [
    ...pinned,
    ...suggested,
    ...results.toSorted(byScore).slice(0, MAX_MATCHES),
    ...(query.trim().length >= MIN_ACTION_QUERY
      ? actions.toSorted(byScore).slice(0, MAX_ACTIONS)
      : []),
    ...(intent.kind === "navigate" || intent.kind === "search"
      ? [agentResult(query.trim(), AGENT_LAST_SCORE)]
      : []),
  ];
}

const MAX_SUGGESTIONS = 4;
const MAX_MATCHES = 5;
const MAX_ACTIONS = 2;
const MIN_ACTION_QUERY = 3;
const AGENT_LAST_SCORE = -1;
const LITERAL_TOP_SCORE = 1_000_000;
const AGENT_TOP_SCORE = 1_000_001;

function agentResult(text: string, score: number): CommandBarResult {
  return {
    id: `agent:${text}`,
    title: `Ask agent: ${text}`,
    subtitle: "Send to this window's agent panel",
    action: "ask-agent",
    text,
    source: "agent",
    score,
  };
}
