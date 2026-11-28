import { RUN_STATES, cacheCeilingHitRate } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { demoFeed } from "./feed/demoFeed";
import {
  FINISHED_LEAVES_MS,
  cacheVerdict,
  countWorkers,
  officeWorkers,
  runCeiling,
  sortByUrgency,
} from "./feed/model";
import {
  CELL_H,
  CELL_W,
  SEAT_TOP,
  layoutOffice,
  pointAlong,
  walkRoute,
} from "./office/officeLayout";
import { groupOffice, homePositions, planSeats, readingOrder } from "./office/officeModel";
import { packRuns } from "./views/TimelineView";
import { cacheRows } from "./views/CacheView";
import { benchTable } from "./views/BenchView";

const NOW = Date.parse("2026-11-17T15:00:00.000Z");

describe("demo feed", () => {
  it("covers every worker state", () => {
    const states = new Set(
      demoFeed({ now: NOW, count: 40 }).snapshot.workers.map((worker) => worker.state),
    );
    expect([...states].toSorted()).toEqual([...RUN_STATES].toSorted());
  });
});

describe("office layout", () => {
  const feed = demoFeed({ now: NOW, count: 40 });
  const workers = feed.snapshot.workers;
  const groups = groupOffice(workers);

  it.each([16 / 10, 1.9, 1.3])(
    "seats 40 workers inside their own rooms without overlap at aspect %s",
    (aspect) => {
      const layout = layoutOffice(groups, aspect);
      expect(layout.seatByAgent.size).toBe(40);
      for (const worker of workers) {
        const seat = layout.seatByAgent.get(worker.agent)!;
        const room = layout.rooms.find((entry) => entry.id === worker.machine)!;
        expect(seat.x - CELL_W / 2).toBeGreaterThanOrEqual(room.x);
        expect(seat.x + CELL_W / 2).toBeLessThanOrEqual(room.x + room.w);
        expect(seat.y - SEAT_TOP).toBeGreaterThanOrEqual(room.y);
        expect(seat.y - SEAT_TOP + CELL_H).toBeLessThanOrEqual(room.y + room.h);
      }
      const seats = layout.seats;
      for (const [index, a] of seats.entries())
        for (const b of seats.slice(index + 1))
          expect(Math.abs(a.x - b.x) >= CELL_W || Math.abs(a.y - b.y) >= CELL_H).toBe(true);
      for (const [index, a] of layout.rooms.entries())
        for (const b of layout.rooms.slice(index + 1))
          expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(
            true,
          );
      const ratio = layout.width / layout.height;
      expect(Math.abs(Math.log(ratio / aspect))).toBeLessThan(0.45);
    },
  );

  it("keeps seats stable when states change and seats children beside their parents", () => {
    const flipped = workers.map((worker, index) =>
      index % 3 === 0 ? { ...worker, state: "failed" as const } : worker,
    );
    expect(groupOffice(flipped)).toEqual(groups);
    for (const worker of workers.filter((entry) => entry.parentRunId)) {
      const parent = workers.find((entry) => entry.runId === worker.parentRunId)!;
      if (parent.machine !== worker.machine) continue;
      const seats = groups[worker.machine];
      expect(seats.indexOf(worker.agent) - seats.indexOf(parent.agent)).toBe(1);
    }
  });

  it("keeps desks when a worker leaves and gives the free desk to the next newcomer", () => {
    const first = planSeats(null, workers);
    const leaving = workers.find((worker) => worker.machine === "pc" && !worker.parentRunId)!;
    const without = workers.filter((worker) => worker.agent !== leaving.agent);
    const second = planSeats(first, without);
    const index = first.pc.indexOf(leaving.agent);
    expect(second.pc[index]).toBeNull();
    for (const [seat, agent] of first.pc.entries())
      if (seat !== index) expect(second.pc[seat]).toBe(agent);
    const newcomer = { ...leaving, agent: "persona:newcomer" as typeof leaving.agent, runId: null };
    const third = planSeats(second, [...without, newcomer]);
    expect(third.pc[index]).toBe("persona:newcomer");
    const many = without.filter(
      (worker) => worker.machine !== "pc" || first.pc.indexOf(worker.agent) % 2 === 0,
    );
    expect(planSeats(second, many).pc).not.toContain(null);
  });

  it("sends waiting workers to Will's queue and rate-limited ones to the break room", () => {
    const layout = layoutOffice(groups, 1.6);
    const homes = homePositions(layout, workers, readingOrder(groups));
    const you = layout.rooms.find((room) => room.id === "you")!;
    const brk = layout.rooms.find((room) => room.id === "break")!;
    for (const worker of workers) {
      const home = homes.get(worker.agent)!;
      const room = layout.roomOf(home);
      if (worker.state === "waiting-on-human") expect(room?.id).toBe(you.id);
      else if (worker.state === "rate-limited") expect(room?.id).toBe(brk.id);
      else expect(room?.id).toBe(worker.machine);
    }
  });

  it("walks along corridors from a desk to the inbox", () => {
    const layout = layoutOffice(groups, 1.6);
    const seat = layout.seats[0]!;
    const route = walkRoute(layout, { x: seat.x, y: seat.y + 30 }, layout.queueSlot(0));
    expect(route[0]).toEqual({ x: seat.x, y: seat.y + 30 });
    expect(route.at(-1)).toEqual(layout.queueSlot(0));
    expect(route.some((point) => point.x === layout.spineX)).toBe(true);
    expect(pointAlong(route, 0.5)).not.toEqual(route[0]);
  });
});

describe("model", () => {
  it("colors a run red only below its ceiling or when its prelude changed", () => {
    const ceiling = cacheCeilingHitRate(5_000, 360);
    expect(ceiling).toBeCloseTo(4_608 / 5_360);
    expect(cacheVerdict(ceiling - 0.01, ceiling, false)).toBe("at-ceiling");
    expect(cacheVerdict(ceiling - 0.05, ceiling, false)).toBe("below-ceiling");
    expect(cacheVerdict(0.99, ceiling, true)).toBe("prelude-changed");
    expect(cacheVerdict(null, ceiling, false)).toBe("unknown");
    expect(runCeiling({ prefixTokens: 200_000, newTokensPerTurn: 1_000 })).toBeGreaterThan(0.99);
  });

  it("counts asks and sorts by what needs Will first", () => {
    const workers = demoFeed({ now: NOW }).snapshot.workers;
    const counts = countWorkers(workers);
    expect(counts.waiting).toBe(2);
    expect(counts.asks).toBe(3);
    expect(sortByUrgency(workers)[0]?.state).toBe("waiting-on-human");
  });

  it("lets finished workers leave the office after ten minutes", () => {
    const feed = demoFeed({ now: NOW });
    const finished = feed.snapshot.workers.filter((worker) => worker.state === "finished");
    expect(finished.length).toBeGreaterThan(0);
    expect(officeWorkers(feed, NOW).length).toBe(feed.snapshot.workers.length);
    const later = officeWorkers(feed, NOW + FINISHED_LEAVES_MS + 5 * 60_000);
    expect(later.some((worker) => worker.state === "finished")).toBe(false);
  });

  it("packs overlapping runs into rows", () => {
    const feed = demoFeed({ now: NOW, count: 40 });
    const placed = packRuns(
      feed.runs.filter((run) => run.machine === "pc"),
      NOW,
      NOW - 86_400_000,
    );
    for (const a of placed)
      for (const b of placed)
        if (a !== b && a.row === b.row) expect(a.end <= b.start || b.end <= a.start).toBe(true);
  });

  it("lists runs under their ceiling first and folds bench nights", () => {
    const rows = cacheRows(demoFeed({ now: NOW, count: 24 }));
    expect(rows[0]?.verdict).toBe("prelude-changed");
    expect(rows.some((row) => row.verdict === "below-ceiling")).toBe(true);
    const table = benchTable(demoFeed({ now: NOW }).bench);
    expect(table.nights).toHaveLength(30);
    expect(table.rows.every((row) => row.nights.length === 30)).toBe(true);
  });
});
