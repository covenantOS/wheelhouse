// @effect-diagnostics nodeBuiltinImport:off -- the sheet test uses a scratch directory.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import { AgentRunId, PersonaId, ProviderInstanceId, type PreludeTool } from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";

import type { McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import type { OrchestratorMcpServiceShape } from "../../mcp/OrchestratorMcpService.ts";
import type { MissionRunRecord } from "../mission/MissionRunRegistry.ts";
import { makeFabricService } from "./FabricService.ts";
import {
  FabricFailure,
  mergeJob,
  startCompete,
  startSheet,
  startSpawn,
  type JobDeps,
} from "./jobs.ts";
import { parseCsv } from "./sheet.ts";
import { splitChildPrompt } from "./promptLayout.ts";
import type { VerificationSource } from "./threadWorkers.ts";

const PRELUDES = NodePath.resolve(import.meta.dirname, "../../../../../fork/preludes");

const TOOLS: ReadonlyArray<PreludeTool> = [
  "page_map",
  "browser_tabs",
  "browser_request_tab",
  "browser_act",
  "site_tools",
  "business_card",
  "human_ask",
].map((name) => ({
  name,
  description: `The ${name} tool.`,
  inputSchema: { type: "object", properties: { value: { type: "string" } } },
}));

interface Delegated {
  readonly task: string;
  readonly title?: string | undefined;
  readonly target?: { providerInstanceId?: string; model?: string } | undefined;
}

const makeHarness = (options: {
  readonly final?: (index: number) => string;
  readonly pollsBeforeDone?: number;
  readonly verification?: VerificationSource;
  readonly callerPersonaId?: string | null;
  readonly thread?: boolean;
}) => {
  const records = new Map<string, MissionRunRecord>();
  const delegated: Delegated[] = [];
  const statuses = new Map<string, number>();
  const bound: Array<{ threadId: string; during: boolean }> = [];
  const service = makeFabricService({
    preludeDirectory: PRELUDES,
    verification: options.verification ?? {
      independent: true,
      counts: () => Effect.succeed({ passed: 2, failed: 0, unchecked: 0 }),
    },
  });
  let next = 0;
  const orchestrator = {
    delegateTask: (_scope: unknown, input: Delegated & { clientRequestId?: string }) =>
      Effect.sync(() => {
        const index = next++;
        delegated.push(input);
        statuses.set(`task-${index}`, 0);
        return {
          taskId: `task-${index}`,
          childThreadId: `child-${index}`,
          status: "running",
          model: input.target?.model ?? null,
          summary: null,
          latestTerminalSummary: null,
          hasPendingQuestion: false,
          pendingApproval: null,
        };
      }),
    taskStatus: (_scope: unknown, taskId: string) =>
      Effect.sync(() => {
        const polls = (statuses.get(taskId) ?? 0) + 1;
        statuses.set(taskId, polls);
        const index = Number(taskId.slice(5));
        bound.push({
          threadId: `child-${index}`,
          during: service.bindings.personaOf(`child-${index}`) !== undefined,
        });
        const done = polls >= (options.pollsBeforeDone ?? 1);
        return {
          taskId,
          childThreadId: `child-${index}`,
          status: done ? "completed" : "running",
          summary: done ? null : "reading the page",
          latestTerminalSummary: done ? (options.final?.(index) ?? `child ${index} done`) : null,
          hasPendingQuestion: false,
          pendingApproval: null,
        };
      }),
    cancelTask: () => Effect.succeed({ taskId: "x", status: "cancelled" }),
  } as unknown as OrchestratorMcpServiceShape;
  let clock = 1_000;
  const deps: JobDeps = {
    service,
    sink: {
      publish: (record) => Effect.sync(() => void records.set(record.bar.runId, record)),
      remove: (runId) => Effect.sync(() => void records.delete(runId)),
    },
    orchestrator,
    scope: {
      environmentId: "env-1",
      thread:
        options.thread === false
          ? undefined
          : { threadId: "parent", providerSessionId: "s1", providerInstanceId: "pi" },
      client: undefined,
    } as unknown as McpInvocationScope,
    registeredTools: TOOLS,
    keystone: undefined,
    callerPersonaId: options.callerPersonaId ?? null,
    nowMs: Effect.sync(() => (clock += 10)),
    newId: (() => {
      let id = 0;
      return () => `job${++id}`;
    })(),
  };
  return { deps, service, records, delegated, bound };
};

const spawnInput = (
  persona: string,
  tasks: ReadonlyArray<{ brief: string; tabId: string | null }>,
) => ({
  parentRunId: AgentRunId.make("parent-run"),
  persona: PersonaId.make(persona),
  tasks,
  budgetUsd: null,
  provider: null,
});

describe("agent_spawn", () => {
  it.effect("starts one thread per task, all with one byte-identical prelude prefix", () =>
    Effect.gen(function* () {
      const { deps, delegated, records, bound } = makeHarness({ pollsBeforeDone: 2 });
      const started = yield* startSpawn(
        deps,
        spawnInput("seo-auditor", [
          { brief: "Audit acme.example", tabId: "tab-1" },
          { brief: "Audit beta.example", tabId: "tab-2" },
          { brief: "Audit gamma.example", tabId: null },
        ]),
      );
      expect(started.children).toHaveLength(3);
      yield* TestClock.adjust(Duration.seconds(20));
      const merged = yield* mergeJob(deps, {
        runId: started.jobRunId,
        waitMs: 1_000,
        cancel: false,
      });
      expect(merged.state).toBe("finished");
      expect(merged.counts).toMatchObject({ total: 3, done: 3, failed: 0 });
      const prefixes = delegated.map((entry) => splitChildPrompt(entry.task)!.prefix);
      expect(new Set(prefixes).size).toBe(1);
      expect(prefixes[0]).toContain("You are the SEO auditor");
      const tails = delegated.map((entry) => splitChildPrompt(entry.task)!.tail);
      expect(new Set(tails).size).toBe(3);
      expect(tails[0]).toContain("tab: tab-1");
      expect(delegated[0]!.target).toMatchObject({
        providerInstanceId: "pi",
        model: "morph/morph-dsv41flash-1017",
      });
      expect(bound.every((entry) => entry.during)).toBe(true);
      expect(records.get(started.jobRunId)!.worker.state).toBe("finished");
      expect(records.get(`${started.jobRunId}_1`)!.worker.parentRunId).toBe(started.jobRunId);
      expect(started.preludeHash).toMatch(/^[0-9a-f]{64}$/);
      const results = merged.result as ReadonlyArray<{ text: string; verified: boolean }>;
      expect(results.map((entry) => entry.verified)).toEqual([true, true, true]);
    }),
  );

  it.effect("keeps the same prelude hash across jobs of one persona", () =>
    Effect.gen(function* () {
      const { deps } = makeHarness({});
      const first = yield* startSpawn(
        deps,
        spawnInput("researcher", [{ brief: "a", tabId: null }]),
      );
      const second = yield* startSpawn(
        deps,
        spawnInput("researcher", [{ brief: "b", tabId: null }]),
      );
      expect(second.preludeHash).toBe(first.preludeHash);
      const other = yield* startSpawn(
        deps,
        spawnInput("seo-auditor", [{ brief: "c", tabId: null }]),
      );
      expect(other.preludeHash).not.toBe(first.preludeHash);
      yield* TestClock.adjust(Duration.seconds(10));
    }),
  );

  it.effect("refuses a persona looser than the calling thread's", () =>
    Effect.gen(function* () {
      const { deps } = makeHarness({ callerPersonaId: "researcher" });
      const exit = yield* Effect.exit(
        startSpawn(deps, spawnInput("bookkeeper", [{ brief: "pay it", tabId: null }])),
      );
      expect(exit._tag).toBe("Failure");
      const error = yield* startSpawn(
        deps,
        spawnInput("bookkeeper", [{ brief: "x", tabId: null }]),
      ).pipe(Effect.flip);
      expect(error).toBeInstanceOf(FabricFailure);
      expect((error as FabricFailure).reason).toBe("persona-too-loose");
    }),
  );

  it.effect("refuses outside a thread and a persona whose prelude file is missing", () =>
    Effect.gen(function* () {
      const outside = makeHarness({ thread: false });
      const noThread = yield* startSpawn(
        outside.deps,
        spawnInput("researcher", [{ brief: "a", tabId: null }]),
      ).pipe(Effect.flip);
      expect((noThread as FabricFailure).reason).toBe("no-thread");
      const { deps } = makeHarness({});
      const emptyDirectory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fabric-empty-"));
      const missing = yield* startSpawn(
        { ...deps, service: makeFabricService({ preludeDirectory: emptyDirectory }) },
        spawnInput("seo-auditor", [{ brief: "a", tabId: null }]),
      ).pipe(Effect.flip);
      NodeFS.rmSync(emptyDirectory, { recursive: true, force: true });
      expect((missing as FabricFailure).reason).toBe("persona-unavailable");
      const unknown = yield* startSpawn(
        deps,
        spawnInput("nobody", [{ brief: "a", tabId: null }]),
      ).pipe(Effect.flip);
      expect((unknown as FabricFailure).reason).toBe("unknown-persona");
    }),
  );

  it.effect("rejects a provider the persona has no model for", () =>
    Effect.gen(function* () {
      const { deps } = makeHarness({});
      const error = yield* startSpawn(deps, {
        ...spawnInput("researcher", [{ brief: "a", tabId: null }]),
        provider: ProviderInstanceId.make("codex"),
      }).pipe(Effect.flip);
      expect((error as FabricFailure).reason).toBe("bad-provider");
    }),
  );

  it.effect("cancel stops the children and reports a finished job", () =>
    Effect.gen(function* () {
      const { deps } = makeHarness({ pollsBeforeDone: 999 });
      const started = yield* startSpawn(
        deps,
        spawnInput("researcher", [{ brief: "slow", tabId: null }]),
      );
      yield* TestClock.adjust(Duration.seconds(3));
      const running = yield* mergeJob(deps, { runId: started.jobRunId, waitMs: 0, cancel: false });
      expect(running.state).toBe("running");
      const cancelled = yield* mergeJob(deps, { runId: started.jobRunId, waitMs: 0, cancel: true });
      expect(cancelled.state).not.toBe("running");
    }),
  );
});

describe("sheet_run through the thread port", () => {
  it.effect("writes results and receipts for 20 rows", () =>
    Effect.gen(function* () {
      const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fabric-jobs-"));
      const path = NodePath.join(directory, "rows.csv");
      NodeFS.writeFileSync(
        path,
        `Company,Site\n${Array.from({ length: 20 }, (_, i) => `Co ${i},https://c${i}.example`).join("\n")}\n`,
        "utf8",
      );
      const { deps, delegated } = makeHarness({
        final: (index) =>
          `Checked.\n\`\`\`json\n{"Title ok":"yes","Top issue":"issue ${index}"}\n\`\`\``,
      });
      const started = yield* startSheet(deps, {
        source: { _tag: "Csv", path },
        template: "Audit {{Company}} at {{Site}}",
        resultColumns: ["Title ok", "Top issue"],
        persona: PersonaId.make("seo-auditor"),
        concurrency: 8,
      });
      expect(started.rows).toBe(20);
      yield* TestClock.adjust(Duration.seconds(60));
      const merged = yield* mergeJob(deps, {
        runId: started.jobRunId,
        waitMs: 1_000,
        cancel: false,
      });
      expect(merged.state).toBe("finished");
      expect(merged.counts).toMatchObject({ total: 20, done: 20 });
      const table = parseCsv(NodeFS.readFileSync(path, "utf8"));
      expect(table).toHaveLength(21);
      const header = table[0]!;
      const status = header.indexOf("Wheelhouse status");
      const receipt = header.indexOf("Wheelhouse receipt");
      expect(table.slice(1).every((row) => row[status] === "done")).toBe(true);
      expect(
        table
          .slice(1)
          .every((row) => /run fab_job1_r\d+ \| checks 2 passed 0 failed/.test(row[receipt]!)),
      ).toBe(true);
      expect(table[1]![header.indexOf("Top issue")]).toMatch(/^issue \d+$/);
      expect(delegated).toHaveLength(20);
      expect(new Set(delegated.map((entry) => splitChildPrompt(entry.task)!.prefix)).size).toBe(1);
      NodeFS.rmSync(directory, { recursive: true, force: true });
    }),
  );

  it.effect("fails at start, not later, for a missing file", () =>
    Effect.gen(function* () {
      const { deps } = makeHarness({});
      const error = yield* startSheet(deps, {
        source: { _tag: "Csv", path: "/nonexistent/rows.csv" },
        template: "Audit {{Company}}",
        resultColumns: ["Title ok"],
        persona: PersonaId.make("seo-auditor"),
        concurrency: 2,
      }).pipe(Effect.flip);
      expect((error as FabricFailure).reason).toBe("sheet");
    }),
  );
});

describe("compete through the thread port", () => {
  it.effect("keeps the contender whose checks passed", () =>
    Effect.gen(function* () {
      const verification: VerificationSource = {
        independent: true,
        counts: ({ threadId }) =>
          Effect.succeed(
            threadId === "child-1"
              ? { passed: 3, failed: 0, unchecked: 0 }
              : { passed: 0, failed: 2, unchecked: 0 },
          ),
      };
      const { deps, service } = makeHarness({ verification, final: (index) => `answer ${index}` });
      const started = yield* startCompete(deps, {
        task: "Read the pricing page title",
        readOnly: true,
        contenders: [
          {
            persona: PersonaId.make("researcher"),
            choice: {
              _tag: "Model",
              providerInstanceId: ProviderInstanceId.make("pi"),
              model: "morph/morph-dsv41flash-1017",
            },
          },
          {
            persona: PersonaId.make("researcher"),
            choice: {
              _tag: "Model",
              providerInstanceId: ProviderInstanceId.make("pi"),
              model: "morph/morph-kimik31",
            },
          },
        ],
      });
      yield* TestClock.adjust(Duration.seconds(10));
      const merged = yield* mergeJob(deps, {
        runId: started.jobRunId,
        waitMs: 1_000,
        cancel: false,
      });
      const result = merged.result as { winner: { model: string } | null; winnerText: string };
      expect(result.winner?.model).toBe("morph/morph-kimik31");
      expect(result.winnerText).toBe("answer 1");
      expect(service.routing.entries()).toHaveLength(2);
    }),
  );

  it.effect("refuses a writing contest without a clone service", () =>
    Effect.gen(function* () {
      const { deps } = makeHarness({});
      const started = yield* startCompete(deps, {
        task: "Change the title",
        readOnly: false,
        contenders: [
          { persona: PersonaId.make("researcher"), choice: { _tag: "NoModel" } },
          { persona: PersonaId.make("researcher"), choice: { _tag: "NoModel" } },
        ],
      });
      yield* TestClock.adjust(Duration.seconds(5));
      const merged = yield* mergeJob(deps, {
        runId: started.jobRunId,
        waitMs: 1_000,
        cancel: false,
      });
      expect(JSON.stringify(merged.result)).toContain("needs cloned state");
      const fiber = yield* Effect.forkChild(Effect.void);
      yield* Fiber.join(fiber);
    }),
  );
});
