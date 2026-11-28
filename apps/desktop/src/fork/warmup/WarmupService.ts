// @effect-diagnostics globalDate:off - warmup ranks against wall-clock time.
import type * as NodeSqlite from "node:sqlite";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { BrowserItemId, WarmupCandidate } from "@t3tools/contracts";

import { SlpBrowserStore } from "../browser/store/BrowserStore.ts";
import { SlpBrowserTabs } from "../browser/tabs/TabEngine.ts";
import { topCandidates, type SwitchStat } from "./WarmupScorer.ts";

export type WarmupDatabase = Pick<NodeSqlite.DatabaseSync, "exec" | "prepare">;

export class WarmupError extends Schema.TaggedError<WarmupError>()("WarmupError", {
  operation: Schema.String,
  message: Schema.String,
}) {}

const ENSURE = `
CREATE TABLE IF NOT EXISTS warmup_stats (
  fromItemId TEXT NOT NULL,
  toItemId TEXT NOT NULL,
  hourOfDay INTEGER NOT NULL,
  switches INTEGER NOT NULL DEFAULT 0,
  lastSwitchAt TEXT NOT NULL,
  PRIMARY KEY (fromItemId, toItemId, hourOfDay)
);
`;

/** How long a hover must rest before it counts as a signal. */
export const HOVER_DWELL_MS = 120;

export class WarmupStats {
  private readonly db: WarmupDatabase;

  constructor(db: WarmupDatabase) {
    this.db = db;
    db.exec(ENSURE);
  }

  recordSwitch(fromItemId: BrowserItemId | null, toItemId: BrowserItemId, at: Date): void {
    const hour = at.getHours();
    this.db
      .prepare(
        `INSERT INTO warmup_stats (fromItemId, toItemId, hourOfDay, switches, lastSwitchAt)
         VALUES (?, ?, ?, 1, ?)
         ON CONFLICT(fromItemId, toItemId, hourOfDay) DO UPDATE SET
           switches = switches + 1, lastSwitchAt = excluded.lastSwitchAt`,
      )
      .run(fromItemId ?? "", toItemId, hour, at.toISOString());
  }

  all(): ReadonlyArray<SwitchStat> {
    return this.db
      .prepare("SELECT fromItemId, toItemId, hourOfDay, switches, lastSwitchAt FROM warmup_stats")
      .all() as unknown as ReadonlyArray<SwitchStat>;
  }
}

export interface WarmupServiceOptions {
  readonly store: SlpBrowserStore["Service"];
  readonly tabs: SlpBrowserTabs["Service"];
  readonly stats: WarmupStats;
  readonly now?: () => Date;
}

/**
 * Predictive warmup. The top three candidates get their guest
 * mounted offscreen through the tab engine's own `wakeItem`, so the history restore and the
 * webview mount happen before the click; the click then only flips which surface is visible.
 */
export class WarmupService {
  private hovered: { readonly itemId: BrowserItemId; readonly at: number } | null = null;
  private commandBarTop: BrowserItemId | null = null;
  private activeItemId: BrowserItemId | null = null;
  private warmed = new Set<string>();

  private readonly options: WarmupServiceOptions;

  constructor(options: WarmupServiceOptions) {
    this.options = options;
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  noteActive(itemId: BrowserItemId | null): void {
    this.activeItemId = itemId;
  }

  /** A sidebar row the pointer rested on; the dwell is checked when the score is computed. */
  noteHover(itemId: BrowserItemId | null): void {
    this.hovered = itemId === null ? null : { itemId, at: this.now().getTime() };
  }

  noteCommandBarTop(itemId: BrowserItemId | null): void {
    this.commandBarTop = itemId;
  }

  noteSwitch(toItemId: BrowserItemId): void {
    this.options.stats.recordSwitch(this.activeItemId, toItemId, this.now());
    this.activeItemId = toItemId;
    this.warmed.delete(toItemId);
  }

  candidates(): Effect.Effect<ReadonlyArray<WarmupCandidate>, WarmupError> {
    const self = this;
    return Effect.gen(function* () {
      const snapshot = yield* self.options.store
        .snapshot()
        .pipe(
          Effect.mapError(
            (cause) => new WarmupError({ operation: "candidates", message: String(cause) }),
          ),
        );
      const now = self.now().getTime();
      const hovered =
        self.hovered !== null && now - self.hovered.at >= HOVER_DWELL_MS
          ? self.hovered.itemId
          : null;
      return topCandidates(snapshot.items, {
        now,
        activeItemId: self.activeItemId,
        hoveredItemId: hovered,
        commandBarTopItemId: self.commandBarTop,
        stats: self.options.stats.all(),
      });
    }).pipe(Effect.withSpan("WarmupService.candidates"));
  }

  /** Mounts the top candidates offscreen. Already-live tabs cost nothing and are skipped. */
  warm(): Effect.Effect<ReadonlyArray<BrowserItemId>, WarmupError> {
    const self = this;
    return Effect.gen(function* () {
      const candidates = yield* self.candidates();
      const warmed: BrowserItemId[] = [];
      for (const candidate of candidates) {
        if (self.options.tabs.isLive(candidate.itemId)) continue;
        if (self.warmed.has(candidate.itemId)) continue;
        yield* self.options.tabs.wakeItem(candidate.itemId).pipe(
          Effect.mapError(
            (cause) => new WarmupError({ operation: "warm", message: String(cause) }),
          ),
          Effect.ignore,
        );
        self.warmed.add(candidate.itemId);
        warmed.push(candidate.itemId);
      }
      return warmed;
    }).pipe(Effect.withSpan("WarmupService.warm"));
  }

  /** Drops a warm guest that was never clicked, so warmup never grows the live set. */
  release(itemId: BrowserItemId): Effect.Effect<void> {
    if (!this.warmed.delete(itemId)) return Effect.void;
    return this.options.tabs.sleepItem(itemId, "manual").pipe(Effect.ignore);
  }
}
