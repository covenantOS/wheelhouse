// @effect-diagnostics nodeBuiltinImport:off -- the prelude directory is a checked-in folder resolved once at start.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  PersonaId,
  type AgentRunId,
  type BuiltPrelude,
  type Persona,
  type PreludeMemory,
  type PreludeTool,
  type WheelhouseMachine,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { BoardCounts, JobBoard } from "./board.ts";
import type { RoutingEntry, RoutingTable } from "./compete.ts";
import {
  makeExposureRegistry,
  makePersonaBindings,
  type ExposureRegistry,
  type PersonaBindings,
} from "./exposure.ts";
import { buildPrelude, preludeInputFromFile } from "./prelude.ts";
import {
  BUILT_IN_PERSONAS,
  findPersona,
  loadPersonas,
  personaToolNames,
  type LoadedPersona,
} from "./personas.ts";
import { BUNDLED_PRELUDES } from "./bundledPreludes.ts";
import { registerPersonaLookup } from "./personaLookup.ts";
import { makePreludeGuard, type PreludeGuard } from "./promptLayout.ts";
import { unverifiedSource, type VerificationSource } from "./threadWorkers.ts";

export type JobKind = "spawn" | "sheet" | "compete";

export interface JobRecord {
  readonly runId: AgentRunId;
  readonly kind: JobKind;
  readonly title: string;
  readonly persona: PersonaId;
  readonly startedAt: number;
  readonly board: JobBoard;
  readonly done: Deferred.Deferred<unknown>;
  readonly cancel: Effect.Effect<void>;
  finishedAt: number | null;
  result: unknown;
}

export interface JobSummary {
  readonly runId: AgentRunId;
  readonly kind: JobKind;
  readonly title: string;
  readonly persona: string;
  readonly startedAt: number;
  readonly finishedAt: number | null;
  readonly counts: BoardCounts;
}

export interface PersonaListing {
  readonly persona: Persona;
  readonly available: boolean;
  readonly tools: ReadonlyArray<string>;
}

export interface FabricServiceShape {
  readonly personas: (registeredTools: ReadonlyArray<string>) => ReadonlyArray<PersonaListing>;
  readonly persona: (id: string) => LoadedPersona | undefined;
  /** Built once per persona on first use and frozen, so every child gets identical bytes (2.2). */
  readonly preludeFor: (
    id: string,
    registered: ReadonlyArray<PreludeTool>,
  ) => BuiltPrelude | undefined;
  readonly exposure: ExposureRegistry;
  readonly bindings: PersonaBindings;
  readonly guard: PreludeGuard;
  readonly verification: VerificationSource;
  readonly routing: RoutingTable & { readonly entries: () => ReadonlyArray<RoutingEntry> };
  readonly lewisEnvironmentId: string | undefined;
  readonly addJob: (job: JobRecord) => Effect.Effect<void>;
  readonly job: (runId: string) => JobRecord | undefined;
  readonly jobs: Effect.Effect<ReadonlyArray<JobSummary>>;
  readonly machines: ReadonlyArray<WheelhouseMachine>;
  /** The tool list the server registered, noted once on first sight and frozen (2.2 rule 4). */
  readonly noteTools: (tools: ReadonlyArray<PreludeTool>) => void;
  readonly knownTools: () => ReadonlyArray<PreludeTool>;
  /** Stops every running fan-out; the Stop path calls it. */
  readonly cancelAll: Effect.Effect<void>;
}

export class FabricService extends Context.Service<FabricService, FabricServiceShape>()(
  "t3/fork/fabric/FabricService",
) {}

const MAX_JOBS = 64;

/**
 * The checkout's fork/preludes when the server runs from source (or SLP_BROWSER_PRELUDE_DIR);
 * null in a bundled server, which uses the preludes built into it (bundledPreludes.ts).
 */
const defaultPreludeDirectory = (): string | null => {
  const configured = process.env.SLP_BROWSER_PRELUDE_DIR;
  if (configured !== undefined && configured !== "") return configured;
  const checkout = NodePath.resolve(import.meta.dirname, "../../../../../fork/preludes");
  return NodeFS.existsSync(checkout) ? checkout : null;
};

export interface FabricServiceOptions {
  readonly preludeDirectory?: string;
  readonly memory?: ReadonlyArray<PreludeMemory>;
  readonly verification?: VerificationSource;
  readonly lewisEnvironmentId?: string | undefined;
}

export function makeFabricService(options: FabricServiceOptions = {}): FabricServiceShape {
  const loaded =
    options.preludeDirectory === undefined
      ? loadPersonas(defaultPreludeDirectory(), BUILT_IN_PERSONAS, BUNDLED_PRELUDES)
      : loadPersonas(options.preludeDirectory);
  const memory = options.memory ?? [];
  const built = new Map<string, BuiltPrelude>();
  const jobs = new Map<string, JobRecord>();
  const routed: RoutingEntry[] = [];
  const guard = makePreludeGuard();
  const bindings = makePersonaBindings();
  let noted: ReadonlyArray<PreludeTool> = [];
  registerPersonaLookup((threadId) => bindings.personaOf(threadId));
  return {
    personas: (registeredTools) =>
      loaded.map((entry) => ({
        persona: entry.persona,
        available: entry.preludeText !== null,
        tools: personaToolNames(entry.persona, registeredTools),
      })),
    persona: (id) => findPersona(loaded, id),
    preludeFor: (id, registered) => {
      const existing = built.get(id);
      if (existing !== undefined) return existing;
      const entry = findPersona(loaded, id);
      if (entry === undefined || entry.preludeText === null) return undefined;
      const allowed = new Set(
        personaToolNames(
          entry.persona,
          registered.map((tool) => tool.name),
        ),
      );
      const prelude = buildPrelude(
        preludeInputFromFile(
          entry.persona.id,
          entry.preludeText,
          registered.filter((tool) => allowed.has(tool.name)),
          memory,
        ),
      );
      built.set(id, prelude);
      return prelude;
    },
    exposure: makeExposureRegistry(),
    bindings,
    guard,
    verification: options.verification ?? unverifiedSource,
    routing: {
      record: (entries) => Effect.sync(() => void routed.push(...entries.slice(0, 64))),
      entries: () => routed.slice(-512),
    },
    lewisEnvironmentId: options.lewisEnvironmentId ?? process.env.SLP_BROWSER_LEWIS_ENVIRONMENT_ID,
    addJob: (job) =>
      Effect.sync(() => {
        jobs.set(job.runId, job);
        for (const oldest of jobs.keys()) {
          if (jobs.size <= MAX_JOBS) break;
          if (jobs.get(oldest)?.finishedAt === null) continue;
          jobs.delete(oldest);
        }
      }),
    job: (runId) => jobs.get(runId),
    jobs: Effect.gen(function* () {
      const summaries: JobSummary[] = [];
      for (const job of jobs.values()) {
        summaries.push({
          runId: job.runId,
          kind: job.kind,
          title: job.title,
          persona: job.persona,
          startedAt: job.startedAt,
          finishedAt: job.finishedAt,
          counts: yield* job.board.counts,
        });
      }
      return summaries.toSorted((left, right) => right.startedAt - left.startedAt);
    }),
    machines: ["pc", "lewis"],
    noteTools: (tools) => {
      if (noted.length === 0 && tools.length > 0)
        noted = tools.toSorted((a, b) => (a.name < b.name ? -1 : 1));
    },
    knownTools: () => noted,
    cancelAll: Effect.suspend(() =>
      Effect.forEach(
        [...jobs.values()].filter((job) => job.finishedAt === null),
        (job) => job.cancel,
        { discard: true },
      ),
    ),
  };
}

export const layer = Layer.sync(FabricService, () => makeFabricService());
