import { describe, expect, it } from "vite-plus/test";

import { personaCommandProvider } from "./commandProvider";
import { fixtureFeed, FIXTURE_NOW } from "./fanoutFixture";
import {
  countRows,
  groupFanouts,
  resumeText,
  rowStatus,
  stripJobs,
  type FanoutRow,
} from "./fanoutModel";
import { FALLBACK_PERSONAS, matchPersonas } from "./personaCatalog";
import { getActivePersona, setActivePersona } from "./personaStore";

describe("fan-out model", () => {
  it("groups a parent run with its children and counts every state", () => {
    const jobs = groupFanouts(fixtureFeed());
    expect(jobs).toHaveLength(1);
    const job = jobs[0]!;
    expect(job.title).toBe("Sheet");
    expect(job.rows).toHaveLength(20);
    expect(job.counts).toEqual({
      total: 20,
      queued: 2,
      working: 7,
      waiting: 1,
      done: 9,
      failed: 1,
    });
    expect(job.machines).toEqual({ pc: 16, lewis: 4 });
    expect(job.costUsd).toBeCloseTo(0.0494, 4);
    expect(job.prefixTokens).toBe(5120);
  });

  it("orders rows by run number, not text", () => {
    const rows = groupFanouts(fixtureFeed())[0]!.rows.map((row) => row.runId);
    expect(rows.slice(0, 3)).toEqual(["fab_a1b2c3d4_r1", "fab_a1b2c3d4_r2", "fab_a1b2c3d4_r3"]);
    expect(rows.at(-1)).toBe("fab_a1b2c3d4_r20");
  });

  it("ignores runs that are not fan-outs", () => {
    const feed = fixtureFeed();
    const other = {
      ...feed,
      runs: feed.runs.map((run) => ({
        ...run,
        runId: run.runId.replace("fab_", "run_"),
        parentRunId: run.parentRunId?.replace("fab_", "run_") ?? null,
      })),
      snapshot: {
        ...feed.snapshot,
        workers: feed.snapshot.workers.map((worker) => ({
          ...worker,
          runId: worker.runId?.replace("fab_", "run_") ?? null,
          parentRunId: worker.parentRunId?.replace("fab_", "run_") ?? null,
        })),
      },
    } as unknown as typeof feed;
    expect(groupFanouts(other)).toHaveLength(0);
  });

  it("keeps a finished job on the strip for one minute", () => {
    const job = {
      ...groupFanouts(fixtureFeed())[0]!,
      state: "finished" as const,
      finishedAt: new Date(FIXTURE_NOW - 30_000).toISOString(),
    };
    expect(stripJobs([job], FIXTURE_NOW)).toHaveLength(1);
    expect(stripJobs([job], FIXTURE_NOW + 40_000)).toHaveLength(0);
  });

  it("reads queued, paused and failed rows", () => {
    const base: FanoutRow = {
      runId: "r",
      label: "x",
      state: "snoozed",
      step: null,
      machine: "pc",
      model: null,
      costUsd: null,
      resumesAt: null,
      pendingAsks: 0,
    };
    expect(rowStatus(base)).toBe("queued");
    expect(rowStatus({ ...base, state: "rate-limited" })).toBe("paused");
    expect(rowStatus({ ...base, state: "blocked" })).toBe("failed");
    expect(countRows([base, { ...base, state: "working" }]).queued).toBe(1);
    expect(resumeText(new Date(FIXTURE_NOW + 12_000).toISOString(), FIXTURE_NOW)).toBe(
      "Resumes in 12 s",
    );
    expect(resumeText(new Date(FIXTURE_NOW + 300_000).toISOString(), FIXTURE_NOW)).toBe(
      "Resumes in 5 min",
    );
    expect(resumeText(null, FIXTURE_NOW)).toBeNull();
  });
});

describe("personas in the command bar", () => {
  it("lists every persona for a bare slash and narrows by text", () => {
    expect(matchPersonas(FALLBACK_PERSONAS, "")).toHaveLength(6);
    expect(matchPersonas(FALLBACK_PERSONAS, "seo").map((persona) => persona.id)).toEqual([
      "seo-auditor",
    ]);
    expect(matchPersonas(FALLBACK_PERSONAS, "book").map((persona) => persona.id)).toEqual([
      "bookkeeper",
    ]);
    expect(matchPersonas(FALLBACK_PERSONAS, "outreach")[0]?.id).toBe("outreach-drafter");
    expect(matchPersonas(FALLBACK_PERSONAS, "zzz")).toHaveLength(0);
    expect(matchPersonas(FALLBACK_PERSONAS, "money")[0]?.id).toBe("bookkeeper");
  });

  it("answers only a query that starts with a slash, and a pick sets the active persona", async () => {
    const context = { windowId: "w1" as never, signal: new AbortController().signal };
    expect(await personaCommandProvider.search({ ...context, query: "seo" })).toEqual([]);
    const results = await personaCommandProvider.search({ ...context, query: "/book" });
    expect(results.map((result) => result.title)).toEqual(["Bookkeeper"]);
    expect(results[0]!.badge).toBe("Careful");
    expect(results[0]!.subtitle).toContain("Always asks: money, people");
    await results[0]!.run();
    expect(getActivePersona()).toBe("bookkeeper");
    setActivePersona("default");
    const all = await personaCommandProvider.search({ ...context, query: "/" });
    expect(all).toHaveLength(6);
    const scores = all.map((result) => result.score);
    expect(scores).toEqual(scores.toSorted((a, b) => b - a));
  });
});
