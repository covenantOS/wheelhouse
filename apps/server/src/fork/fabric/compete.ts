import type { AgentRunId, CompeteInput, ModelChoice, Persona } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type { JobBoard } from "./board.ts";
import { runFanout, type FanoutResult } from "./fanout.ts";
import { passedVerification, WorkerFailure, type WorkerPort, type WorkerSpec } from "./ports.ts";

export interface StateClone {
  readonly id: string;
  readonly release: Effect.Effect<void>;
}

/** Cloned browser state for one contender (item 55). Released when the contest ends. */
export interface ClonePort {
  readonly create: (label: string) => Effect.Effect<StateClone, WorkerFailure>;
}

export interface ContenderScore {
  readonly index: number;
  readonly persona: string;
  readonly model: string;
  readonly runId: AgentRunId;
  readonly verified: boolean;
  readonly passed: number;
  readonly failed: number;
  readonly durationMs: number;
  readonly costUsd: number | null;
  readonly cloneId: string | null;
  readonly note: string;
}

export interface RoutingEntry {
  readonly task: string;
  readonly persona: string;
  readonly model: string;
  readonly winner: boolean;
  readonly passed: number;
  readonly failed: number;
  readonly durationMs: number;
  readonly costUsd: number | null;
}

/** Feeds `ModelRouter` (2.9): which contender won, for the task's site and kind. */
export interface RoutingTable {
  readonly record: (entries: ReadonlyArray<RoutingEntry>) => Effect.Effect<void>;
}

export interface CompeteResult {
  readonly winner: ContenderScore | null;
  readonly winnerText: string | null;
  readonly contenders: ReadonlyArray<ContenderScore>;
  readonly reason: string;
}

const modelName = (choice: ModelChoice) => (choice._tag === "Model" ? choice.model : "no-model");

/**
 * Only a contender whose postconditions all passed can win. Among those: more checks passed, then
 * cheaper, then faster. A contender that finished without a passing check never wins, however
 * fast or cheap it was.
 */
function rankContenders(scores: ReadonlyArray<ContenderScore>): ContenderScore[] {
  return scores
    .filter((score) => score.verified)
    .toSorted(
      (left, right) =>
        right.passed - left.passed ||
        (left.costUsd ?? Number.POSITIVE_INFINITY) - (right.costUsd ?? Number.POSITIVE_INFINITY) ||
        left.durationMs - right.durationMs ||
        left.index - right.index,
    );
}

export interface CompeteDeps {
  readonly input: CompeteInput;
  readonly board: JobBoard;
  readonly worker: WorkerPort;
  readonly clones: ClonePort | null;
  readonly routing: RoutingTable | null;
  readonly personaOf: (id: string) => Persona | null;
  readonly makeSpec: (contender: {
    readonly index: number;
    readonly persona: Persona;
    readonly choice: ModelChoice;
    readonly brief: string;
  }) => WorkerSpec;
}

const cloneBrief = (task: string, cloneId: string | null) =>
  cloneId === null
    ? task
    : `${task}\n\nYou are working on a throwaway copy of the browser state (clone ${cloneId}). Nothing you change here reaches the real accounts.`;

export const runCompete = Effect.fn("Compete.run")(function* (
  deps: CompeteDeps,
): Effect.fn.Return<CompeteResult, WorkerFailure> {
  const { input } = deps;
  if (!input.readOnly && deps.clones === null) {
    return yield* new WorkerFailure({
      reason: "unavailable",
      detail:
        "Compete on a task that writes needs cloned state, and no clone service is connected. Run it read-only or connect a clone host.",
      retryAfterMs: null,
    });
  }
  const personas = input.contenders.map((contender) => deps.personaOf(contender.persona));
  const unknown = input.contenders.find((_, index) => personas[index] === null);
  if (unknown !== undefined) {
    return yield* new WorkerFailure({
      reason: "failed",
      detail: `Unknown persona ${unknown.persona}.`,
      retryAfterMs: null,
    });
  }

  const clones = new Map<number, StateClone>();
  const contest = Effect.gen(function* () {
    if (!input.readOnly && deps.clones !== null) {
      for (const index of input.contenders.keys()) {
        const clone = yield* deps.clones.create(`compete-${index}`);
        clones.set(index, clone);
      }
    }
    const specs = input.contenders.map((contender, index) =>
      deps.makeSpec({
        index,
        persona: personas[index]!,
        choice: contender.choice,
        brief: cloneBrief(input.task, clones.get(index)?.id ?? null),
      }),
    );
    yield* deps.board.open(
      specs.map((spec, index) => ({
        runId: spec.runId,
        key: spec.key,
        label: `${spec.persona.name} on ${modelName(input.contenders[index]!.choice)}`,
        machine: spec.machine,
        agent: `persona:${spec.persona.id}` as `persona:${string}`,
        prefixTokens: null,
        newTokensPerTurn: null,
      })),
    );
    const settled: ReadonlyArray<FanoutResult> = yield* runFanout({
      items: specs,
      lanes: [{ port: deps.worker, slots: specs.length }],
      board: deps.board,
      maxRateLimitRetries: 2,
    });
    return settled;
  });

  const settled = yield* contest.pipe(
    Effect.ensuring(
      Effect.suspend(() =>
        Effect.forEach([...clones.values()], (clone) => clone.release, { discard: true }),
      ),
    ),
  );

  const scores: ContenderScore[] = settled.map((result, index) => {
    const outcome = result.outcome;
    return {
      index,
      persona: result.spec.persona.id,
      model: modelName(input.contenders[index]!.choice),
      runId: result.spec.runId,
      verified: outcome !== null && passedVerification(outcome),
      passed: outcome?.verification.passed ?? 0,
      failed: outcome?.verification.failed ?? 0,
      durationMs: outcome?.durationMs ?? 0,
      costUsd: outcome?.costUsd ?? null,
      cloneId: clones.get(index)?.id ?? null,
      note:
        outcome === null
          ? (result.failure?.detail ?? "did not finish")
          : outcome.status !== "finished"
            ? outcome.status
            : passedVerification(outcome)
              ? "verified"
              : "finished without a passing check",
    };
  });
  const ranked = rankContenders(scores);
  const winner = ranked[0] ?? null;
  if (deps.routing !== null) {
    yield* deps.routing.record(
      scores.map((score) => ({
        task: input.task.slice(0, 200),
        persona: score.persona,
        model: score.model,
        winner: winner !== null && score.index === winner.index,
        passed: score.passed,
        failed: score.failed,
        durationMs: score.durationMs,
        costUsd: score.costUsd,
      })),
    );
  }
  return {
    winner,
    winnerText: winner === null ? null : (settled[winner.index]?.outcome?.text ?? null),
    contenders: scores,
    reason:
      winner === null
        ? "No contender verified its result, so nobody wins and nothing is kept."
        : `${winner.persona} on ${winner.model} passed ${winner.passed} checks and won.`,
  };
});
