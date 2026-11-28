import {
  ActionStepId,
  AgentRunId,
  ProviderInstanceId,
  type ActionPreview,
  type AgentAction,
  type CompeteInput,
  type JsonValue,
  type PreludeTool,
  type RiskClass,
  type SheetRunInput,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { OrchestratorMcpService } from "../../mcp/OrchestratorMcpService.ts";
import { ActionPipeline } from "../actions/ActionPipeline.ts";
import type { AgentCaller } from "../browser/agents/AgentControl.ts";
import { MissionRunRegistry } from "../mission/MissionRunRegistry.ts";
import type { BoardSink } from "./board.ts";
import { resolveCaller } from "./caller.ts";
import { FabricService } from "./FabricService.ts";
import {
  FabricFailure,
  mergeJob,
  startCompete,
  startSheet,
  startSpawn,
  type JobDeps,
} from "./jobs.ts";
import { FabricToolkit } from "./tools.ts";

const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

const agentKeyOf = (caller: AgentCaller) =>
  caller.principal._tag === "Thread"
    ? (`thread:${caller.principal.threadId}` as const)
    : (`client:${caller.principal.clientId}` as const);

const noSink: BoardSink = { publish: () => Effect.void, remove: () => Effect.void };

/** The tool list the server registered, noted by the `/mcp` visibility filter on its first request. */
const registeredTools = Effect.gen(function* () {
  const service = yield* FabricService;
  return service.knownTools();
});

const jobDeps = Effect.fn("Fabric.handlers.jobDeps")(function* (
  caller: AgentCaller,
  scope: JobDeps["scope"],
  tools: ReadonlyArray<PreludeTool>,
) {
  const service = yield* FabricService;
  const registry = yield* Effect.serviceOption(MissionRunRegistry);
  const orchestrator = yield* Effect.serviceOption(OrchestratorMcpService);
  const threadId = caller.principal._tag === "Thread" ? caller.principal.threadId : null;
  return {
    service,
    sink: Option.isSome(registry)
      ? { publish: registry.value.publish, remove: registry.value.remove }
      : noSink,
    orchestrator: Option.getOrUndefined(orchestrator),
    scope,
    registeredTools: tools,
    // Stage 1B hook: supply Keystone Cloud invoker here for sheet/API tools.
    keystone: undefined,
    callerPersonaId: threadId === null ? null : (service.bindings.personaOf(threadId)?.id ?? null),
    nowMs: Clock.currentTimeMillis,
    newId: () => SecureRandom.uuidV4Unsafe().replaceAll("-", "").slice(0, 12),
  } satisfies JobDeps;
});

interface ActionFields {
  readonly toolName: string;
  readonly operation: string;
  readonly risk: RiskClass;
  readonly target: AgentAction["target"];
  readonly args: Record<string, JsonValue>;
  readonly preview: ActionPreview | null;
  readonly reversibility?: AgentAction["reversibility"];
}

const actionFor = Effect.fn("Fabric.handlers.actionFor")(function* (
  caller: AgentCaller,
  fields: ActionFields,
) {
  const id = SecureRandom.uuidV4Unsafe().replaceAll("-", "");
  return {
    stepId: ActionStepId.make(`step_${id}`),
    runId: null,
    agent: agentKeyOf(caller),
    toolName: fields.toolName,
    operation: fields.operation,
    target: fields.target,
    risk: fields.risk,
    reversibility: fields.reversibility ?? "reversible",
    argsRedacted: fields.args,
    preview: fields.preview,
    declaredOrigins: [],
    requestedAt: iso(yield* Clock.currentTimeMillis) as never,
  } satisfies AgentAction;
});

const sheetLabel = (input: SheetRunInput) =>
  input.source._tag === "Csv"
    ? input.source.path
    : `Google Sheet ${input.source.spreadsheetId} ${input.source.range}`;

const handlers = {
  persona_list: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("persona_list");
      const pipeline = yield* ActionPipeline;
      const service = yield* FabricService;
      const tools = yield* registeredTools;
      const action = yield* actionFor(caller, {
        toolName: "persona_list",
        operation: "list",
        risk: "read",
        target: { _tag: "None" },
        args: {},
        preview: null,
      });
      return yield* pipeline.run(caller, action, () =>
        Effect.succeed(
          service.personas(tools.map((tool) => tool.name)).map((entry) => ({
            id: entry.persona.id,
            name: entry.persona.name,
            description: entry.persona.description,
            available: entry.available,
            tools: entry.tools,
            speed: entry.persona.policy.speed,
            maxRiskWithoutAsking: entry.persona.policy.maxRiskWithoutAsking,
            alwaysAsk: entry.persona.policy.alwaysAsk,
          })),
        ),
      );
    }),
  ),
  agent_spawn: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller, scope } = yield* resolveCaller("agent_spawn");
      const pipeline = yield* ActionPipeline;
      const tools = yield* registeredTools;
      const deps = yield* jobDeps(caller, scope, tools);
      const action = yield* actionFor(caller, {
        toolName: "agent_spawn",
        operation: "spawn",
        risk: "read",
        target: { _tag: "None" },
        args: { persona: input.persona, children: input.tasks.length },
        preview: null,
      });
      return yield* pipeline.run(caller, action, () =>
        startSpawn(deps, {
          parentRunId: input.parentRunId ?? AgentRunId.make("none"),
          persona: input.persona,
          tasks: input.tasks,
          budgetUsd: input.budgetUsd ?? null,
          provider: input.provider ?? null,
        }),
      );
    }),
  ),
  agent_merge: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller, scope } = yield* resolveCaller("agent_merge");
      const pipeline = yield* ActionPipeline;
      const deps = yield* jobDeps(caller, scope, []);
      const action = yield* actionFor(caller, {
        toolName: "agent_merge",
        operation: input.cancel === true ? "cancel" : "merge",
        risk: "read",
        target: { _tag: "None" },
        args: { runId: input.runId },
        preview: null,
      });
      return yield* pipeline.run(caller, action, () =>
        mergeJob(deps, {
          runId: input.runId,
          waitMs: input.waitMs ?? 0,
          cancel: input.cancel === true,
        }),
      );
    }),
  ),
  sheet_run: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller, scope } = yield* resolveCaller("sheet_run");
      if (caller.readOnly)
        return yield* new FabricFailure({
          reason: "no-thread",
          detail: "This client was approved for read-only access; it cannot write a sheet.",
        });
      const pipeline = yield* ActionPipeline;
      const tools = yield* registeredTools;
      const deps = yield* jobDeps(caller, scope, tools);
      const full: SheetRunInput = {
        ...input,
        concurrency: Math.max(1, Math.floor(input.concurrency ?? 4)),
      };
      const action = yield* actionFor(caller, {
        toolName: "sheet_run",
        operation: "write-results",
        risk: "submit",
        reversibility: "compensable",
        target:
          input.source._tag === "Csv"
            ? { _tag: "File", path: input.source.path }
            : { _tag: "Keystone", tool: "sheets_write", client: null },
        args: {
          persona: input.persona,
          columns: [...input.resultColumns],
          concurrency: full.concurrency,
        },
        preview: {
          summary: `Write ${input.resultColumns.join(", ")}, a status and a receipt into each row of ${sheetLabel(full)}`,
          recipients: [],
          body: null,
          amount: null,
          target: sheetLabel(full).slice(0, 2_000),
        },
      });
      return yield* pipeline.run(caller, action, () => startSheet(deps, full));
    }),
  ),
  compete: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller, scope } = yield* resolveCaller("compete");
      const pipeline = yield* ActionPipeline;
      const tools = yield* registeredTools;
      const deps = yield* jobDeps(caller, scope, tools);
      const readOnly = input.readOnly !== false;
      const contest: CompeteInput = {
        task: input.task,
        readOnly,
        contenders: input.contenders.map((contender) => ({
          persona: contender.persona,
          choice: {
            _tag: "Model" as const,
            providerInstanceId: contender.provider ?? ProviderInstanceId.make("pi"),
            model: contender.model ?? "morph/morph-dsv41flash-1017",
          },
        })),
      };
      const action = yield* actionFor(caller, {
        toolName: "compete",
        operation: readOnly ? "compete-read" : "compete-write",
        risk: readOnly ? "read" : "submit",
        target: { _tag: "None" },
        args: { contenders: input.contenders.length, readOnly },
        preview: null,
      });
      return yield* pipeline.run(caller, action, () => startCompete(deps, contest));
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof FabricToolkit.tools>;

export const layerTools = McpToolAccess.toLayer(FabricToolkit, handlers);
