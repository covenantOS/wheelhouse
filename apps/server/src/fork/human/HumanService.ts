/**
 * The human API: `human_ask` and the answers to it.
 *
 * An ask is a question for Will from an agent. It carries a default and a timeout, so nothing
 * blocks forever: when the timeout runs out the default is the answer and the agent moves on.
 * The ask lands on the device he touched last and moves to the phone after 60 s.
 */
import {
  HUMAN_ASK_MAX_TIMEOUT_MS,
  HumanAskId,
  type AgentKey,
  type AgentRunId,
  type HumanAnswer,
  type HumanAsk,
  type HumanAskKind,
  type HumanAskUrgency,
  type HumanDevice,
  type JsonValue,
  type RiskClass,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Stream from "effect/Stream";
import type { SqlError } from "effect/sql/SqlError";

import { areaDatabasePath } from "../areaDatabase.ts";
import { AgentControl } from "../browser/agents/AgentControl.ts";
import {
  defaultFor,
  escalationAtMs,
  escalationDelayMs,
  routeAsk,
  type HumanDeviceKind,
  type PresenceEntry,
  type RoutingDecision,
} from "./routing.ts";
import { openHumanStore, type HumanStore, type StoredAsk } from "./store.ts";

const iso = (milliseconds: number) => DateTime.formatIso(DateTime.makeUnsafe(milliseconds));
const randomId = () => SecureRandom.uuidV4Unsafe().replaceAll("-", "");

/** Ten minutes, the window in which a pre-answered question can still be undone. */
const PRE_ANSWER_UNDO_MS = 10 * 60_000;

export class HumanAskError extends Schema.TaggedError<
  HumanAskError,
  { readonly brand: unique symbol }
>()("HumanAskError", { message: Schema.String }) {}

const askError = (message: string) => new HumanAskError({ message });

export interface AskInput {
  readonly question: string;
  readonly kind: HumanAskKind;
  /** Omitted means the kind's own default, so a timeout always has an answer. */
  readonly default?: JsonValue | undefined;
  readonly timeoutMs: number;
  readonly urgency: HumanAskUrgency;
  readonly agent: AgentKey;
  readonly runId?: AgentRunId | null | undefined;
  readonly origin?: string | null | undefined;
  readonly tabId?: string | null | undefined;
  /** The T3 thread the asking agent runs in; the phone stops it through this. */
  readonly threadId?: string | null | undefined;
  /** Read-class asks may be pre-answered from a stored answer. */
  readonly risk?: RiskClass | undefined;
  /** Let a stored "always for this site" answer come back without waiting. */
  readonly allowPreAnswer?: boolean | undefined;
  /** The tabs, elements or files Will can pick from, for the pick kinds. */
  readonly picks?: HumanAsk["picks"] | null | undefined;
}

export type HumanEvent =
  | { readonly _tag: "Asked"; readonly ask: HumanAsk; readonly decision: RoutingDecision }
  | { readonly _tag: "Escalated"; readonly askId: HumanAskId; readonly device: HumanDeviceKind }
  | { readonly _tag: "Settled"; readonly askId: HumanAskId; readonly answer: HumanAnswer }
  | {
      readonly _tag: "Presence";
      readonly device: HumanDeviceKind;
      readonly lastInputAt: number;
    };

/** An ask as the inbox shows it: the question, where it went and when it gives up. */
export interface PendingAsk {
  readonly ask: HumanAsk;
  readonly device: HumanDeviceKind;
  readonly escalated: boolean;
  readonly escalatesAt: string;
  readonly expiresAt: string;
  readonly threadId: string | null;
  readonly runId: string | null;
}

/** A settled ask with the answer it carries, so the phone can show the receipt. */
export interface HumanReceipt {
  readonly ask: HumanAsk;
  readonly status: "answered" | "timed_out" | "stopped";
  readonly answeredAt: string | null;
  readonly answer: HumanAnswer | null;
}

export interface StopRunInput {
  readonly runId?: string | null | undefined;
  readonly threadId?: string | null | undefined;
  readonly leaseId?: string | null | undefined;
  readonly all?: boolean | undefined;
}

export interface StopRunOutcome {
  readonly stopped: number;
  readonly threads: number;
}

export interface HumanServiceShape {
  readonly ask: (input: AskInput) => Effect.Effect<HumanAnswer, HumanAskError | SqlError>;
  readonly pending: () => Effect.Effect<ReadonlyArray<PendingAsk>, SqlError>;
  readonly receipts: () => Effect.Effect<ReadonlyArray<HumanReceipt>, SqlError>;
  readonly answer: (answer: HumanAnswer) => Effect.Effect<void, HumanAskError | SqlError>;
  readonly notePresence: (
    device: HumanDeviceKind,
    at?: number | undefined,
  ) => Effect.Effect<void, SqlError>;
  readonly presence: () => Effect.Effect<ReadonlyArray<PresenceEntry>, SqlError>;
  readonly route: (askId: HumanAskId) => Effect.Effect<RoutingDecision | null, SqlError>;
  /**
   * Stops a run from the phone: the agent's thread ends and every open ask of that run settles.
   */
  readonly stopRun: (input: StopRunInput) => Effect.Effect<StopRunOutcome, SqlError>;
  /** Every open ask, on every device, ends as stopped. Runs on each Stop all (AgentControl hook). */
  readonly stopAllAsks: Effect.Effect<void, SqlError>;
  readonly remember: (input: {
    readonly scope: "site" | "agent";
    readonly origin?: string | null | undefined;
    readonly agent?: AgentKey | undefined;
    readonly kind: string;
    readonly value: JsonValue;
  }) => Effect.Effect<void, SqlError>;
  readonly remembered: (input: {
    readonly scope: "site" | "agent";
    readonly origin?: string | null | undefined;
    readonly agent?: AgentKey | undefined;
  }) => Effect.Effect<ReadonlyArray<{ readonly kind: string; readonly value: unknown }>, SqlError>;
  readonly events: Stream.Stream<HumanEvent>;
  readonly store: HumanStore;
}

export class HumanService extends Context.Service<HumanService, HumanServiceShape>()(
  "t3/fork/human/HumanService",
) {}

interface OpenAsk {
  readonly ask: HumanAsk;
  readonly deferred: Deferred.Deferred<HumanAnswer>;
  device: HumanDeviceKind;
  escalated: boolean;
  readonly threadId: string | null;
  readonly runId: string | null;
}

const siteScope = (origin: string | null | undefined): string => `site:${origin ?? "*"}`;
const agentScope = (agent: AgentKey | null | undefined): string => `agent:${agent ?? "*"}`;

const make = Effect.gen(function* () {
  const store = yield* openHumanStore(yield* areaDatabasePath("human"));
  const control = yield* AgentControl;
  const events = yield* PubSub.unbounded<HumanEvent>();
  const scope = yield* Effect.scope;
  const open = new Map<HumanAskId, OpenAsk>();

  // An ask that was waiting when the server stopped cannot be answered any more, so it takes its
  // default and leaves the inbox.
  for (const stored of yield* store.asks(["pending"])) {
    const answer: HumanAnswer = {
      askId: stored.ask.id,
      answeredOn: "timeout",
      value: stored.ask.default,
      batch: null,
      remember: "none",
      answeredAt: iso(yield* Clock.currentTimeMillis),
      undoableUntil: null,
    };
    yield* store.setStatus(stored.ask.id, "timed_out", answer);
  }

  const presence = Effect.fn("HumanService.presence")(function* () {
    return yield* store.presence();
  });

  const notePresence = Effect.fn("HumanService.notePresence")(function* (
    device: HumanDeviceKind,
    at?: number | undefined,
  ) {
    const moment = at ?? (yield* Clock.currentTimeMillis);
    yield* store.notePresence(device, iso(moment));
    yield* PubSub.publish(events, {
      _tag: "Presence",
      device,
      lastInputAt: moment,
    });
  });

  const decide = Effect.fn("HumanService.decide")(function* (ask: HumanAsk) {
    const now = yield* Clock.currentTimeMillis;
    const entries = yield* store.presence();
    return routeAsk({
      presence: entries,
      askedAtMs: Date.parse(ask.askedAt),
      nowMs: now,
      urgency: ask.urgency,
    });
  });

  const settle = Effect.fn("HumanService.settle")(function* (
    entry: OpenAsk,
    answer: HumanAnswer,
    status: "answered" | "timed_out" | "stopped",
  ) {
    open.delete(entry.ask.id);
    yield* store.setStatus(entry.ask.id, status, answer);
    yield* PubSub.publish(events, { _tag: "Settled", askId: entry.ask.id, answer });
  });

  const remember = Effect.fn("HumanService.remember")(function* (input: {
    readonly scope: "site" | "agent";
    readonly origin?: string | null | undefined;
    readonly agent?: AgentKey | undefined;
    readonly kind: string;
    readonly value: JsonValue;
  }) {
    const scopeKey = input.scope === "site" ? siteScope(input.origin) : agentScope(input.agent);
    yield* store.putPreference(
      scopeKey,
      input.kind,
      input.value,
      iso(yield* Clock.currentTimeMillis),
    );
  });

  const remembered = Effect.fn("HumanService.remembered")(function* (input: {
    readonly scope: "site" | "agent";
    readonly origin?: string | null | undefined;
    readonly agent?: AgentKey | undefined;
  }) {
    const scopeKey = input.scope === "site" ? siteScope(input.origin) : agentScope(input.agent);
    const stored = yield* store.preference(scopeKey);
    if (stored === null) return [];
    return [{ kind: stored.kind, value: stored.value }];
  });

  const answer = Effect.fn("HumanService.answer")(function* (incoming: HumanAnswer) {
    const entry = open.get(incoming.askId);
    if (entry === undefined) {
      // The ask already timed out or was stopped. The answer is still recorded so the audit shows
      // what Will chose, but no agent is waiting for it.
      yield* store.setStatus(incoming.askId, "answered", incoming);
      return;
    }
    if (incoming.remember !== "none") {
      yield* remember({
        scope: incoming.remember,
        origin: entry.ask.origin,
        agent: entry.ask.agent,
        kind: entry.ask.kind._tag,
        value: incoming.value,
      });
    }
    yield* settle(entry, incoming, "answered");
    yield* Deferred.succeed(entry.deferred, incoming);
  });

  const preAnswerFor = Effect.fn("HumanService.preAnswerFor")(function* (input: AskInput) {
    if (input.allowPreAnswer !== true) return null;
    if (input.risk !== undefined && input.risk !== "read") return null;
    const scopeKey =
      input.origin === undefined || input.origin === null
        ? agentScope(input.agent)
        : siteScope(input.origin);
    const stored = yield* store.preference(scopeKey);
    if (stored === null) return null;
    if (stored.kind !== input.kind._tag) return null;
    return stored.value;
  });

  const ask = Effect.fn("HumanService.ask")(function* (input: AskInput) {
    if (!Number.isFinite(input.timeoutMs) || input.timeoutMs <= 0) {
      return yield* askError("An ask needs a timeout so it cannot block forever.");
    }
    if (input.timeoutMs > HUMAN_ASK_MAX_TIMEOUT_MS) {
      return yield* askError("An ask cannot wait longer than 24 hours.");
    }
    const nowMs = yield* Clock.currentTimeMillis;
    const timeoutAt = nowMs + input.timeoutMs;
    const ask: HumanAsk = {
      id: HumanAskId.make(`ask_${randomId()}`),
      runId: input.runId ?? null,
      agent: input.agent,
      question: input.question,
      kind: input.kind,
      default: input.default === undefined ? (defaultFor(input.kind) as JsonValue) : input.default,
      timeoutMs: input.timeoutMs,
      urgency: input.urgency,
      origin: input.origin ?? null,
      tabId: input.tabId ?? null,
      askedAt: iso(nowMs) as HumanAsk["askedAt"],
      ...(input.picks === undefined || input.picks === null ? {} : { picks: input.picks }),
    };
    const decision = yield* decide(ask);
    const deferred = yield* Deferred.make<HumanAnswer>();
    const entry: OpenAsk = {
      ask,
      deferred,
      device: decision.device,
      escalated: decision.escalated,
      threadId: input.threadId ?? null,
      runId: input.runId ?? null,
    };
    open.set(ask.id, entry);
    yield* store.saveAsk({
      ask,
      status: "pending",
      threadId: entry.threadId,
      runId: entry.runId,
      device: decision.device,
    } satisfies StoredAsk);
    yield* PubSub.publish(events, { _tag: "Asked", ask, decision });

    // The phone takes the ask when the first device lets it go. A high-urgency ask goes there at
    // once, so the timer fires with no wait.
    yield* Effect.forkIn(scope)(
      Effect.sleep(escalationDelayMs(ask.urgency)).pipe(
        Effect.flatMap(() => Effect.sync(() => open.get(ask.id) !== undefined)),
        Effect.filter((stillOpen) => stillOpen),
        Effect.flatMap(() =>
          Effect.sync(() => {
            const current = open.get(ask.id);
            if (current === undefined) return;
            current.device = "phone";
            current.escalated = true;
          }),
        ),
        Effect.flatMap(() =>
          PubSub.publish(events, { _tag: "Escalated", askId: ask.id, device: "phone" }),
        ),
      ),
    );

    const preAnswered = yield* preAnswerFor(input);
    if (preAnswered !== null) {
      const answeredAt = iso(yield* Clock.currentTimeMillis);
      const pre: HumanAnswer = {
        askId: ask.id,
        answeredOn: "bot-preanswer",
        value: preAnswered as JsonValue,
        batch: null,
        remember: "none",
        answeredAt,
        undoableUntil: iso(Date.parse(answeredAt) + PRE_ANSWER_UNDO_MS),
      };
      yield* settle(entry, pre, "answered");
      yield* Deferred.succeed(deferred, pre);
      return yield* Deferred.await(deferred);
    }

    const timedOut = yield* Deferred.await(deferred).pipe(
      Effect.timeoutOrElse({
        duration: input.timeoutMs,
        orElse: () =>
          Effect.succeed({
            askId: ask.id,
            answeredOn: "timeout" as HumanDevice,
            value: ask.default,
            batch: null,
            remember: "none" as const,
            answeredAt: iso(timeoutAt),
            undoableUntil: null,
          } satisfies HumanAnswer),
      }),
      // A stopped run must not leave an ask behind: the phone gets an answer, not a ghost.
      Effect.onInterrupt(() =>
        Effect.gen(function* () {
          const current = open.get(ask.id);
          if (current === undefined) return;
          const stopped: HumanAnswer = {
            askId: ask.id,
            answeredOn: "timeout",
            value: ask.default,
            batch: null,
            remember: "none",
            answeredAt: iso(yield* Clock.currentTimeMillis),
            undoableUntil: null,
          };
          yield* settle(current, stopped, "stopped");
        }),
      ),
    );
    if (timedOut.answeredOn === "timeout" && open.has(ask.id)) {
      yield* settle(entry, timedOut, "timed_out");
    }
    return timedOut;
  });

  const pending = Effect.fn("HumanService.pending")(function* () {
    const now = yield* Clock.currentTimeMillis;
    const entries = yield* store.asks(["pending"]);
    const presenceEntries = yield* store.presence();
    return entries.map((stored): PendingAsk => {
      const askedAtMs = Date.parse(stored.ask.askedAt);
      const decision = routeAsk({
        presence: presenceEntries,
        askedAtMs,
        nowMs: now,
        urgency: stored.ask.urgency,
      });
      const live = open.get(stored.ask.id);
      // The clock decides the escalation, not the timer fiber: the phone takes the ask once the
      // wait is over even if the event has not fired yet.
      const escalatedNow = decision.escalated;
      return {
        ask: stored.ask,
        device: escalatedNow ? "phone" : (live?.device ?? decision.device),
        escalated: escalatedNow || (live?.escalated ?? decision.escalated),
        escalatesAt: iso(escalationAtMs(askedAtMs, stored.ask.urgency)),
        expiresAt: iso(askedAtMs + stored.ask.timeoutMs),
        threadId: stored.threadId,
        runId: stored.runId,
      };
    });
  });

  const receipts = Effect.fn("HumanService.receipts")(function* () {
    const rows = yield* store.receipts();
    return rows.flatMap((row) =>
      row.status === "answered" || row.status === "timed_out" || row.status === "stopped"
        ? [
            {
              ask: row.ask,
              status: row.status,
              answeredAt: row.answeredAt,
              answer: row.answer,
            } satisfies HumanReceipt,
          ]
        : [],
    );
  });

  const route = Effect.fn("HumanService.route")(function* (askId: HumanAskId) {
    const entry = open.get(askId);
    if (entry === undefined) return null;
    return yield* decide(entry.ask);
  });

  /** Answers each open ask with its default, as stopped, so the asking agent moves on. */
  const settleStopped = Effect.fn("HumanService.settleStopped")(function* (
    askIds: Iterable<HumanAskId>,
  ) {
    for (const askId of askIds) {
      const entry = open.get(askId);
      if (entry === undefined) continue;
      const stopped: HumanAnswer = {
        askId,
        answeredOn: "timeout",
        value: entry.ask.default,
        batch: null,
        remember: "none",
        answeredAt: iso(yield* Clock.currentTimeMillis),
        undoableUntil: null,
      };
      yield* settle(entry, stopped, "stopped");
      yield* Deferred.succeed(entry.deferred, stopped);
    }
  });

  const stopAllAsks = Effect.suspend(() => settleStopped([...open.keys()]));

  const stopRun = Effect.fn("HumanService.stopRun")(function* (input: StopRunInput) {
    const wanted = new Set<HumanAskId>();
    const threadIds = new Set<string>();
    const hasValue = (value: string | null | undefined): value is string =>
      value !== undefined && value !== null && value !== "";
    for (const entry of open.values()) {
      const byRun = hasValue(input.runId) && entry.runId === input.runId;
      const byThread = hasValue(input.threadId) && entry.threadId === input.threadId;
      if (input.all === true || byRun || byThread) {
        wanted.add(entry.ask.id);
        if (entry.threadId !== null) threadIds.add(entry.threadId);
      }
    }
    if (hasValue(input.threadId)) threadIds.add(input.threadId);
    let threads = 0;
    if (input.all === true) {
      yield* control.stopAll.pipe(Effect.ignore);
      threads = threadIds.size;
    } else {
      if (hasValue(input.leaseId)) {
        yield* control.stopLease(input.leaseId as never).pipe(Effect.ignore);
        threads += 1;
      }
      for (const threadId of threadIds) {
        yield* control.stopThread(threadId as never).pipe(Effect.ignore);
        threads += 1;
      }
    }
    yield* settleStopped(wanted);
    return { stopped: wanted.size, threads };
  });

  return HumanService.of({
    ask,
    pending,
    receipts,
    answer,
    notePresence,
    presence,
    route,
    stopRun,
    stopAllAsks,
    remember,
    remembered,
    events: Stream.fromPubSub(events),
    store,
  });
});

export const layer = Layer.effect(HumanService, make);
