import type { SemanticHistoryMatch } from "@t3tools/contracts";

import type {
  CommandBarProvider,
  CommandBarProviderContext,
  CommandBarProviderResult,
} from "../browser/commandBar/providers";
import { areaClient } from "./areaClient";

const MAX_RESULTS = 6;

const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

const relative = (iso: string): string => {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "";
  const days = Math.floor((Date.now() - then) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${String(days)} days ago`;
  if (days < 365) return `${String(Math.floor(days / 30))} months ago`;
  return `${String(Math.floor(days / 365))} years ago`;
};

/** Opens a history result as a new tab in the window that asked, in its active space. */
const openInWindow = async (context: CommandBarProviderContext, url: string): Promise<void> => {
  const bridge = window.desktopBridge?.slpBrowser;
  if (bridge === undefined) return;
  const snapshot = await bridge.getSnapshot();
  const target = snapshot.windows.find((candidate) => candidate.id === context.windowId);
  const spaceId = target?.activeSpaceId ?? snapshot.spaces[0]?.id;
  if (spaceId === undefined || spaceId === null) return;
  await bridge.createItem({
    kind: "today",
    spaceId,
    url,
    activateInWindowId: context.windowId,
  });
};

/**
 * Semantic history in the command bar. The query goes to the
 * desktop's local index, which answers from FTS5, the int8 vectors and a time parse; nothing
 * leaves the machine.
 */
export const historyCommandProvider: CommandBarProvider = {
  id: "history",
  label: "History",
  timeoutMs: 400,
  search: async (context) => {
    const trimmed = context.query.trim();
    if (trimmed.length < 2) return [];
    const matches = await areaClient.invoke<ReadonlyArray<SemanticHistoryMatch>>(
      "history",
      "search",
      { query: trimmed, limit: MAX_RESULTS },
    );
    if (matches === null) return [];
    return matches.map((match, index): CommandBarProviderResult => ({
      id: `history-${match.url}-${String(index)}`,
      title: match.title === "" ? hostOf(match.url) : match.title,
      subtitle: `${hostOf(match.url)} · ${relative(match.visitedAt)}`,
      score: 1 - index / (MAX_RESULTS + 1),
      badge:
        match.via === "vector" ? "meaning" : match.via === "both" ? "meaning + words" : "words",
      run: () => openInWindow(context, match.url),
    }));
  },
};
