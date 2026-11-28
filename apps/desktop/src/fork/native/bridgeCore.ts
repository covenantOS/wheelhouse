// @effect-diagnostics globalTimers:off - the bounds tracker pairs a window with its ring; it is plain TypeScript driven by an injected scheduler in tests.
/**
 * The desktop side of the native wire without Electron: lease rings, chip buttons (Take over
 * pauses the worker, Hand back resumes it, Stop kills it) and routing between worker and server.
 */
import type { NativeBounds } from "@t3tools/contracts";

import type { LeaseChipState, LeaseOverlayApi } from "./LeaseOverlay.ts";
import type { TabVisionApi } from "./tabVision.ts";
import type { WorkerCommand, WorkerEvent } from "./types.ts";

export interface BridgePorts {
  readonly dispatchWorker: (payload: WorkerCommand["payload"], id: string) => Promise<unknown>;
  readonly stopWorker: () => void;
  readonly report: (body: Record<string, unknown>) => void;
  readonly leaseChanged: (window: string, leased: boolean) => void;
  readonly refused: (window: string | null, code: string) => void;
  readonly createOverlay: (
    onAction: (action: "takeover" | "handback" | "stop") => void,
  ) => LeaseOverlayApi;
  readonly tabVision: TabVisionApi;
}

interface Lease {
  readonly window: string;
  readonly overlay: LeaseOverlayApi;
  state: LeaseChipState;
}

const isRefused = (result: unknown): boolean =>
  result !== null && typeof result === "object" && (result as { _tag?: string })._tag === "Refused";

const RING_OPS = new Set(["act", "visionAct"]);

export interface BridgeCore {
  readonly runCommand: (command: WorkerCommand) => Promise<unknown>;
  readonly onWorkerEvent: (event: WorkerEvent) => void;
  readonly onWorkerExit: () => void;
  readonly trackBounds: () => Promise<void>;
  readonly leased: () => ReadonlyArray<string>;
  /** Take over one window from the Native apps panel, as its ring chip does. */
  readonly takeOver: (window: string) => void;
  /** Stop from the Native apps panel: every lease ends and the worker stops. */
  readonly stopAll: () => void;
}

export const createBridgeCore = (ports: BridgePorts): BridgeCore => {
  const leases = new Map<string, Lease>();
  let seq = 0;
  const nextId = (prefix: string) => `${prefix}-${++seq}`;
  const quiet = (work: Promise<unknown>) => {
    void work.catch(() => undefined);
  };

  const dropLease = (ref: string): void => {
    const lease = leases.get(ref);
    if (lease === undefined) return;
    lease.overlay.close();
    leases.delete(ref);
    ports.leaseChanged(ref, false);
  };

  const dropAll = (): void => {
    for (const ref of Array.from(leases.keys())) dropLease(ref);
  };

  const setState = (lease: Lease, state: LeaseChipState): void => {
    lease.state = state;
    lease.overlay.setState(state);
  };

  const onChip = (ref: string) => (action: "takeover" | "handback" | "stop") => {
    const lease = leases.get(ref);
    if (action === "takeover") {
      if (lease !== undefined) setState(lease, "human");
      quiet(ports.dispatchWorker({ op: "pause" }, nextId("local-pause")));
      ports.report({ kind: "lease-takeover", window: ref });
      return;
    }
    if (action === "handback") {
      if (lease !== undefined) setState(lease, "working");
      quiet(ports.dispatchWorker({ op: "resume" }, nextId("local-resume")));
      ports.report({ kind: "lease-handback", window: ref });
      ports.report({ kind: "resume" });
      return;
    }
    ports.report({ kind: "lease-stop", window: ref });
    dropAll();
    ports.stopWorker();
  };

  const ensureLease = (ref: string, bounds: NativeBounds): Lease => {
    const existing = leases.get(ref);
    if (existing !== undefined) {
      existing.overlay.setBounds(bounds);
      return existing;
    }
    const lease: Lease = {
      window: ref,
      overlay: ports.createOverlay(onChip(ref)),
      state: "working",
    };
    leases.set(ref, lease);
    lease.overlay.setBounds(bounds);
    ports.leaseChanged(ref, true);
    return lease;
  };

  const boundsOf = async (ref: string): Promise<NativeBounds | null> => {
    try {
      return (await ports.dispatchWorker(
        { op: "bounds", window: ref },
        nextId("local-bounds"),
      )) as NativeBounds | null;
    } catch {
      return null;
    }
  };

  const windowRefOf = (payload: WorkerCommand["payload"]): string | null =>
    "input" in payload
      ? payload.input.window
      : "window" in payload
        ? payload.window
        : "scope" in payload
          ? payload.scope.window
          : null;

  const runCommand = async (command: WorkerCommand): Promise<unknown> => {
    const p = command.payload;
    switch (p.op) {
      case "tabMarks":
        return ports.tabVision.marks(p.tabId);
      case "tabAct":
        return ports.tabVision.act(p.tabId, p.capture, p.mark, p.action, p.text);
      case "stop":
        dropAll();
        ports.stopWorker();
        return { stopped: true };
      case "release":
        dropLease(p.window);
        return { released: true };
      case "bounds":
      case "pause":
      case "resume":
        return ports.dispatchWorker(p, command.id);
      default: {
        const ref = windowRefOf(p);
        let created: string | null = null;
        if (ref !== null && RING_OPS.has(p.op) && !leases.has(ref)) {
          const bounds = await boundsOf(ref);
          if (bounds !== null) {
            ensureLease(ref, bounds);
            created = ref;
          }
        }
        const result = await ports.dispatchWorker(p, command.id);
        if (isRefused(result)) {
          const code = (result as { code?: string }).code;
          if (created !== null && code !== "human-active") dropLease(created);
          if (code !== undefined) ports.refused(ref, code);
          return result;
        }
        return result;
      }
    }
  };

  return {
    runCommand,
    onWorkerEvent: (event) => {
      if (event.kind === "input") {
        for (const lease of leases.values())
          if (lease.state === "working") setState(lease, "paused");
        ports.report({ kind: "input" });
      } else if (event.kind === "window-closed") {
        dropLease(event.window);
        ports.report(event);
      } else {
        ports.report(event);
      }
    },
    onWorkerExit: dropAll,
    trackBounds: async () => {
      for (const lease of Array.from(leases.values())) {
        const bounds = await boundsOf(lease.window);
        if (bounds === null) {
          dropLease(lease.window);
          ports.report({ kind: "window-closed", window: lease.window });
        } else {
          lease.overlay.setBounds(bounds);
        }
      }
    },
    leased: () => [...leases.keys()],
    takeOver: (window) => onChip(window)("takeover"),
    stopAll: () => {
      for (const window of leases.keys()) ports.report({ kind: "lease-stop", window });
      dropAll();
      ports.stopWorker();
    },
  };
};
