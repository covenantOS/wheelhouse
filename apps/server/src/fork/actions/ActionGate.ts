import {
  effectiveSpeedMode,
  originMatches,
  riskRank,
  SPEED_MODE_PROFILES,
  type ActionDecision,
  type AgentAction,
  type DebuggerBreakpoint,
  type DebuggerState,
  type SpeedMode,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

export interface GhostTarget {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly label?: string | undefined;
  readonly typedText?: string | undefined;
}

export type ActionPipelineEvent =
  | {
      readonly _tag: "Ghost";
      readonly phase: "show" | "hide";
      readonly runKey: string;
      readonly stepId: AgentAction["stepId"];
      readonly speed: SpeedMode;
      readonly irreversible: boolean;
      readonly debugger: boolean;
      readonly target: GhostTarget | null;
      readonly vetoMs: number;
    }
  | {
      readonly _tag: "Debugger";
      readonly runKey: string;
      readonly state: DebuggerState;
      readonly action: AgentAction | null;
    }
  | {
      readonly _tag: "Speed";
      readonly runKey: string;
      readonly speed: SpeedMode;
    };

export interface SpeedScope {
  readonly agent?: AgentAction["agent"] | undefined;
  readonly origin?: string | undefined;
  readonly runKey?: string | undefined;
}

interface DebuggerRelease {
  readonly action: AgentAction;
  readonly skipped: boolean;
}

export interface DebuggerCommandResult extends DebuggerRelease {
  readonly decision: ActionDecision | null;
}

interface Waiting {
  readonly action: AgentAction;
  readonly deferred: Deferred.Deferred<DebuggerRelease>;
}

interface DebugSession {
  state: DebuggerState;
  breakpoints: ReadonlyArray<DebuggerBreakpoint>;
  waiting: Waiting | null;
}

const sessionFor = (sessions: Map<string, DebugSession>, runKey: string) => {
  const existing = sessions.get(runKey);
  if (existing !== undefined) return existing;
  const created: DebugSession = { state: "running", breakpoints: [], waiting: null };
  sessions.set(runKey, created);
  return created;
};

const actionOrigin = (action: AgentAction) =>
  action.target._tag === "Tab" || action.target._tag === "SiteTool" ? action.target.origin : null;

const breakpointMatches = (breakpoint: DebuggerBreakpoint, action: AgentAction, index: number) => {
  switch (breakpoint._tag) {
    case "OnRisk":
      return breakpoint.risk === action.risk;
    case "OnTool":
      return breakpoint.toolName === action.toolName;
    case "OnStep":
      return breakpoint.index === index;
    case "OnOrigin": {
      const origin = actionOrigin(action);
      return origin !== null && originMatches(breakpoint.origin, origin);
    }
  }
};

const maskedPreview = (target: GhostTarget | null) =>
  target === null
    ? null
    : {
        ...target,
        typedText:
          target.typedText === undefined
            ? undefined
            : "•".repeat(Math.min(target.typedText.length, 24)),
      };

export const makeActionGate = Effect.suspend(() =>
  Effect.gen(function* () {
    const pubsub = yield* PubSub.unbounded<ActionPipelineEvent>();
    const sessions = new Map<string, DebugSession>();
    const speeds = new Map<string, SpeedMode>();
    const vetoes = new Map<string, Deferred.Deferred<void>>();

    const emit = (event: ActionPipelineEvent) => PubSub.publish(pubsub, event).pipe(Effect.asVoid);

    const debuggerState = (runKey: string, action: AgentAction | null = null) => {
      const session = sessions.get(runKey);
      return emit({
        _tag: "Debugger",
        runKey,
        state: session?.state ?? "running",
        action,
      });
    };

    const finishWaiting = (
      runKey: string,
      state: DebuggerState,
      result: (action: AgentAction) => DebuggerRelease,
    ) =>
      Effect.sync(() => {
        const session = sessionFor(sessions, runKey);
        const waiting = session.waiting;
        session.waiting = null;
        session.state = state;
        if (waiting !== null)
          Deferred.doneUnsafe(waiting.deferred, Effect.succeed(result(waiting.action)));
      }).pipe(Effect.andThen(debuggerState(runKey)));

    const waitForCommand = Effect.fn("ActionGate.waitForCommand")(function* (
      runKey: string,
      action: AgentAction,
      resumeState: DebuggerState,
    ) {
      const session = sessionFor(sessions, runKey);
      if (session.waiting !== null) return { action, skipped: false };
      const deferred = Deferred.makeUnsafe<DebuggerRelease>();
      session.waiting = { action, deferred };
      yield* debuggerState(runKey, action);
      const result = yield* Deferred.await(deferred);
      session.state = resumeState;
      return result;
    });

    const keyFor = (action: AgentAction) => action.runId ?? `agent:${action.agent}`;

    const gate = Effect.fn("ActionGate.gate")(function* <E = never, R = never>(
      action: AgentAction,
      index: number,
      requestedSpeed: SpeedMode,
      endpointVerified: boolean,
      ghostTarget: GhostTarget | null,
      beforeDebug?: Effect.Effect<ActionDecision, E, R>,
    ): Effect.fn.Return<DebuggerCommandResult, E, R> {
      const runKey = keyFor(action);
      const session = sessionFor(sessions, runKey);
      const speed = effectiveSpeedMode(requestedSpeed, action.risk, endpointVerified);
      const profile = SPEED_MODE_PROFILES[speed];
      const breakpoint = session.breakpoints.some((candidate) =>
        breakpointMatches(candidate, action, index),
      );
      const waits = profile.waitsForNext || session.state !== "running" || breakpoint;
      const previews = riskRank(action.risk) >= riskRank("input");
      const ghostShown = previews && speed !== "lightning" && ghostTarget !== null;
      if (ghostShown) {
        yield* emit({
          _tag: "Ghost",
          phase: "show",
          runKey,
          stepId: action.stepId,
          speed,
          irreversible: action.reversibility === "irreversible",
          debugger: waits,
          target: maskedPreview(ghostTarget),
          vetoMs: profile.vetoMs,
        });
      }
      if (ghostShown && profile.ghostMs > 0) yield* Effect.sleep(Duration.millis(profile.ghostMs));
      if (previews && profile.vetoMs > 0) {
        const veto = Deferred.makeUnsafe<void>();
        vetoes.set(runKey, veto);
        const vetoed = yield* Effect.raceFirst(
          Effect.sleep(Duration.millis(profile.vetoMs)).pipe(Effect.as(false)),
          Deferred.await(veto).pipe(Effect.as(true)),
        );
        vetoes.delete(runKey);
        if (vetoed) {
          yield* emit({
            _tag: "Ghost",
            phase: "hide",
            runKey,
            stepId: action.stepId,
            speed,
            irreversible: action.reversibility === "irreversible",
            debugger: waits,
            target: null,
            vetoMs: 0,
          });
          return { action, skipped: true, decision: null };
        }
      }
      const decision = beforeDebug === undefined ? null : yield* beforeDebug;
      if (decision !== null && decision.verdict !== "allow") {
        yield* emit({
          _tag: "Ghost",
          phase: "hide",
          runKey,
          stepId: action.stepId,
          speed,
          irreversible: action.reversibility === "irreversible",
          debugger: false,
          target: null,
          vetoMs: 0,
        });
        return { action, skipped: true, decision };
      }
      let result: DebuggerRelease = { action, skipped: false };
      if (waits) {
        if (session.state === "running")
          session.state = profile.waitsForNext ? "stepping" : "paused";
        result = yield* waitForCommand(
          runKey,
          action,
          profile.waitsForNext ? "stepping" : session.state === "stepping" ? "stepping" : "running",
        );
      }
      yield* emit({
        _tag: "Ghost",
        phase: "hide",
        runKey,
        stepId: action.stepId,
        speed,
        irreversible: action.reversibility === "irreversible",
        debugger: waits,
        target: null,
        vetoMs: 0,
      });
      return { ...result, decision };
    });

    return {
      gate,
      after: (action: AgentAction) =>
        Effect.sync(() => {
          const session = sessions.get(keyFor(action));
          if (session?.state === "stepping") session.state = "paused";
        }),
      speedFor: (action: AgentAction) => {
        const origin = actionOrigin(action);
        return (
          speeds.get(`run:${keyFor(action)}`) ??
          (origin === null ? undefined : speeds.get(`origin:${origin}`)) ??
          speeds.get(`agent:${action.agent}`) ??
          speeds.get("agent:*") ??
          "normal"
        );
      },
      setSpeed: Effect.fn("ActionGate.setSpeed")(function* (scope: SpeedScope, speed: SpeedMode) {
        const key =
          scope.runKey !== undefined
            ? `run:${scope.runKey}`
            : scope.origin !== undefined
              ? `origin:${scope.origin}`
              : `agent:${scope.agent ?? "*"}`;
        speeds.set(key, speed);
        if (scope.runKey !== undefined) yield* emit({ _tag: "Speed", runKey: scope.runKey, speed });
      }),
      pause: (runKey: string) =>
        Effect.sync(() => {
          sessionFor(sessions, runKey).state = "paused";
        }).pipe(Effect.andThen(debuggerState(runKey))),
      resume: (runKey: string) =>
        finishWaiting(runKey, "running", (action) => ({ action, skipped: false })),
      next: (runKey: string, argsRedacted?: AgentAction["argsRedacted"]) =>
        finishWaiting(runKey, "stepping", (action) => ({
          action: argsRedacted === undefined ? action : { ...action, argsRedacted },
          skipped: false,
        })),
      skip: (runKey: string) =>
        finishWaiting(runKey, "paused", (action) => ({ action, skipped: true })),
      setBreakpoints: (runKey: string, breakpoints: ReadonlyArray<DebuggerBreakpoint>) =>
        Effect.sync(() => {
          sessionFor(sessions, runKey).breakpoints = breakpoints;
        }),
      veto: (runKey: string) =>
        Effect.sync(() => {
          const veto = vetoes.get(runKey);
          if (veto !== undefined) Deferred.doneUnsafe(veto, Effect.void);
          const waiting = sessions.get(runKey)?.waiting;
          if (waiting !== null && waiting !== undefined) {
            Deferred.doneUnsafe(
              waiting.deferred,
              Effect.succeed({ action: waiting.action, skipped: true }),
            );
          }
        }),
      stopAll: Effect.sync(() => {
        for (const [runKey, session] of sessions) {
          session.state = "paused";
          if (session.waiting !== null) {
            Deferred.doneUnsafe(
              session.waiting.deferred,
              Effect.succeed({ action: session.waiting.action, skipped: true }),
            );
            session.waiting = null;
          }
          const veto = vetoes.get(runKey);
          if (veto !== undefined) Deferred.doneUnsafe(veto, Effect.void);
        }
        vetoes.clear();
      }),
      events: Stream.fromPubSub(pubsub),
    };
  }),
);

export type ActionGate = Effect.Success<typeof makeActionGate>;
