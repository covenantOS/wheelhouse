import type {
  AgentRunId,
  BrowserItemId,
  BrowserTabSleepState,
  RunCheckpoint,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import {
  resumeDecision,
  type DurableCheckpoint,
  type ResumeDecision,
} from "../../../../../packages/agent-runtime/src/durableRun.ts";
import { restoreSleepState, type NavigationHistoryLike } from "../browser/tabs/SleepWake.ts";
import { SlpBrowserDatabase, type SlpBrowserConnection } from "../browser/store/BrowserStore.ts";

const AGENT_ITEMS_SQL = `CREATE TABLE IF NOT EXISTS agent_items (
  itemId TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  runId TEXT NOT NULL,
  leaseOwner TEXT,
  navigation TEXT NOT NULL DEFAULT '[]',
  checkpoint TEXT,
  updatedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_items_run ON agent_items(runId);`;

export class DurableTabsError extends Schema.TaggedError<DurableTabsError>()("DurableTabsError", {
  operation: Schema.String,
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

export interface DurableTabRecord {
  readonly itemId: BrowserItemId;
  readonly runId: AgentRunId;
  readonly leaseOwner: string | null;
  readonly checkpoint: DurableCheckpoint | null;
  readonly updatedAt: string;
}

export class DurableTabs extends Context.Service<
  DurableTabs,
  {
    readonly attach: (
      itemId: BrowserItemId,
      runId: AgentRunId,
      leaseOwner?: string,
    ) => Effect.Effect<void, DurableTabsError>;
    readonly saveCheckpoint: (
      itemId: BrowserItemId,
      checkpoint: RunCheckpoint,
      navigation: BrowserTabSleepState | null,
    ) => Effect.Effect<void, DurableTabsError>;
    readonly kill: (
      itemId: BrowserItemId,
      navigation: BrowserTabSleepState | null,
    ) => Effect.Effect<void, DurableTabsError>;
    readonly load: (runId: AgentRunId) => Effect.Effect<DurableTabRecord | null, DurableTabsError>;
    readonly list: Effect.Effect<ReadonlyArray<DurableTabRecord>, DurableTabsError>;
    readonly resume: (
      runId: AgentRunId,
      history: NavigationHistoryLike,
      verifyLastPostcondition: () => Promise<boolean>,
      totalSteps?: number,
    ) => Effect.Effect<ResumeDecision, DurableTabsError>;
    readonly detach: (itemId: BrowserItemId) => Effect.Effect<void, DurableTabsError>;
  }
>()("@t3tools/desktop/fork/durableTabs/DurableTabs") {}

const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

interface AgentItemRow {
  readonly itemId: string;
  readonly runId: string;
  readonly leaseOwner: string | null;
  readonly navigation: string;
  readonly checkpoint: string | null;
  readonly updatedAt: string;
}

const rowOf = (row: AgentItemRow): DurableTabRecord => {
  const checkpoint = row.checkpoint ? (JSON.parse(row.checkpoint) as RunCheckpoint) : null;
  const navigation = JSON.parse(row.navigation) as BrowserTabSleepState | null;
  return {
    itemId: row.itemId as BrowserItemId,
    runId: row.runId as AgentRunId,
    leaseOwner: row.leaseOwner,
    checkpoint: checkpoint ? { ...checkpoint, navigation, leaseOwner: row.leaseOwner ?? "" } : null,
    updatedAt: row.updatedAt,
  };
};

export const make = (database: SlpBrowserConnection) => {
  const attempt = <A>(operation: string, run: () => A) =>
    Effect.try({
      try: run,
      catch: (cause) => new DurableTabsError({ operation, message: String(cause), cause }),
    });
  const attemptPromise = <A>(operation: string, run: () => Promise<A>) =>
    Effect.tryPromise({
      try: run,
      catch: (cause) => new DurableTabsError({ operation, message: String(cause), cause }),
    });
  return Effect.gen(function* () {
    yield* attempt("migrate", () => database.exec(AGENT_ITEMS_SQL));
    const one = (runId: AgentRunId) =>
      attempt("load", () => {
        const row = database.prepare("SELECT * FROM agent_items WHERE runId = ?").get(runId) as
          | AgentItemRow
          | undefined;
        return row ? rowOf(row) : null;
      });
    return DurableTabs.of({
      attach: Effect.fn("DurableTabs.attach")(function* (itemId, runId, leaseOwner = "") {
        const at = iso(yield* Clock.currentTimeMillis);
        yield* attempt("attach", () => {
          const item = database.prepare("SELECT kind FROM items WHERE id = ?").get(itemId) as
            | { readonly kind?: string }
            | undefined;
          if (item?.kind !== "agent") throw new Error("Durable runs require an agent tab.");
          database
            .prepare(`INSERT INTO agent_items (itemId, runId, leaseOwner, navigation, checkpoint, updatedAt)
            VALUES (?, ?, ?, 'null', NULL, ?)
            ON CONFLICT(itemId) DO UPDATE SET runId=excluded.runId, leaseOwner=excluded.leaseOwner, updatedAt=excluded.updatedAt`)
            .run(itemId, runId, leaseOwner, at);
        });
      }),
      saveCheckpoint: Effect.fn("DurableTabs.saveCheckpoint")(
        function* (itemId, checkpoint, navigation) {
          const at = iso(yield* Clock.currentTimeMillis);
          yield* attempt("checkpoint", () => {
            const row = database
              .prepare("SELECT leaseOwner FROM agent_items WHERE itemId = ?")
              .get(itemId) as { readonly leaseOwner?: string } | undefined;
            if (!row) throw new Error("Attach the durable agent tab before checkpointing.");
            const durable: DurableCheckpoint = {
              ...checkpoint,
              navigation,
              leaseOwner: row.leaseOwner ?? "",
            };
            const result = database
              .prepare(
                "UPDATE agent_items SET checkpoint=?, navigation=?, updatedAt=? WHERE itemId=?",
              )
              .run(JSON.stringify(durable), JSON.stringify(navigation), at, itemId);
            if (result.changes === 0) throw new Error("Durable agent tab is missing.");
          });
        },
      ),
      kill: Effect.fn("DurableTabs.kill")(function* (itemId, navigation) {
        const at = iso(yield* Clock.currentTimeMillis);
        yield* attempt("kill", () => {
          const row = database
            .prepare("SELECT checkpoint, leaseOwner FROM agent_items WHERE itemId = ?")
            .get(itemId) as
            | { readonly checkpoint?: string | null; readonly leaseOwner?: string }
            | undefined;
          if (!row) throw new Error("Durable agent tab is missing.");
          const previous = row.checkpoint ? (JSON.parse(row.checkpoint) as RunCheckpoint) : null;
          const durable: DurableCheckpoint | null = previous
            ? { ...previous, navigation, leaseOwner: row.leaseOwner ?? "", savedAt: at }
            : null;
          database
            .prepare(
              "UPDATE agent_items SET checkpoint=?, navigation=?, updatedAt=? WHERE itemId=?",
            )
            .run(durable ? JSON.stringify(durable) : null, JSON.stringify(navigation), at, itemId);
        });
      }),
      load: one,
      list: attempt("list", () => {
        const rows = database
          .prepare("SELECT * FROM agent_items ORDER BY updatedAt DESC")
          .all() as unknown as AgentItemRow[];
        return rows.map(rowOf);
      }),
      resume: Effect.fn("DurableTabs.resume")(
        function* (runId, history, verifyLastPostcondition, totalSteps) {
          const row = yield* one(runId);
          const checkpoint = row?.checkpoint;
          if (!checkpoint) {
            return yield* new DurableTabsError({
              operation: "resume",
              message: "No checkpoint exists for this run.",
              cause: null,
            });
          }
          const decision = yield* Effect.tryPromise({
            try: () => resumeDecision(checkpoint, verifyLastPostcondition, totalSteps),
            catch: (cause) =>
              new DurableTabsError({ operation: "verify", message: String(cause), cause }),
          });
          if (decision._tag === "Changed") return decision;
          if (checkpoint.navigation) {
            const navigation = checkpoint.navigation;
            yield* attemptPromise("restore", () => restoreSleepState(history, navigation));
          }
          return decision;
        },
      ),
      detach: Effect.fn("DurableTabs.detach")((itemId) =>
        attempt("detach", () => {
          database.prepare("DELETE FROM agent_items WHERE itemId = ?").run(itemId);
        }),
      ),
    });
  });
};

export const layer = Layer.effect(
  DurableTabs,
  Effect.gen(function* () {
    const { connection } = yield* SlpBrowserDatabase;
    return yield* make(connection);
  }),
);
