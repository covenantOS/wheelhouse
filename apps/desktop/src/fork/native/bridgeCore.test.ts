import { describe, expect, it } from "@effect/vitest";

import { createBridgeCore, type BridgePorts } from "./bridgeCore.ts";
import type { LeaseChipState, LeaseOverlayApi } from "./LeaseOverlay.ts";
import type { WorkerCommand } from "./types.ts";

const BOUNDS = { x: 100, y: 100, width: 400, height: 300 };

const mk = (
  workerResult: (payload: WorkerCommand["payload"]) => unknown = () => ({
    _tag: "Done",
    value: null,
  }),
) => {
  const log = {
    worker: [] as WorkerCommand["payload"][],
    reports: [] as Record<string, unknown>[],
    leases: [] as string[],
    stops: 0,
    overlays: [] as Array<{
      states: LeaseChipState[];
      bounds: unknown[];
      closed: boolean;
      act: (a: "takeover" | "handback" | "stop") => void;
    }>,
    tabCalls: [] as unknown[],
    refusals: [] as string[],
  };
  let windowBounds: unknown = BOUNDS;
  const ports: BridgePorts = {
    dispatchWorker: async (payload) => {
      log.worker.push(payload);
      if (payload.op === "bounds") return windowBounds;
      return workerResult(payload);
    },
    stopWorker: () => {
      log.stops += 1;
    },
    report: (body) => log.reports.push(body),
    leaseChanged: (window, leased) => log.leases.push(`${window}:${leased}`),
    refused: (window, code) => log.refusals.push(`${window}:${code}`),
    createOverlay: (onAction) => {
      const overlay = {
        states: [] as LeaseChipState[],
        bounds: [] as unknown[],
        closed: false,
        act: onAction,
      };
      log.overlays.push(overlay);
      const api: LeaseOverlayApi = {
        setBounds: (b) => overlay.bounds.push(b),
        setState: (s) => overlay.states.push(s),
        close: () => {
          overlay.closed = true;
        },
        visible: () => !overlay.closed,
      };
      return api;
    },
    tabVision: {
      marks: async (tabId) => {
        log.tabCalls.push(["marks", tabId]);
        return { imagePath: "x.png", marks: [], capture: 1, imageBase64: "" };
      },
      act: async (...args) => {
        log.tabCalls.push(["act", ...args]);
        return { _tag: "Done", value: null };
      },
    },
  };
  return {
    log,
    core: createBridgeCore(ports),
    moveWindow: (b: unknown) => {
      windowBounds = b;
    },
  };
};

let counter = 0;
const cmd = (payload: WorkerCommand["payload"]): WorkerCommand => ({
  id: `b-${++counter}`,
  payload,
});
const ACT = {
  op: "act",
  input: { window: "win:1:a", ref: "n1", action: "click", value: null },
  generation: 1,
} as const;

describe("native bridge core", () => {
  it("draws the ring before input and follows the window", async () => {
    const { core, log, moveWindow } = mk();
    await core.runCommand(cmd(ACT));
    expect(log.leases).toEqual(["win:1:a:true"]);
    expect(log.overlays[0]!.bounds).toEqual([BOUNDS]);
    moveWindow({ x: 300, y: 50, width: 500, height: 320 });
    await core.trackBounds();
    expect(log.overlays[0]!.bounds.at(-1)).toEqual({ x: 300, y: 50, width: 500, height: 320 });
  });

  it("draws no ring for a snapshot of a window nobody leased", async () => {
    const { core, log } = mk();
    await core.runCommand(cmd({ op: "snapshot", window: "win:1:a" }));
    expect(log.overlays).toHaveLength(0);
  });

  it("drops the ring and the lease when the window closes", async () => {
    const { core, log, moveWindow } = mk();
    await core.runCommand(cmd(ACT));
    moveWindow(null);
    await core.trackBounds();
    expect(log.overlays[0]!.closed).toBe(true);
    expect(log.reports).toContainEqual({ kind: "window-closed", window: "win:1:a" });
    expect(log.leases).toEqual(["win:1:a:true", "win:1:a:false"]);
  });

  it("removes the ring of a refused action it just drew, but keeps it for a human pause", async () => {
    const refused = mk(() => ({ _tag: "Refused", code: "elevated-app", message: "no" }));
    await refused.core.runCommand(cmd(ACT));
    expect(refused.log.overlays[0]!.closed).toBe(true);
    expect(refused.core.leased()).toEqual([]);
    const paused = mk(() => ({ _tag: "Refused", code: "human-active", message: "typing" }));
    await paused.core.runCommand(cmd(ACT));
    expect(paused.core.leased()).toEqual(["win:1:a"]);
  });

  it("Take over pauses the worker and tells the server; Hand back resumes both", async () => {
    const { core, log } = mk();
    await core.runCommand(cmd(ACT));
    log.overlays[0]!.act("takeover");
    expect(log.overlays[0]!.states).toEqual(["human"]);
    expect(log.worker.map((p) => p.op)).toContain("pause");
    expect(log.reports).toContainEqual({ kind: "lease-takeover", window: "win:1:a" });
    log.overlays[0]!.act("handback");
    expect(log.overlays[0]!.states).toEqual(["human", "working"]);
    expect(log.worker.map((p) => p.op)).toContain("resume");
    expect(log.reports).toContainEqual({ kind: "lease-handback", window: "win:1:a" });
    expect(log.reports).toContainEqual({ kind: "resume" });
  });

  it("the Native apps panel takes over and stops like the chip, and hears each refusal", async () => {
    const { core, log } = mk();
    await core.runCommand(cmd(ACT));
    await core.runCommand(cmd({ ...ACT, input: { ...ACT.input, window: "win:2:b" } }));
    core.takeOver("win:1:a");
    expect(log.overlays[0]!.states).toEqual(["human"]);
    expect(log.reports).toContainEqual({ kind: "lease-takeover", window: "win:1:a" });
    core.stopAll();
    expect(log.reports).toContainEqual({ kind: "lease-stop", window: "win:2:b" });
    expect(core.leased()).toEqual([]);
    expect(log.stops).toBe(1);
    const refused = mk(() => ({ _tag: "Refused", code: "elevated-app", message: "no" }));
    await refused.core.runCommand(cmd(ACT));
    expect(refused.log.refusals).toEqual(["win:1:a:elevated-app"]);
  });

  it("Stop reports, drops every ring and kills the worker", async () => {
    const { core, log } = mk();
    await core.runCommand(cmd(ACT));
    await core.runCommand(cmd({ ...ACT, input: { ...ACT.input, window: "win:2:b" } }));
    log.overlays[0]!.act("stop");
    expect(log.stops).toBe(1);
    expect(log.reports).toContainEqual({ kind: "lease-stop", window: "win:1:a" });
    expect(core.leased()).toEqual([]);
    expect(log.overlays.every((o) => o.closed)).toBe(true);
  });

  it("a worker report of human input flips working rings to paused and tells the server", async () => {
    const { core, log } = mk();
    await core.runCommand(cmd(ACT));
    core.onWorkerEvent({ kind: "input" });
    expect(log.overlays[0]!.states).toEqual(["paused"]);
    expect(log.reports).toContainEqual({ kind: "input" });
  });

  it("a server release drops the ring; a server stop kills the worker", async () => {
    const { core, log } = mk();
    await core.runCommand(cmd(ACT));
    await core.runCommand(cmd({ op: "release", window: "win:1:a" }));
    expect(core.leased()).toEqual([]);
    await core.runCommand(cmd({ op: "stop" }));
    expect(log.stops).toBe(1);
  });

  it("sends tab vision commands to the tab-vision port, never to the worker", async () => {
    const { core, log } = mk();
    await core.runCommand(cmd({ op: "tabMarks", tabId: "t1" }));
    await core.runCommand(
      cmd({ op: "tabAct", tabId: "t1", capture: 1, mark: 2, action: "click", text: null }),
    );
    expect(log.tabCalls).toEqual([
      ["marks", "t1"],
      ["act", "t1", 1, 2, "click", null],
    ]);
    expect(log.worker).toEqual([]);
  });

  it("drops every ring when the worker exits", async () => {
    const { core, log } = mk();
    await core.runCommand(cmd(ACT));
    core.onWorkerExit();
    expect(log.overlays[0]!.closed).toBe(true);
  });
});
