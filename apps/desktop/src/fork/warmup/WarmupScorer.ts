// @effect-diagnostics globalDate:off - warmup ranks against wall-clock time.
import type { BrowserItem, BrowserItemId, WarmupCandidate } from "@t3tools/contracts";

/** One row of `warmup_stats`: how often `toItemId` followed `fromItemId` in this hour. */
export interface SwitchStat {
  readonly fromItemId: string;
  readonly toItemId: string;
  readonly hourOfDay: number;
  readonly switches: number;
  readonly lastSwitchAt: string;
}

export interface WarmupSignals {
  readonly now: number;
  readonly activeItemId: BrowserItemId | null;
  /** The sidebar row the pointer has rested on for at least 120 ms. */
  readonly hoveredItemId: BrowserItemId | null;
  /** The command bar's top result, when the bar is open. */
  readonly commandBarTopItemId: BrowserItemId | null;
  readonly stats: ReadonlyArray<SwitchStat>;
}

const HOUR_MS = 60 * 60 * 1_000;

const WEIGHT = {
  recency: 0.35,
  timeOfDay: 0.25,
  hover: 0.2,
  commandBar: 0.15,
  switchHistory: 0.05,
} as const;

const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));

/**
 * Ranks the tabs most likely to be clicked next. Recency decays by
 * the hour; the time-of-day term is the switch history for this hour from the active tab; a hover
 * that has rested 120 ms and the command bar's top result are strong, short-lived signals. The
 * caller warms the top three.
 */
export const scoreCandidates = (
  items: ReadonlyArray<BrowserItem>,
  signals: WarmupSignals,
): ReadonlyArray<WarmupCandidate> => {
  const hour = new Date(signals.now).getHours();
  const byTo = new Map<string, number>();
  let maxSwitches = 0;
  for (const stat of signals.stats) {
    const total = (byTo.get(stat.toItemId) ?? 0) + stat.switches;
    byTo.set(stat.toItemId, total);
    if (total > maxSwitches) maxSwitches = total;
  }
  const hourFromActive = new Map<string, number>();
  let maxHour = 0;
  for (const stat of signals.stats) {
    if (stat.hourOfDay !== hour) continue;
    if (signals.activeItemId !== null && stat.fromItemId !== signals.activeItemId) continue;
    const total = (hourFromActive.get(stat.toItemId) ?? 0) + stat.switches;
    hourFromActive.set(stat.toItemId, total);
    if (total > maxHour) maxHour = total;
  }

  const scored: WarmupCandidate[] = [];
  for (const item of items) {
    if (item.archivedAt !== null) continue;
    if (item.id === signals.activeItemId) continue;
    if (item.kind !== "today" && item.kind !== "pinned") continue;

    const lastShown = item.lastShownAt === null ? null : Date.parse(item.lastShownAt);
    const hoursSince = lastShown === null ? 24 * 7 : (signals.now - lastShown) / HOUR_MS;
    const recency = clamp01(1 / (1 + Math.max(0, hoursSince) / 6));
    const timeOfDay = maxHour === 0 ? 0 : (hourFromActive.get(item.id) ?? 0) / maxHour;
    const hover = item.id === signals.hoveredItemId ? 1 : 0;
    const commandBar = item.id === signals.commandBarTopItemId ? 1 : 0;
    const switchHistory = maxSwitches === 0 ? 0 : (byTo.get(item.id) ?? 0) / maxSwitches;

    const score =
      recency * WEIGHT.recency +
      timeOfDay * WEIGHT.timeOfDay +
      hover * WEIGHT.hover +
      commandBar * WEIGHT.commandBar +
      switchHistory * WEIGHT.switchHistory;
    if (score <= 0) continue;

    const reason: WarmupCandidate["reason"] =
      hover === 1
        ? "hover"
        : commandBar === 1
          ? "command-bar"
          : timeOfDay > 0 && timeOfDay >= recency
            ? "time-of-day"
            : switchHistory > 0 && switchHistory >= recency
              ? "switch-history"
              : "recency";
    scored.push({ itemId: item.id, score, reason });
  }

  return scored.toSorted((left, right) => right.score - left.score);
};

/** The top `WARMUP_MAX_CANDIDATES` (3) that are worth mounting ahead of a click. */
export const topCandidates = (
  items: ReadonlyArray<BrowserItem>,
  signals: WarmupSignals,
  limit = 3,
): ReadonlyArray<WarmupCandidate> =>
  scoreCandidates(items, signals)
    .filter((candidate) => candidate.score >= 0.05)
    .slice(0, limit);
