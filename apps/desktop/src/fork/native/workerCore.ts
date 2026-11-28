// @effect-diagnostics globalTimers:off globalDate:off - the worker polls the OS input clock and paces launches outside any Effect runtime; it is a plain child process.
/**
 * The UIA worker's command dispatcher over a `WorkerDriver`; all Windows APIs sit behind that
 * interface. `act` checks, in order: stopped, window gone, own window, elevated, stale ref,
 * human pause, mutex, activate, input. Pattern actions skip the mutex.
 */
import type {
  NativeActionKind,
  NativeActResult,
  NativeBounds,
  NativeErrorCode,
  NativeNode,
} from "@t3tools/contracts";
import { nativeActionNeedsInputMutex } from "@t3tools/contracts";

import { composeMarks } from "./composeMarks.ts";
import { flattenTree, type FlatNode } from "./flattenTree.ts";
import { isMoneyActivation, transactionTerms } from "./transactionContext.ts";
import { InputGuard } from "./inputGuard.ts";
import { cellCenter, drawMarks, encodePng, intersects, toBase64 } from "./marksImage.ts";
import {
  isOverlayTitle,
  matchLaunchEntry,
  parseWindowRef,
  toNativeWindow,
  type AllowlistStore,
  type RawWindow,
  type VisionCapture,
  type WorkerCommand,
  type WorkerDriver,
  type WorkerEvent,
} from "./types.ts";

const refused = (code: NativeErrorCode, message: string): NativeActResult => ({
  _tag: "Refused",
  code,
  message,
});

const done = (value: string | null = null): NativeActResult => ({ _tag: "Done", value });

type PatternKind = Exclude<NativeActionKind, "typeText" | "click">;

const isPattern = (action: NativeActionKind): action is PatternKind =>
  !nativeActionNeedsInputMutex(action);

interface SnapshotState {
  generation: number;
  byRef: Map<string, FlatNode>;
}

export interface WorkerCoreOptions {
  readonly driver: WorkerDriver;
  readonly allowlist: AllowlistStore;
  readonly emit: (event: WorkerEvent) => void;
  readonly visionDir: string;
  readonly ownPid: number;
  readonly monitorMs?: number;
  readonly launchWaitMs?: number;
  readonly typeChunk?: number;
  readonly locale?: () => string;
  readonly now?: () => number;
}

export interface WorkerCore {
  readonly handle: (command: WorkerCommand) => Promise<unknown>;
  readonly stop: () => void;
  readonly guard: InputGuard;
}

const MONITOR_MS = 120;
const LAUNCH_WAIT_MS = 10_000;
const TYPE_CHUNK = 12;
const STOPPED = "The agent was stopped; no further input.";
const HUMAN_MID_ACTION =
  "A human used the mouse or keyboard during the action; input stays paused until Hand back.";

const scopeKeyOf = (scope: { window: string; box?: NativeBounds }): string =>
  scope.box === undefined
    ? `w:${scope.window}`
    : `r:${scope.window}:${scope.box.x},${scope.box.y},${scope.box.width}x${scope.box.height}`;

const windowMatchesEntry = (w: RawWindow, entry: { label: string; path: string }): boolean => {
  const app = w.app.toLowerCase();
  const exe = (entry.path.split(/[\\/]/).pop() ?? "").toLowerCase().replace(/\.[a-z]+$/, "");
  const label = entry.label.toLowerCase();
  return (
    (exe !== "" && app.includes(exe)) ||
    (app !== "" && (label.includes(app) || app.includes(label)))
  );
};

const sameBounds = (a: NativeBounds, b: NativeBounds): boolean =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

export const createWorkerCore = (opts: WorkerCoreOptions): WorkerCore => {
  const { driver, allowlist, emit, ownPid } = opts;
  const now = opts.now ?? Date.now;
  const locale = opts.locale ?? (() => Intl.NumberFormat().resolvedOptions().locale);
  const chunkSize = opts.typeChunk ?? TYPE_CHUNK;
  const guard = new InputGuard();
  const snapshots = new Map<string, SnapshotState>();
  const captures = new Map<string, VisionCapture>();
  let generationCounter = 0;
  let captureCounter = 0;
  let monitor: ReturnType<typeof setInterval> | null = null;
  let stopped = false;

  const isOwn = (w: RawWindow): boolean => w.pid === ownPid;

  const foreignWindows = async (): Promise<RawWindow[]> =>
    (await driver.windows()).filter((w) => !isOwn(w));

  const requireWindow = async (
    ref: string,
  ): Promise<{ w: RawWindow } | { refuse: NativeActResult }> => {
    const parsed = parseWindowRef(ref);
    if (parsed === null) return { refuse: refused("window-gone", `Unknown window ref ${ref}.`) };
    const window = (await driver.windows()).find((w) => w.id === parsed.id);
    if (window === undefined)
      return { refuse: refused("window-gone", `The window ${ref} is gone; list windows again.`) };
    if (isOwn(window))
      return {
        refuse: refused(
          "not-allowed",
          "That is a Wheelhouse window. Wheelhouse tabs are driven with the browser and vision tools, not as native windows.",
        ),
      };
    return { w: window };
  };

  const elevatedRefusal = (w: RawWindow): NativeActResult | null =>
    w.elevated
      ? refused(
          "elevated-app",
          `${w.app} runs elevated. Windows UIPI blocks a non-elevated Wheelhouse from driving it. Act on it yourself or close it.`,
        )
      : null;

  const resolveRef = (
    ref: string,
    generation: number,
    nodeRef: string,
  ): { node: FlatNode } | NativeActResult => {
    const snap = snapshots.get(ref);
    if (snap === undefined)
      return refused("node-gone", `No snapshot for ${ref}; call native_snapshot first.`);
    if (snap.generation !== generation)
      return refused(
        "node-gone",
        "A newer snapshot replaced this tree; re-snapshot and use fresh refs.",
      );
    const node = snap.byRef.get(nodeRef);
    if (node === undefined)
      return refused("node-gone", `${nodeRef} is not in the latest snapshot; re-snapshot.`);
    return { node };
  };

  const readInputClock = async (): Promise<{ tick: number; pid: number | null } | null> => {
    try {
      const [tick, pid] = await Promise.all([driver.lastInputTick(), driver.foregroundPid()]);
      return { tick, pid };
    } catch {
      return null;
    }
  };

  const armMonitor = (): void => {
    if (monitor !== null) return;
    guard.allowPid(ownPid);
    monitor = setInterval(() => {
      void (async () => {
        const clock = await readInputClock();
        if (clock === null) return;
        if (guard.observe(clock.tick, clock.pid) && !guard.isPaused) {
          guard.pause();
          emit({ kind: "input" });
        }
      })();
    }, opts.monitorMs ?? MONITOR_MS);
    monitor.unref?.();
  };

  const humanRefusal = async (): Promise<NativeActResult | null> => {
    const verdict = guard.verdict(true);
    if (!verdict.ok) return refused(verdict.code!, verdict.message!);
    const clock = await readInputClock();
    if (clock !== null && guard.humanSince(clock.tick, clock.pid)) {
      if (!guard.isPaused) {
        guard.pause();
        emit({ kind: "input" });
      }
      return refused("human-active", HUMAN_MID_ACTION);
    }
    return null;
  };

  const runInput = async (
    window: RawWindow,
    send: (check: () => Promise<NativeActResult | null>) => Promise<NativeActResult>,
  ): Promise<NativeActResult> => {
    const verdict = guard.verdict(true);
    if (!verdict.ok) return refused(verdict.code!, verdict.message!);
    return guard.withLock(async () => {
      const again = guard.verdict(true);
      if (!again.ok) return refused(again.code!, again.message!);
      const startClock = await readInputClock();
      guard.beginAgentInput(startClock?.tick ?? -1);
      try {
        await driver.activate(window.id);
        const afterActivate = await readInputClock();
        if (afterActivate !== null) guard.noteAgentTick(afterActivate.tick);
        const early = await humanRefusal();
        if (early !== null) return early;
        return await send(humanRefusal);
      } finally {
        const endClock = await readInputClock();
        guard.endAgentInput(endClock?.tick ?? -1);
      }
    });
  };

  const typeChunked = async (
    text: string,
    check: () => Promise<NativeActResult | null>,
  ): Promise<NativeActResult> => {
    for (let at = 0; at < text.length; at += chunkSize) {
      if (at > 0) {
        const interrupted = await check();
        if (interrupted !== null)
          return refused(
            "human-active",
            `${HUMAN_MID_ACTION} Typed ${at} of ${text.length} characters.`,
          );
      }
      await driver.inputType(text.slice(at, at + chunkSize));
      const clock = await readInputClock();
      if (clock !== null) guard.noteAgentTick(clock.tick);
    }
    return done(null);
  };

  const snapshotWindow = async (ref: string) => {
    const found = await requireWindow(ref);
    if ("refuse" in found) return found.refuse;
    const { w } = found;
    const elevated = elevatedRefusal(w);
    if (elevated !== null) return elevated;
    const tree = await driver.tree(w.id);
    const flat = flattenTree(tree);
    const generation = ++generationCounter;
    const byRef = new Map(flat.nodes.map((n) => [n.ref as string, n]));
    snapshots.set(ref, { generation, byRef });
    guard.allowPid(w.pid);
    armMonitor();
    return {
      window: toNativeWindow(w),
      nodes: flat.nodes.map(({ path: _path, ...node }) => node satisfies NativeNode),
      truncated: flat.truncated,
      generation,
      locale: locale(),
      textByRef: flat.textByRef,
    };
  };

  const focusNode = async (w: RawWindow, node: FlatNode): Promise<NativeActResult | null> => {
    try {
      await driver.pattern(w.id, node.path, "focus", null);
      return null;
    } catch {
      if (node.bounds === null)
        return refused("node-gone", `${node.ref} cannot take focus and has no bounds to click.`);
      const [cx, cy] = cellCenter(node.bounds);
      await driver.inputClick(cx, cy, false);
      return null;
    }
  };

  const actOn = async (
    input: { window: string; ref: string; action: NativeActionKind; value: string | null },
    generation: number,
    moneyApproval: Extract<WorkerCommand["payload"], { op: "act" }>["moneyApproval"],
  ): Promise<NativeActResult> => {
    if (stopped) return refused("stopped", STOPPED);
    const found = await requireWindow(input.window);
    if ("refuse" in found) return found.refuse;
    const { w } = found;
    const elevated = elevatedRefusal(w);
    if (elevated !== null) return elevated;
    const resolved = resolveRef(input.window, generation, input.ref);
    if ("_tag" in resolved) return resolved;
    const { node } = resolved;
    if (input.action === "press" || input.action === "click") {
      let fresh: ReadonlyArray<FlatNode>;
      let textByRef: Readonly<Record<string, string>>;
      try {
        const currentTree = flattenTree(await driver.tree(w.id));
        fresh = currentTree.nodes;
        textByRef = currentTree.textByRef;
      } catch {
        return refused(
          "not-allowed",
          "The control's transaction context could not be verified. Take a fresh native snapshot and try again.",
        );
      }
      const current = fresh.find(
        (candidate) =>
          candidate.path.length === node.path.length &&
          candidate.path.every((part, index) => part === node.path[index]),
      );
      if (current === undefined || current.role !== node.role || current.name !== node.name)
        return refused(
          "node-gone",
          "The control changed since its snapshot. Take a fresh native snapshot and try again.",
        );
      const bound =
        moneyApproval !== undefined &&
        moneyApproval.actionId.trim() !== "" &&
        moneyApproval.window === input.window &&
        moneyApproval.ref === input.ref &&
        moneyApproval.action === input.action;
      if (
        isMoneyActivation({
          action: input.action,
          controlName: current.name,
          app: w.app,
          title: w.title,
          ref: current.ref,
          nodes: fresh,
        })
      ) {
        const freshTerms = transactionTerms(fresh, current.ref, locale(), textByRef);
        if (freshTerms === null)
          return refused(
            "not-allowed",
            "The payment amount, payee or order identity cannot be read. Complete this payment yourself.",
          );
        if (
          !bound ||
          moneyApproval.terms.hash !== freshTerms.hash ||
          moneyApproval.terms.payee !== freshTerms.payee ||
          moneyApproval.terms.orderId !== freshTerms.orderId ||
          moneyApproval.terms.locale !== freshTerms.locale ||
          moneyApproval.terms.raw !== freshTerms.raw ||
          moneyApproval.terms.amounts.length !== freshTerms.amounts.length ||
          moneyApproval.terms.amounts.some((amount, index) => amount !== freshTerms.amounts[index])
        )
          return refused(
            "not-allowed",
            "The payment amount, payee or order identity changed or lacks user approval for this exact action. Review it and request a new approval.",
          );
      }
    }
    guard.allowPid(w.pid);
    armMonitor();
    if (isPattern(input.action)) {
      const value = await driver.pattern(w.id, node.path, input.action, input.value);
      return done(value);
    }
    if (input.action === "click" && node.bounds === null)
      return refused(
        "node-gone",
        `${input.ref} has no bounds to click; use a pattern action instead.`,
      );
    return runInput(w, async (check) => {
      if (input.action === "click") {
        const [cx, cy] = cellCenter(node.bounds!);
        await driver.inputClick(cx, cy, false);
        return done(null);
      }
      const focused = await focusNode(w, node);
      if (focused !== null) return focused;
      return typeChunked(input.value ?? "", check);
    });
  };

  const readNode = async (
    ref: string,
    nodeRef: string,
    generation: number,
  ): Promise<NativeActResult> => {
    const found = await requireWindow(ref);
    if ("refuse" in found) return found.refuse;
    const { w } = found;
    const elevated = elevatedRefusal(w);
    if (elevated !== null) return elevated;
    const resolved = resolveRef(ref, generation, nodeRef);
    if ("_tag" in resolved) return resolved;
    return done(await driver.readNode(w.id, resolved.node.path));
  };

  const launch = async (query: string): Promise<NativeActResult | { window: unknown }> => {
    if (stopped) return refused("stopped", STOPPED);
    const entry = matchLaunchEntry(allowlist.entries(), query);
    if (entry === null)
      return refused(
        "not-allowed",
        `${query} is not on the native launch allowlist (Settings > Agents > Native apps).`,
      );
    const before = new Set((await driver.windows()).map((w) => w.id));
    const { pid } = await driver.launch(entry.path);
    const deadline = now() + (opts.launchWaitMs ?? LAUNCH_WAIT_MS);
    while (now() < deadline) {
      const fresh = (await driver.windows()).filter((w) => !before.has(w.id) && !isOwn(w));
      const window =
        fresh.find((w) => w.pid === pid) ?? fresh.find((w) => windowMatchesEntry(w, entry));
      if (window !== undefined) return { window: toNativeWindow(window) };
      await new Promise((r) => setTimeout(r, 150));
    }
    return refused("window-gone", `${entry.label} started but no window appeared.`);
  };

  const ownCoverRefusal = async (region: NativeBounds): Promise<NativeActResult | null> => {
    const covering = (await driver.windows()).filter(
      (w) => isOwn(w) && !isOverlayTitle(w.title) && intersects(w.bounds, region),
    );
    return covering.length === 0
      ? null
      : refused(
          "not-allowed",
          "A Wheelhouse window covers part of that area. Its pixels only leave through the pixel gate, so this capture is withheld. Move Wheelhouse away or use the tab vision tools.",
        );
  };

  const screenshot = async (ref: string) => {
    const found = await requireWindow(ref);
    if ("refuse" in found) return found.refuse;
    const { w } = found;
    const covered = await ownCoverRefusal(w.bounds);
    if (covered !== null) return covered;
    const raw = await driver.screenshot(w.bounds);
    const png = encodePng(raw.pixels, raw.width, raw.height);
    const imagePath = await driver.writePng(`${opts.visionDir}/native-${now()}.png`, png);
    return { imagePath, window: toNativeWindow(w), imageBase64: toBase64(png) };
  };

  const visionMarks = async (scope: { window: string; box?: NativeBounds }) => {
    const found = await requireWindow(scope.window);
    if ("refuse" in found) return found.refuse;
    const { w } = found;
    const elevated = elevatedRefusal(w);
    if (elevated !== null) return elevated;
    const region: NativeBounds = scope.box ?? w.bounds;
    const covered = await ownCoverRefusal(region);
    if (covered !== null) return covered;
    const [raw, tree] = await Promise.all([
      driver.screenshot(region),
      driver.tree(w.id).catch(() => null),
    ]);
    const axBoxes =
      tree === null
        ? []
        : flattenTree(tree)
            .nodes.filter(
              (n) =>
                n.bounds !== null && n.bounds.width > 0 && n.bounds.height > 0 && n.name !== "",
            )
            .map((n) => ({ box: n.bounds!, label: `${n.role}: ${n.name}` }));
    const marks = composeMarks(region, axBoxes);
    const pixels = raw.pixels.slice();
    drawMarks(pixels, raw.width, raw.height, marks, raw.origin, raw.map);
    const png = encodePng(pixels, raw.width, raw.height);
    const imagePath = await driver.writePng(`${opts.visionDir}/marks-${now()}.png`, png);
    const key = scopeKeyOf(scope);
    const capture = ++captureCounter;
    captures.set(key, { capture, key, window: scope.window, bounds: w.bounds, marks, at: now() });
    return { imagePath, marks, capture, imageBase64: toBase64(png) };
  };

  const visionAct = async (command: {
    scope: { window: string; box?: NativeBounds };
    capture: number;
    mark: number;
    action: "click" | "doubleClick" | "type";
    text: string | null;
  }): Promise<NativeActResult> => {
    if (stopped) return refused("stopped", STOPPED);
    const found = await requireWindow(command.scope.window);
    if ("refuse" in found) return found.refuse;
    const { w } = found;
    const elevated = elevatedRefusal(w);
    if (elevated !== null) return elevated;
    const capture = captures.get(scopeKeyOf(command.scope));
    if (capture === undefined)
      return refused("node-gone", "No vision marks for this scope; call vision_marks first.");
    if (capture.capture !== command.capture)
      return refused(
        "node-gone",
        "These marks come from an older capture; take fresh marks and use their capture number.",
      );
    const mark = capture.marks.find((m) => m.id === command.mark);
    if (mark === undefined)
      return refused(
        "node-gone",
        `Mark ${command.mark} is not in the latest capture; take fresh marks.`,
      );
    if (!sameBounds(w.bounds, capture.bounds))
      return refused(
        "node-gone",
        "The window moved or resized since these marks were captured; take fresh marks.",
      );
    guard.allowPid(w.pid);
    armMonitor();
    const [cx, cy] = cellCenter(mark.box);
    return runInput(w, async (check) => {
      if (command.action === "type") {
        await driver.inputClick(cx, cy, false);
        return typeChunked(command.text ?? "", check);
      }
      await driver.inputClick(cx, cy, command.action === "doubleClick");
      return done(null);
    });
  };

  const stopNow = (): void => {
    stopped = true;
    guard.stop();
    if (monitor !== null) {
      clearInterval(monitor);
      monitor = null;
    }
  };

  const handle = async (command: WorkerCommand): Promise<unknown> => {
    const p = command.payload;
    if (stopped && p.op !== "windows" && p.op !== "bounds") return refused("stopped", STOPPED);
    switch (p.op) {
      case "windows":
        return (await foreignWindows()).filter((w) => !isOverlayTitle(w.title)).map(toNativeWindow);
      case "snapshot":
        return snapshotWindow(p.window);
      case "act":
        return actOn(p.input, p.generation, p.moneyApproval);
      case "read":
        return readNode(p.window, p.ref, p.generation);
      case "launch":
        return launch(p.query);
      case "screenshot":
        return screenshot(p.window);
      case "visionMarks":
        return visionMarks(p.scope);
      case "visionAct":
        return visionAct(p);
      case "bounds": {
        const parsed = parseWindowRef(p.window);
        return parsed === null ? null : driver.boundsOf(parsed.id);
      }
      case "pause":
        guard.pause();
        return { paused: true };
      case "resume":
        guard.resume();
        return { resumed: true };
      case "stop":
        stopNow();
        return { stopped: true };
      default:
        return refused("not-allowed", `The native worker does not handle ${p.op}.`);
    }
  };

  return { handle, stop: stopNow, guard };
};
