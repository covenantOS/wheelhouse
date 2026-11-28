import type { BrowserNavigationEntry, BrowserTabSleepState } from "@t3tools/contracts";
import { BROWSER_SLEEP_HISTORY_MAX_ENTRIES } from "@t3tools/contracts";

/**
 * The slice of `webContents.navigationHistory` sleep needs. Tests drive it with fakes instead
 * of a real Electron WebContents.
 */
export interface NavigationHistoryLike {
  getAllEntries(): ReadonlyArray<{
    readonly url: string;
    readonly title: string;
    readonly pageState?: string | undefined;
  }>;
  getActiveIndex(): number;
  restore(options: {
    readonly entries: ReadonlyArray<BrowserNavigationEntry>;
    readonly index?: number | undefined;
  }): unknown;
}

/**
 * Trim a captured back stack to `BROWSER_SLEEP_HISTORY_MAX_ENTRIES`, keeping the window of
 * entries around the active index. Oldest entries drop first, then newest.
 */
export const trimSleepEntries = (
  entries: ReadonlyArray<BrowserNavigationEntry>,
  index: number,
): { readonly entries: ReadonlyArray<BrowserNavigationEntry>; readonly index: number } => {
  if (entries.length <= BROWSER_SLEEP_HISTORY_MAX_ENTRIES) {
    return { entries, index: Math.max(0, Math.min(index, entries.length - 1)) };
  }
  // Keep as many entries before the index as possible, then after it.
  const max = BROWSER_SLEEP_HISTORY_MAX_ENTRIES;
  let start = Math.max(0, index - Math.floor(max / 2));
  if (entries.length - start < max) start = entries.length - max;
  const sliced = entries.slice(start, start + max);
  return { entries: sliced, index: index - start };
};

export const captureSleepState = (history: NavigationHistoryLike): BrowserTabSleepState | null => {
  const raw = history.getAllEntries();
  if (raw.length === 0) return null;
  const entries: BrowserNavigationEntry[] = raw.map((entry) => ({
    url: entry.url.slice(0, 8_192),
    title: entry.title.slice(0, 512),
    ...(entry.pageState !== undefined ? { pageState: entry.pageState } : {}),
  }));
  const trimmed = trimSleepEntries(entries, history.getActiveIndex());
  return { entries: [...trimmed.entries], index: trimmed.index };
};

/** Restore returns what it was given so callers (and tests) can compare before and after. */
export const restoreSleepState = (
  history: NavigationHistoryLike,
  state: BrowserTabSleepState,
): Promise<void> =>
  Promise.resolve(history.restore({ entries: [...state.entries], index: state.index })).then(
    () => undefined,
  );
