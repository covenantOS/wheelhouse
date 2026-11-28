import type { MissionWorker, WheelhouseMachine } from "@t3tools/contracts";

import { MACHINES } from "../feed/model";
import type { OfficeGroups, OfficeLayout, Point } from "./officeLayout";
import { WORKER_DY } from "./officeLayout";

/** Seat order per room: stable across state changes, with each spawned child beside its parent. */
export function groupOffice(
  workers: ReadonlyArray<MissionWorker>,
): Record<WheelhouseMachine, string[]> {
  const groups = { pc: [], mac: [], lewis: [], cloud: [] } as Record<WheelhouseMachine, string[]>;
  const byRun = new Map<string, MissionWorker>();
  for (const worker of workers) if (worker.runId) byRun.set(worker.runId, worker);
  const rootOf = (worker: MissionWorker): MissionWorker => {
    let current = worker;
    const seen = new Set<string>();
    while (current.parentRunId && byRun.has(current.parentRunId) && !seen.has(current.agent)) {
      seen.add(current.agent);
      const parent = byRun.get(current.parentRunId)!;
      if (parent.machine !== worker.machine) break;
      current = parent;
    }
    return current;
  };
  const depth = (worker: MissionWorker) => {
    let count = 0;
    let current = worker;
    while (current.parentRunId && byRun.has(current.parentRunId) && count < 8) {
      current = byRun.get(current.parentRunId)!;
      count += 1;
    }
    return count;
  };
  const keyed = workers.map((worker) => {
    const root = rootOf(worker);
    return {
      worker,
      sort: `${root.label}\u0000${root.agent}\u0000${String(depth(worker)).padStart(2, "0")}\u0000${worker.agent}`,
    };
  });
  keyed.sort((a, b) => a.sort.localeCompare(b.sort));
  for (const { worker } of keyed) groups[worker.machine].push(worker.agent);
  return groups;
}

export function groupsKey(groups: OfficeGroups): string {
  return MACHINES.map(
    (machine) => `${machine}:${groups[machine].map((agent) => agent ?? "").join(",")}`,
  ).join("|");
}

/** Office reading order: rooms PC, Mac, Lewis, Cloud, then seat order. The keyboard list follows it. */
export function readingOrder(groups: OfficeGroups): string[] {
  return MACHINES.flatMap((machine) =>
    groups[machine].filter((agent): agent is string => agent !== null),
  );
}

const MAX_EMPTY_DESKS = 3;

/**
 * Keeps everyone at the desk they had: a worker who leaves leaves an empty desk, the next
 * newcomer on that machine takes the first free one (a spawned child takes the one beside its
 * parent when free), and a room is only re-seated from scratch once it has too many empty desks.
 */
export function planSeats(
  previous: OfficeGroups | null,
  workers: ReadonlyArray<MissionWorker>,
): OfficeGroups {
  const ideal = groupOffice(workers);
  if (previous === null) return ideal;
  const byAgent = new Map(workers.map((worker) => [worker.agent, worker]));
  const byRun = new Map(
    workers.flatMap((worker) => (worker.runId ? [[worker.runId, worker.agent] as const] : [])),
  );
  const next = {} as Record<WheelhouseMachine, Array<string | null>>;
  for (const machine of MACHINES) {
    const wanted = new Set(ideal[machine]);
    const seats = previous[machine].map((agent) =>
      agent !== null && wanted.has(agent) ? agent : null,
    );
    const placed = new Set(seats.filter((agent): agent is string => agent !== null));
    for (const agent of ideal[machine]) {
      if (agent === null || placed.has(agent)) continue;
      const parentRun = byAgent.get(agent)?.parentRunId;
      const parentIndex = parentRun ? seats.indexOf(byRun.get(parentRun) ?? "") : -1;
      const besideParent =
        parentIndex >= 0 && seats[parentIndex + 1] === null ? parentIndex + 1 : -1;
      const free = besideParent >= 0 ? besideParent : seats.indexOf(null);
      if (free >= 0) seats[free] = agent;
      else seats.push(agent);
      placed.add(agent);
    }
    while (seats.length > 0 && seats[seats.length - 1] === null) seats.pop();
    const empty = seats.filter((agent) => agent === null).length;
    next[machine] = empty > MAX_EMPTY_DESKS ? [...ideal[machine]] : seats;
  }
  return next;
}

export type OfficeSpot = "desk" | "queue" | "break";

export function spotFor(worker: Pick<MissionWorker, "state">): OfficeSpot {
  if (worker.state === "waiting-on-human") return "queue";
  if (worker.state === "rate-limited") return "break";
  return "desk";
}

/** Where each worker stands once settled: its desk chair, a spot in Will's queue, or the break room. */
export function homePositions(
  layout: OfficeLayout,
  workers: ReadonlyArray<MissionWorker>,
  order: ReadonlyArray<string>,
): Map<string, Point> {
  const byAgent = new Map(workers.map((worker) => [worker.agent, worker]));
  const homes = new Map<string, Point>();
  let queue = 0;
  let rest = 0;
  for (const agent of order) {
    const worker = byAgent.get(agent);
    const seat = layout.seatByAgent.get(agent);
    if (!worker || !seat) continue;
    const spot = spotFor(worker);
    homes.set(
      agent,
      spot === "queue"
        ? layout.queueSlot(queue++)
        : spot === "break"
          ? layout.breakSlot(rest++)
          : { x: seat.x, y: seat.y + WORKER_DY },
    );
  }
  return homes;
}
