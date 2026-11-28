import {
  AgentRunId,
  type AgentSpawnInput,
  type CompeteInput,
  type ModelChoice,
  type Persona,
  type PreludeTool,
  type SheetRunInput,
  type WheelhouseMachine,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";

import type { McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import type { OrchestratorMcpServiceShape } from "../../mcp/OrchestratorMcpService.ts";
import { makeJobBoard, type BoardKind, type BoardSink } from "./board.ts";
import { runCompete, type CompeteResult } from "./compete.ts";
import type { FabricServiceShape, JobRecord } from "./FabricService.ts";
import { runFanout, type FanoutResult, type MachineLane } from "./fanout.ts";
import { childPolicyAllowed } from "./personaPolicy.ts";
import { personaModelFor } from "./personas.ts";
import { passedVerification, WorkerFailure, type WorkerPort, type WorkerSpec } from "./ports.ts";
import { estimateTokens } from "./promptLayout.ts";
import {
  csvSheetPort,
  googleSheetPort,
  runSheet,
  type SheetPort,
  type SheetRunSummary,
  type SheetsInvoker,
} from "./sheet.ts";
import { makeThreadWorkerPort } from "./threadWorkers.ts";

export class FabricFailure extends Schema.TaggedError<FabricFailure>()("FabricFailure", {
  reason: Schema.Literals([
    "unknown-persona",
    "persona-unavailable",
    "persona-too-loose",
    "no-thread",
    "no-orchestrator",
    "no-keystone",
    "bad-provider",
    "unknown-job",
    "sheet",
    "compete",
  ]),
  detail: Schema.String,
}) {}

export interface JobDeps {
  readonly service: FabricServiceShape;
  readonly sink: BoardSink;
  readonly orchestrator: OrchestratorMcpServiceShape | undefined;
  readonly scope: McpInvocationScope;
  readonly registeredTools: ReadonlyArray<PreludeTool>;
  readonly keystone: SheetsInvoker | undefined;
  readonly callerPersonaId: string | null;
  readonly nowMs: Effect.Effect<number>;
  readonly newId: () => string;
  readonly sheetFor?: (input: SheetRunInput) => SheetPort | undefined;
}

const MAX_SPAWN_CONCURRENCY = 8;

const nowIso = (deps: JobDeps) =>
  deps.nowMs.pipe(Effect.map((ms) => DateTime.formatIso(DateTime.makeUnsafe(ms))));

const lanesFor = (
  deps: JobDeps,
  slotsLocal: number,
  slotsLewis: number,
): ReadonlyArray<MachineLane> => {
  const lanes: MachineLane[] = [{ port: threadPort(deps, "pc"), slots: slotsLocal }];
  if (deps.service.lewisEnvironmentId !== undefined && slotsLewis > 0) {
    lanes.push({ port: threadPort(deps, "lewis"), slots: slotsLewis });
  }
  return lanes;
};

const threadPort = (deps: JobDeps, machine: WheelhouseMachine): WorkerPort => {
  const orchestrator = deps.orchestrator;
  if (orchestrator === undefined || deps.scope.thread === undefined) {
    return {
      machine,
      run: () =>
        Effect.fail(
          new WorkerFailure({
            reason: "unavailable",
            detail: "Children start under a thread. Run this from a thread on this environment.",
            retryAfterMs: null,
          }),
        ),
      cancel: () => Effect.void,
    };
  }
  return makeThreadWorkerPort({
    machine,
    scope: deps.scope,
    orchestrator,
    bindings: deps.service.bindings,
    guard: deps.service.guard,
    verification: deps.service.verification,
    environmentId: machine === "lewis" ? (deps.service.lewisEnvironmentId as never) : undefined,
    now: deps.nowMs,
  });
};

const withBudget = (port: WorkerPort, budgetUsd: number | null): WorkerPort => {
  if (budgetUsd === null) return port;
  let spent = 0;
  return {
    ...port,
    run: (spec, report) =>
      Effect.suspend(() =>
        spent >= budgetUsd
          ? Effect.fail(
              new WorkerFailure({
                reason: "refused",
                detail: `The budget of $${budgetUsd.toFixed(2)} is used up.`,
                retryAfterMs: null,
              }),
            )
          : port.run(spec, report).pipe(
              Effect.tap((outcome) =>
                Effect.sync(() => {
                  spent += outcome.costUsd ?? 0;
                }),
              ),
            ),
      ),
  };
};

const resolvePersona = Effect.fn("Fabric.jobs.resolvePersona")(function* (
  deps: JobDeps,
  id: string,
) {
  const entry = deps.service.persona(id);
  if (entry === undefined) {
    return yield* new FabricFailure({
      reason: "unknown-persona",
      detail: `No persona named ${id}.`,
    });
  }
  const prelude = deps.service.preludeFor(id, deps.registeredTools);
  if (prelude === undefined) {
    return yield* new FabricFailure({
      reason: "persona-unavailable",
      detail: `${entry.persona.name} has no prelude file yet (${entry.persona.preludeFile}).`,
    });
  }
  const parent =
    deps.callerPersonaId === null ? undefined : deps.service.persona(deps.callerPersonaId);
  if (parent !== undefined && !childPolicyAllowed(parent.persona, entry.persona)) {
    return yield* new FabricFailure({
      reason: "persona-too-loose",
      detail: `${entry.persona.name} allows more than ${parent.persona.name}. A child can only be as strict or stricter.`,
    });
  }
  return { persona: entry.persona, prelude };
});

const choiceFor = Effect.fn("Fabric.jobs.choiceFor")(function* (
  persona: Persona,
  provider: string | null,
) {
  const pinned = personaModelFor(persona, "act") ?? null;
  if (provider === null) return pinned;
  const match = persona.models.find(
    (entry) => entry.choice._tag === "Model" && entry.choice.providerInstanceId === provider,
  );
  if (match === undefined) {
    return yield* new FabricFailure({
      reason: "bad-provider",
      detail: `${persona.name} has no model on provider ${provider}.`,
    });
  }
  return match.choice;
});

interface JobRegistration {
  readonly kind: BoardKind;
  readonly title: string;
  readonly persona: Persona;
  readonly runId: AgentRunId;
  readonly cancel: Effect.Effect<void>;
}

const register = Effect.fn("Fabric.jobs.register")(function* (
  deps: JobDeps,
  options: JobRegistration,
) {
  const board = makeJobBoard({
    jobRunId: options.runId,
    kind: options.kind,
    title: options.title,
    personaKey: `persona:${options.persona.id}`,
    machine: "pc",
    sink: deps.sink,
    nowIso: nowIso(deps),
  });
  const done = yield* Deferred.make<unknown>();
  const startedAt = yield* deps.nowMs;
  const record: JobRecord = {
    runId: options.runId,
    kind: options.kind,
    title: options.title,
    persona: options.persona.id,
    startedAt,
    board,
    done,
    cancel: options.cancel,
    finishedAt: null,
    result: null,
  };
  yield* deps.service.addJob(record);
  return record;
});

const errorText = (error: unknown): string => {
  if (typeof error === "object" && error !== null) {
    const record = error as { readonly detail?: unknown; readonly message?: unknown };
    if (typeof record.detail === "string" && record.detail !== "") return record.detail;
    if (typeof record.message === "string" && record.message !== "") return record.message;
  }
  return String(error);
};

/** Runs `work` in the background and records its result on the job when it ends. */
const runInBackground = Effect.fn("Fabric.jobs.runInBackground")(function* <A, E>(
  deps: JobDeps,
  job: JobRecord,
  work: Effect.Effect<A, E>,
  holder: { fiber: Fiber.Fiber<unknown, unknown> | null },
) {
  const context = yield* Effect.context<never>();
  const guarded = work.pipe(
    Effect.matchEffect({
      onFailure: Effect.fn("Fabric.jobs.onFailure")(function* (error) {
        job.result = { error: errorText(error) };
        job.finishedAt = yield* deps.nowMs;
        yield* Deferred.succeed(job.done, job.result);
      }),
      onSuccess: Effect.fn("Fabric.jobs.onSuccess")(function* (value: unknown) {
        job.result = value;
        job.finishedAt = yield* deps.nowMs;
        yield* Deferred.succeed(job.done, value);
      }),
    }),
    Effect.onInterrupt(() =>
      Effect.gen(function* () {
        job.result = { error: "Stopped." };
        job.finishedAt = yield* deps.nowMs;
        yield* Deferred.succeed(job.done, job.result);
      }),
    ),
  );
  holder.fiber = Effect.runForkWith(context)(guarded);
});

export interface SpawnStarted {
  readonly jobRunId: AgentRunId;
  readonly persona: string;
  readonly preludeHash: string;
  readonly preludeTokensEstimate: number;
  readonly children: ReadonlyArray<{
    readonly runId: AgentRunId;
    readonly label: string;
    readonly tabId: string | null;
  }>;
}

export const startSpawn = Effect.fn("Fabric.jobs.startSpawn")(function* (
  deps: JobDeps,
  input: AgentSpawnInput,
) {
  if (deps.scope.thread === undefined) {
    return yield* new FabricFailure({
      reason: "no-thread",
      detail:
        "agent_spawn starts children under a thread. Outside clients use their own subagents.",
    });
  }
  const { persona, prelude } = yield* resolvePersona(deps, input.persona);
  const model = yield* choiceFor(persona, input.provider);
  const jobRunId = AgentRunId.make(`fab_${deps.newId()}`);
  const holder: { fiber: Fiber.Fiber<unknown, unknown> | null } = { fiber: null };
  const preludeTokens = estimateTokens(prelude.text);
  const specs: WorkerSpec[] = input.tasks.map((task, index) => ({
    runId: AgentRunId.make(`${jobRunId}_${index + 1}`),
    parentRunId: jobRunId,
    key: String(index),
    label: `${persona.name} ${index + 1}: ${task.brief.split("\n")[0]!.slice(0, 60)}`,
    persona,
    prelude,
    brief: task.brief,
    tabId: task.tabId,
    model,
    machine: "pc",
  }));
  const job = yield* register(deps, {
    kind: "spawn",
    title: `${persona.name} children`,
    persona,
    runId: jobRunId,
    cancel: Effect.suspend(() =>
      holder.fiber === null ? Effect.void : Fiber.interrupt(holder.fiber).pipe(Effect.asVoid),
    ),
  });
  yield* job.board.open(
    specs.map((spec) => ({
      runId: spec.runId,
      key: spec.key,
      label: spec.label,
      machine: "pc" as const,
      agent: `persona:${persona.id}` as `persona:${string}`,
      prefixTokens: preludeTokens,
      newTokensPerTurn: estimateTokens(spec.brief) + 80,
    })),
  );
  const slots = Math.min(MAX_SPAWN_CONCURRENCY, specs.length);
  const lanes = lanesFor(deps, slots, Math.max(0, specs.length - slots)).map((lane) => ({
    ...lane,
    port: withBudget(lane.port, input.budgetUsd),
  }));
  yield* runInBackground(
    deps,
    job,
    runFanout({ items: specs, lanes, board: job.board }).pipe(
      Effect.map((results) => results.map(summarizeResult)),
    ),
    holder,
  );
  return {
    jobRunId,
    persona: persona.id,
    preludeHash: prelude.hash,
    preludeTokensEstimate: preludeTokens,
    children: specs.map((spec) => ({ runId: spec.runId, label: spec.label, tabId: spec.tabId })),
  } satisfies SpawnStarted;
});

export interface ChildSummary {
  readonly runId: string;
  readonly label: string;
  readonly status: "finished" | "failed" | "stopped" | "not-run";
  readonly machine: string;
  readonly verified: boolean;
  readonly checks: { readonly passed: number; readonly failed: number; readonly unchecked: number };
  readonly text: string;
  readonly error: string | null;
  readonly attempts: number;
}

const summarizeResult = (result: FanoutResult): ChildSummary => ({
  runId: result.spec.runId,
  label: result.spec.label,
  status: result.outcome?.status ?? "not-run",
  machine: result.machine,
  verified: result.outcome !== null && passedVerification(result.outcome),
  checks: result.outcome?.verification ?? { passed: 0, failed: 0, unchecked: 0 },
  text: (result.outcome?.text ?? "").slice(0, 4_000),
  error: result.failure?.detail ?? null,
  attempts: result.attempts,
});

export interface SheetStarted {
  readonly jobRunId: AgentRunId;
  readonly persona: string;
  readonly rows: number;
}

const sheetPortFor = Effect.fn("Fabric.jobs.sheetPortFor")(function* (
  deps: JobDeps,
  input: SheetRunInput,
) {
  const custom = deps.sheetFor?.(input);
  if (custom !== undefined) return custom;
  if (input.source._tag === "Csv") return csvSheetPort(input.source.path);
  if (deps.keystone === undefined) {
    return yield* new FabricFailure({
      reason: "no-keystone",
      detail: "A Google Sheet run needs Keystone. Set SLP_KEYSTONE_TOKEN or use a CSV file.",
    });
  }
  return googleSheetPort(input.source, deps.keystone);
});

const resultInstruction = (columns: ReadonlyArray<string>) =>
  `When you finish, end your final message with one JSON object in a json code block whose keys are exactly: ${columns.join(", ")}. Values are short plain text. If you could not find a value, leave its key out.`;

export const startSheet = Effect.fn("Fabric.jobs.startSheet")(function* (
  deps: JobDeps,
  input: SheetRunInput,
) {
  if (deps.scope.thread === undefined) {
    return yield* new FabricFailure({
      reason: "no-thread",
      detail: "sheet_run starts one child per row under a thread. Run it from a thread.",
    });
  }
  const { persona, prelude } = yield* resolvePersona(deps, input.persona);
  const model = yield* choiceFor(persona, null);
  const sheet = yield* sheetPortFor(deps, input);
  const jobRunId = AgentRunId.make(`fab_${deps.newId()}`);
  const holder: { fiber: Fiber.Fiber<unknown, unknown> | null } = { fiber: null };
  const job = yield* register(deps, {
    kind: "sheet",
    title: "Sheet",
    persona,
    runId: jobRunId,
    cancel: Effect.suspend(() =>
      holder.fiber === null ? Effect.void : Fiber.interrupt(holder.fiber).pipe(Effect.asVoid),
    ),
  });
  const requested = Math.max(1, input.concurrency);
  const lanes = lanesFor(
    deps,
    Math.min(requested, MAX_SPAWN_CONCURRENCY),
    Math.max(0, requested - MAX_SPAWN_CONCURRENCY),
  );
  const makeSpec = (row: { index: number; label: string; brief: string }): WorkerSpec => ({
    runId: AgentRunId.make(`${jobRunId}_r${row.index + 1}`),
    parentRunId: jobRunId,
    key: String(row.index),
    label: row.label,
    persona,
    prelude,
    brief: row.brief,
    tabId: null,
    model,
    machine: "pc",
  });
  const table = yield* sheet.read.pipe(
    Effect.mapError((error) => new FabricFailure({ reason: "sheet", detail: error.detail })),
  );
  const rows = table.rows.length;
  yield* runInBackground(
    deps,
    job,
    runSheet({
      sheet: { ...sheet, read: Effect.succeed(table) },
      board: job.board,
      lanes,
      makeSpec,
      input,
      resultInstruction,
    }).pipe(Effect.map((summary: SheetRunSummary) => summary)),
    holder,
  );
  return { jobRunId, persona: persona.id, rows } satisfies SheetStarted;
});

export interface CompeteStarted {
  readonly jobRunId: AgentRunId;
  readonly contenders: number;
}

export const startCompete = Effect.fn("Fabric.jobs.startCompete")(function* (
  deps: JobDeps,
  input: CompeteInput,
) {
  if (deps.scope.thread === undefined) {
    return yield* new FabricFailure({
      reason: "no-thread",
      detail: "compete starts its contenders under a thread. Run it from a thread.",
    });
  }
  const first = yield* resolvePersona(deps, input.contenders[0]!.persona);
  const jobRunId = AgentRunId.make(`fab_${deps.newId()}`);
  const holder: { fiber: Fiber.Fiber<unknown, unknown> | null } = { fiber: null };
  const job = yield* register(deps, {
    kind: "compete",
    title: "Compete",
    persona: first.persona,
    runId: jobRunId,
    cancel: Effect.suspend(() =>
      holder.fiber === null ? Effect.void : Fiber.interrupt(holder.fiber).pipe(Effect.asVoid),
    ),
  });
  const preludes = new Map<string, { persona: Persona; prelude: WorkerSpec["prelude"] }>();
  for (const contender of input.contenders) {
    if (!preludes.has(contender.persona)) {
      preludes.set(contender.persona, yield* resolvePersona(deps, contender.persona));
    }
  }
  yield* runInBackground(
    deps,
    job,
    runCompete({
      input,
      board: job.board,
      worker: threadPort(deps, "pc"),
      clones: null,
      routing: deps.service.routing,
      personaOf: (id) => deps.service.persona(id)?.persona ?? null,
      makeSpec: (contender) => ({
        runId: AgentRunId.make(`${jobRunId}_c${contender.index + 1}`),
        parentRunId: jobRunId,
        key: String(contender.index),
        label: `${contender.persona.name}`,
        persona: contender.persona,
        prelude: preludes.get(contender.persona.id)!.prelude,
        brief: contender.brief,
        tabId: null,
        model: contender.choice as ModelChoice,
        machine: "pc",
      }),
    }).pipe(Effect.map((result: CompeteResult) => result)),
    holder,
  );
  return { jobRunId, contenders: input.contenders.length } satisfies CompeteStarted;
});

export interface MergeResult {
  readonly jobRunId: string;
  readonly kind: string;
  readonly state: "running" | "finished" | "failed";
  readonly counts: {
    readonly total: number;
    readonly done: number;
    readonly failed: number;
    readonly working: number;
    readonly queued: number;
  };
  readonly result: unknown;
}

export const mergeJob = Effect.fn("Fabric.jobs.mergeJob")(function* (
  deps: JobDeps,
  input: { readonly runId: string; readonly waitMs: number; readonly cancel: boolean },
) {
  const job = deps.service.job(input.runId);
  if (job === undefined) {
    return yield* new FabricFailure({
      reason: "unknown-job",
      detail: `No fan-out named ${input.runId}.`,
    });
  }
  if (input.cancel && job.finishedAt === null) yield* job.cancel;
  if (input.waitMs > 0 && job.finishedAt === null && !input.cancel) {
    yield* Deferred.await(job.done).pipe(
      Effect.timeoutOption(`${Math.min(input.waitMs, 45_000)} millis`),
    );
  }
  const counts = yield* job.board.counts;
  const state =
    job.finishedAt === null && !input.cancel
      ? "running"
      : counts.failed > 0 && counts.done === 0
        ? "failed"
        : "finished";
  return {
    jobRunId: job.runId,
    kind: job.kind,
    state,
    counts: {
      total: counts.total,
      done: counts.done,
      failed: counts.failed,
      working: counts.working,
      queued: counts.queued,
    },
    result: job.finishedAt === null ? null : job.result,
  } satisfies MergeResult;
});
