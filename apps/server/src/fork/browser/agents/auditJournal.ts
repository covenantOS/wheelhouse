import type { AgentAuditEntry, AgentAuditHealth, AgentGrant } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import type { AgentStore, AppendedAudit, AuditDraft } from "./AgentStore.ts";
import { auditBucket } from "./AgentStore.ts";
import { AuditFallbackError, type AuditFallback, type FallbackLine } from "./AuditFallback.ts";

/** How long a user action (Stop, Take over) waits on the database before it records into the fallback instead. */
export const CONTROL_WRITE_DEADLINE_MS = 150;
/** How long Stop or Take over waits on the fallback file before the line stays in memory and retries. */
export const FALLBACK_WRITE_DEADLINE_MS = 250;
/** A recovery pass that waits longer than this on the disk gives up and runs again on the next tick. */
const RECOVERY_STEP_DEADLINE_MS = 10_000;
/** The last recovery pass and the clean-exit record at an orderly exit each wait this long at most. */
const SHUTDOWN_DEADLINE_MS = 2_000;
/** How long an agent's write may take before audit logging counts as down and agents are refused. */
const AGENT_WRITE_TIMEOUT_MS = 10_000;
/** The internal recovery check; nothing an agent sends can run it. */
export const RECOVERY_INTERVAL_MS = 5_000;
/** While the database is down, refusals with the same key share one fallback line per interval. */
export const OUTAGE_REFUSAL_FLUSH_MS = 1_000;
const OUTAGE_REFUSAL_KEYS = 32;

export class JournalError extends Schema.TaggedError<JournalError>()("JournalError", {
  reason: Schema.Literals(["unavailable", "capacity"]),
}) {}

export interface AuditJournal {
  readonly health: () => AgentAuditHealth;
  readonly healthy: () => boolean;
  /**
   * An agent-path row that must be durable before the agent goes on: write-ahead intents, lend
   * prompts and handoffs. Fails closed while logging is down; never uses the fallback.
   */
  readonly recordAgent: (draft: AuditDraft) => Effect.Effect<void, JournalError>;
  /**
   * The outcome of an operation already dispatched, or a user action. Durable in the database
   * or, past the deadline or on failure, in the fallback, before it returns. Fails only when
   * both refused it; the line is then kept for the recovery check.
   */
  readonly recordDurable: (lines: ReadonlyArray<FallbackLine>) => Effect.Effect<void, JournalError>;
  /** A client-generated refusal: aggregated, never in the action budget, durable before the caller hears back. */
  readonly recordRefusal: (draft: AuditDraft) => Effect.Effect<void, JournalError>;
  /** Merges the fallback and, if logging was down, writes the recovery row. */
  readonly recover: Effect.Effect<boolean>;
  /** Clears the unknown-outcome and corrupt-record counts Will acknowledged by clearing the log. */
  readonly resetUnknownOutcomes: () => void;
  /**
   * Runs a startup step now. A failing step holds logging unhealthy (agents are refused) and
   * runs again on every recovery tick until it succeeds.
   */
  readonly hold: <E>(step: Effect.Effect<void, E>) => Effect.Effect<void>;
  /** Records that this process exited in order, only when nothing is left unsaved. */
  readonly shutdown: <E>(markClean: Effect.Effect<void, E>) => Effect.Effect<void>;
  /** Corrupt fallback records the startup merge found; a lost Stop could be among them. */
  readonly startupCorruptRecords: () => number;
  /** Fallback batches set aside for corruption, kept on disk across runs. */
  readonly startupQuarantined: Effect.Effect<ReadonlyArray<string>, AuditFallbackError>;
}

interface OutageRefusal {
  draft: AuditDraft;
  count: number;
  readonly waiters: Array<Deferred.Deferred<void, JournalError>>;
}

const outageKey = (draft: AuditDraft) =>
  JSON.stringify([
    draft.operation,
    draft.result,
    draft.toolName,
    draft.reason,
    draft.clientId,
    draft.threadId,
    draft.environmentId,
    draft.principalLabel,
  ]);

export const makeAuditJournal = Effect.fn("AuditJournal.make")(function* (input: {
  readonly store: AgentStore["Service"];
  readonly fallback: AuditFallback["Service"];
  readonly scope: Scope.Scope;
  readonly newKey: () => string;
  readonly publishEntry: (entry: AgentAuditEntry) => Effect.Effect<void>;
  readonly healthChanged: Effect.Effect<void>;
}) {
  const { store, fallback, scope, newKey, publishEntry, healthChanged } = input;
  let healthy = true;
  let failedAt: string | null = null;
  let unknownOutcomes = 0;
  let fallbackPending = false;
  let corruptRecords = 0;
  let startupCorrupt = 0;
  const stranded: FallbackLine[] = [];
  const holds: Array<Effect.Effect<void, AuditFallbackError>> = [];
  const outage = new Map<string, OutageRefusal>();
  let flushScheduled = false;
  let lastFlushAt = Number.NEGATIVE_INFINITY;

  const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

  const markUnhealthy = Effect.suspend(() => {
    if (!healthy) return Effect.void;
    return Effect.gen(function* () {
      healthy = false;
      failedAt = iso(yield* Clock.currentTimeMillis);
      yield* healthChanged;
    });
  });

  const markHealthy = Effect.suspend(() => {
    if (healthy) return Effect.void;
    return Effect.gen(function* () {
      healthy = true;
      failedAt = null;
      yield* healthChanged;
    });
  });

  const announce = (appended: AppendedAudit) =>
    appended.aggregated || appended.duplicate || appended.entry.result === "pending"
      ? Effect.void
      : publishEntry(appended.entry);

  const mergeAll = Effect.gen(function* () {
    const batches = yield* fallback.takeBatches;
    for (const batch of batches) {
      if (batch.corrupt > 0) yield* store.clearCleanMarker;
      yield* store.merge(batch.lines);
      if (batch.corrupt > 0) {
        corruptRecords += batch.corrupt;
        yield* Effect.logError("Wheelhouse found corrupt records in the audit fallback", {
          batch: batch.id,
          corrupt: batch.corrupt,
        });
      }
      yield* fallback.discard(batch.id);
    }
    fallbackPending = false;
    if (stranded.length === 0) yield* store.pruneMergedKeys;
  });

  const startup = Effect.gen(function* () {
    yield* mergeAll;
    startupCorrupt = corruptRecords;
    unknownOutcomes = yield* store.reconcilePending;
  });
  const started = yield* Effect.exit(
    startup.pipe(
      Effect.timeoutOption(Duration.millis(RECOVERY_STEP_DEADLINE_MS)),
      Effect.flatMap((done) =>
        Effect.fromOption(done, () => new AuditFallbackError({ cause: "startup timed out" })),
      ),
    ),
  );
  if (Exit.isFailure(started)) {
    yield* Effect.logError("Wheelhouse could not reconcile the agent audit log at startup", {
      cause: Cause.pretty(started.cause),
    });
    yield* markUnhealthy;
  }

  const recordAgent: AuditJournal["recordAgent"] = (draft) =>
    Effect.suspend(() => {
      if (!healthy) return Effect.fail(new JournalError({ reason: "unavailable" }));
      return store.writeAudit(draft).pipe(
        Effect.timeoutOption(Duration.millis(AGENT_WRITE_TIMEOUT_MS)),
        Effect.flatMap((written) =>
          Option.isSome(written)
            ? announce(written.value)
            : markUnhealthy.pipe(
                Effect.andThen(Effect.fail(new JournalError({ reason: "unavailable" }))),
              ),
        ),
        Effect.catch((cause) =>
          cause._tag === "JournalError"
            ? Effect.fail(cause)
            : cause._tag === "AuditCapacityError"
              ? Effect.fail(new JournalError({ reason: "capacity" }))
              : markUnhealthy.pipe(
                  Effect.andThen(Effect.fail(new JournalError({ reason: "unavailable" }))),
                ),
        ),
      );
    });

  const strand = (lines: ReadonlyArray<FallbackLine>) => {
    for (const line of lines) {
      if (line._tag === "Grant") {
        for (let index = stranded.length - 1; index >= 0; index -= 1) {
          const held = stranded[index]!;
          if (
            held._tag === "Grant" &&
            held.grant.clientId === line.grant.clientId &&
            held.revision <= line.revision
          )
            stranded.splice(index, 1);
        }
      }
      stranded.push(line);
    }
  };

  const unsavedStops = () => {
    const latest = new Map<string, Extract<FallbackLine, { _tag: "Grant" }>>();
    for (const line of stranded) {
      if (line._tag !== "Grant") continue;
      const held = latest.get(line.grant.clientId);
      if (held === undefined || held.revision < line.revision)
        latest.set(line.grant.clientId, line);
    }
    return [...latest.values()].filter((line) => line.grant.state !== "active").length;
  };

  const withinDeadline = <A, E>(write: Effect.Effect<A, E>, milliseconds: number) =>
    write.pipe(
      Effect.timeoutOption(Duration.millis(milliseconds)),
      Effect.flatMap((done) =>
        Effect.fromOption(done, () => new AuditFallbackError({ cause: "the fallback timed out" })),
      ),
    );

  const toFallback = (lines: ReadonlyArray<FallbackLine>) =>
    withinDeadline(fallback.append(lines), FALLBACK_WRITE_DEADLINE_MS).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          fallbackPending = true;
        }),
      ),
      Effect.catch((cause) =>
        Effect.gen(function* () {
          strand(lines);
          yield* Effect.logError("Wheelhouse could not write the audit fallback", { cause });
          yield* markUnhealthy;
          return yield* new JournalError({ reason: "unavailable" });
        }),
      ),
    );

  const intoStore = (lines: ReadonlyArray<FallbackLine>) =>
    store.merge(lines).pipe(
      Effect.tap((appended) => Effect.forEach(appended, announce, { discard: true })),
      Effect.asVoid,
    );

  const recordDurable: AuditJournal["recordDurable"] = Effect.fn("AuditJournal.recordDurable")(
    function* (lines) {
      if (lines.length === 0) return;
      if (!healthy) return yield* toFallback(lines);
      const write = yield* Effect.forkIn(
        intoStore(lines).pipe(Effect.tapError(() => markUnhealthy)),
        scope,
      );
      const settled = yield* Fiber.await(write).pipe(
        Effect.timeoutOption(Duration.millis(CONTROL_WRITE_DEADLINE_MS)),
      );
      if (Option.isSome(settled) && Exit.isSuccess(settled.value)) return;
      yield* toFallback(lines);
    },
  );

  const flushOutage: Effect.Effect<void> = Effect.gen(function* () {
    flushScheduled = false;
    lastFlushAt = yield* Clock.currentTimeMillis;
    const pending = [...outage.values()];
    outage.clear();
    if (pending.length === 0) return;
    const lines: FallbackLine[] = pending.map((entry) => ({
      _tag: "Refusals",
      key: newKey(),
      draft: entry.draft,
      count: entry.count,
    }));
    const written = yield* Effect.exit(toFallback(lines));
    for (const entry of pending)
      for (const waiter of entry.waiters) Deferred.doneUnsafe(waiter, written);
  });

  const scheduleFlush = Effect.gen(function* () {
    if (flushScheduled) return;
    flushScheduled = true;
    const now = yield* Clock.currentTimeMillis;
    const wait = Math.max(0, lastFlushAt + OUTAGE_REFUSAL_FLUSH_MS - now);
    if (wait === 0) return yield* flushOutage;
    yield* Effect.forkIn(
      Effect.sleep(Duration.millis(wait)).pipe(Effect.andThen(flushOutage)),
      scope,
    );
  });

  const recordOutageRefusal = Effect.fn("AuditJournal.recordOutageRefusal")(function* (
    draft: AuditDraft,
  ) {
    let key = outageKey(draft);
    let entryDraft = draft;
    if (!outage.has(key) && outage.size >= OUTAGE_REFUSAL_KEYS) {
      entryDraft = {
        ...draft,
        toolName: null,
        clientId: null,
        threadId: null,
        environmentId: null,
        itemId: null,
        origin: null,
        principalLabel: "Outside agent",
      };
      key = "overflow";
    }
    const entry = outage.get(key) ?? { draft: entryDraft, count: 0, waiters: [] };
    entry.draft = { ...entry.draft, at: draft.at };
    entry.count += 1;
    const waiter = Deferred.makeUnsafe<void, JournalError>();
    entry.waiters.push(waiter);
    outage.set(key, entry);
    yield* scheduleFlush;
    return yield* Deferred.await(waiter);
  });

  const recordRefusal: AuditJournal["recordRefusal"] = Effect.fn("AuditJournal.recordRefusal")(
    function* (draft) {
      if (auditBucket(draft) !== "refusal") return yield* recordAgent(draft);
      if (healthy) {
        const written = yield* store
          .writeAudit(draft)
          .pipe(
            Effect.timeoutOption(Duration.millis(AGENT_WRITE_TIMEOUT_MS)),
            Effect.option,
            Effect.map(Option.flatten),
          );
        if (Option.isSome(written)) return yield* announce(written.value);
        yield* markUnhealthy;
      }
      return yield* recordOutageRefusal(draft);
    },
  );

  const flushStranded = Effect.gen(function* () {
    if (stranded.length === 0) return;
    const lines = stranded.splice(0, stranded.length);
    const restore = Effect.sync(() => strand(lines));
    const viaFallback = fallback.append(lines).pipe(
      Effect.map(() => {
        fallbackPending = true;
      }),
    );
    yield* viaFallback.pipe(
      Effect.catch(() => intoStore(lines)),
      Effect.tapError(() => restore),
    );
  });

  const recover: AuditJournal["recover"] = Effect.gen(function* () {
    if (healthy && !fallbackPending && stranded.length === 0 && holds.length === 0) return true;
    const exit = yield* Effect.exit(
      Effect.gen(function* () {
        while (holds.length > 0) {
          yield* holds[0]!;
          holds.shift();
        }
        yield* flushStranded;
        yield* mergeAll;
        if (!healthy)
          yield* store
            .writeAudit({
              key: newKey(),
              at: iso(yield* Clock.currentTimeMillis),
              operation: "audit-recovery",
              toolName: null,
              result: "ok",
              reason: "recovered",
              principalLabel: "You",
              environmentId: null,
              threadId: null,
              clientId: null,
              itemId: null,
              origin: null,
            })
            .pipe(Effect.flatMap(announce));
      }).pipe(
        Effect.timeoutOption(Duration.millis(RECOVERY_STEP_DEADLINE_MS)),
        Effect.flatMap((done) =>
          Effect.fromOption(done, () => new AuditFallbackError({ cause: "recovery timed out" })),
        ),
      ),
    );
    if (Exit.isFailure(exit)) return false;
    yield* markHealthy;
    return true;
  });

  yield* Effect.forkIn(
    Effect.sleep(Duration.millis(RECOVERY_INTERVAL_MS)).pipe(
      Effect.andThen(recover),
      Effect.forever,
    ),
    scope,
  );

  const hold: AuditJournal["hold"] = (step) =>
    Effect.exit(step).pipe(
      Effect.flatMap((exit) =>
        Exit.isSuccess(exit)
          ? Effect.void
          : Effect.logError("Wheelhouse could not finish a startup step; agents stay refused", {
              cause: Cause.pretty(exit.cause),
            }).pipe(
              Effect.andThen(
                Effect.sync(() =>
                  holds.push(
                    step.pipe(Effect.mapError((cause) => new AuditFallbackError({ cause }))),
                  ),
                ),
              ),
              Effect.andThen(markUnhealthy),
            ),
      ),
    );

  const shutdown: AuditJournal["shutdown"] = (markClean) =>
    recover.pipe(
      Effect.timeoutOption(Duration.millis(SHUTDOWN_DEADLINE_MS)),
      Effect.flatMap((recovered) =>
        Option.isSome(recovered) &&
        recovered.value &&
        healthy &&
        !fallbackPending &&
        stranded.length === 0 &&
        holds.length === 0
          ? markClean.pipe(Effect.timeoutOption(Duration.millis(SHUTDOWN_DEADLINE_MS)))
          : Effect.void,
      ),
      Effect.ignore,
    );

  return {
    health: () => {
      const unsaved = unsavedStops();
      return {
        healthy,
        failedAt,
        ...(unknownOutcomes === 0 ? {} : { unknownOutcomes }),
        ...(unsaved === 0 ? {} : { unsavedStops: unsaved }),
        ...(corruptRecords === 0 ? {} : { corruptFallbackRecords: corruptRecords }),
      };
    },
    healthy: () => healthy,
    recordAgent,
    recordDurable,
    recordRefusal,
    recover,
    resetUnknownOutcomes: () => {
      unknownOutcomes = 0;
      corruptRecords = 0;
    },
    hold,
    shutdown,
    startupCorruptRecords: () => startupCorrupt,
    startupQuarantined: fallback.quarantined,
  } satisfies AuditJournal;
});

export const grantLine = (key: string, grant: AgentGrant, revision: number): FallbackLine => ({
  _tag: "Grant",
  key,
  grant,
  revision,
});

export const auditLine = (draft: AuditDraft): FallbackLine => ({
  _tag: "Audit",
  key: draft.key,
  draft,
});
