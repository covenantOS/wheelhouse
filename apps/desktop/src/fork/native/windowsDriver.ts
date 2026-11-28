// @effect-diagnostics nodeBuiltinImport:off - the Windows driver is the OS boundary: it spawns allowlisted apps and writes vision PNGs to disk.
/**
 * The Windows `WorkerDriver`: UIA tree, InputSim and screenshots from xa11y, plus ffi-rs probes
 * for input ticks, foreground pid and token elevation. A pid that cannot be probed or read is
 * treated as elevated, so the worker refuses it instead of acting blind.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { NativeBounds } from "@t3tools/contracts";

import type { AxNode, RawPixels, RawWindow, WorkerDriver } from "./types.ts";
import { AX_DEPTH, WALK_BUDGET, walkAxTree } from "./axWalk.ts";
import { loadWin32, type Win32Api } from "./win32.ts";

interface Xa11yElement {
  readonly role: string;
  readonly name: string | null;
  readonly value: string | null;
  readonly stableId: string | null;
  readonly pid: number | null;
  readonly bounds: { x: number; y: number; width: number; height: number } | null;
  readonly enabled: boolean;
  readonly focused: boolean;
  readonly checked: "on" | "off" | "mixed" | null;
  readonly expanded: boolean | null;
  readonly selected: boolean;
  readonly editable: boolean;
  readonly busy: boolean;
  children(): Promise<Xa11yElement[]>;
  tree(maxDepth?: number | null): Promise<unknown>;
  press(): Promise<void>;
  focus(): Promise<void>;
  toggle(): Promise<void>;
  expand(): Promise<void>;
  select(): Promise<void>;
  setValue(value: string): Promise<void>;
  typeText(text: string): Promise<void>;
  activate(): Promise<void>;
}

interface Xa11yApp {
  readonly name: string;
  readonly pid: number | null;
  windows(): Promise<Xa11yElement[]>;
}

interface Xa11yScreenshot {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
  desktopRectToImage(rect: { x: number; y: number; width: number; height: number }): Array<{
    x: number;
    y: number;
    width: number;
    height: number;
  }>;
}

interface Xa11y {
  App: {
    list(): Promise<Xa11yApp[]>;
    byPid(pid: number, opts?: { timeout?: number }): Promise<Xa11yApp>;
    foreground(opts?: { timeout?: number }): Promise<Xa11yApp>;
  };
  InputSim: new () => {
    click(target: [number, number] | Xa11yElement, options?: { count?: number }): Promise<void>;
    doubleClick(target: [number, number]): Promise<void>;
    typeText(text: string): Promise<void>;
  };
  screenshot(opts?: {
    region?: { x: number; y: number; width: number; height: number };
    element?: Xa11yElement;
  }): Promise<Xa11yScreenshot>;
  setDefaultTimeout(seconds: number): void;
}

const toBounds = (
  r: { x: number; y: number; width: number; height: number } | null,
): NativeBounds | null =>
  r === null
    ? null
    : {
        x: Math.round(r.x),
        y: Math.round(r.y),
        width: Math.max(0, Math.round(r.width)),
        height: Math.max(0, Math.round(r.height)),
      };

const statesOf = (el: Xa11yElement): string[] => {
  const states: string[] = [];
  if (!el.enabled) states.push("disabled");
  if (el.focused) states.push("focused");
  if (el.checked !== null) states.push(`checked:${el.checked}`);
  if (el.expanded !== null) states.push(el.expanded ? "expanded" : "collapsed");
  if (el.selected) states.push("selected");
  if (el.editable) states.push("editable");
  if (el.busy) states.push("busy");
  return states;
};

const describeElement = (el: Xa11yElement): Omit<AxNode, "children"> => ({
  role: el.role,
  name: el.name ?? "",
  value: el.value,
  states: statesOf(el),
  bounds: toBounds(el.bounds),
});

export const createWindowsDriver = async (
  visionDir: string,
  win32?: Win32Api,
): Promise<WorkerDriver> => {
  const xa11y = (await import("@crowecawcaw/xa11y")) as unknown as Xa11y;
  xa11y.setDefaultTimeout(3);
  const os = win32 ?? (await loadWin32());
  const input = new xa11y.InputSim();
  const windowIds = new Map<string, Xa11yElement>();
  const windowPids = new Map<string, number>();

  const elevatedOf = (pid: number): boolean => os.isElevated(pid) ?? true;

  const windows = async (): Promise<RawWindow[]> => {
    windowIds.clear();
    windowPids.clear();
    const out: RawWindow[] = [];
    const apps = await xa11y.App.list().catch(() => [] as Xa11yApp[]);
    for (const app of apps) {
      const pid = app.pid ?? 0;
      const elements = await app.windows().catch(() => [] as Xa11yElement[]);
      if (elements.length === 0) continue;
      const elevated = pid !== 0 && elevatedOf(pid);
      for (const [index, el] of elements.entries()) {
        const bounds = toBounds(el.bounds);
        if (bounds === null || bounds.width <= 0 || bounds.height <= 0) continue;
        const id = el.stableId ?? `${pid}-${index}`;
        windowIds.set(id, el);
        windowPids.set(id, pid);
        out.push({
          id,
          pid,
          app: app.name || `pid ${pid}`,
          title: el.name ?? "",
          bounds,
          elevated,
        });
      }
    }
    return out;
  };

  const refreshWindow = async (windowId: string): Promise<Xa11yElement | null> => {
    const pid = windowPids.get(windowId);
    if (pid === undefined) return null;
    const app = await xa11y.App.byPid(pid, { timeout: 1 }).catch(() => null);
    if (app === null) return null;
    const elements = await app.windows().catch(() => [] as Xa11yElement[]);
    const index = elements.findIndex((el, i) => (el.stableId ?? `${pid}-${i}`) === windowId);
    const fresh = elements[index];
    if (fresh === undefined) return null;
    windowIds.set(windowId, fresh);
    return fresh;
  };

  const elementOf = async (windowId: string): Promise<Xa11yElement> => {
    const fresh = await refreshWindow(windowId);
    if (fresh !== null) return fresh;
    await windows();
    const el = windowIds.get(windowId);
    if (el === undefined) throw new Error("window gone");
    return el;
  };

  const elementAtPath = async (root: Xa11yElement, path: ReadonlyArray<number>) => {
    let el = root;
    for (const index of path) {
      const kids = await el.children();
      const next = kids[index];
      if (next === undefined) throw new Error("node gone");
      el = next;
    }
    return el;
  };

  const driver: WorkerDriver = {
    // oxlint-disable-next-line t3code/no-global-process-runtime -- the driver reports the OS it was built for.
    platform: process.platform,
    windows,
    boundsOf: async (windowId) => {
      const fresh = await refreshWindow(windowId);
      return fresh === null ? null : toBounds(fresh.bounds);
    },
    tree: async (windowId) =>
      walkAxTree(await elementOf(windowId), AX_DEPTH, { remaining: WALK_BUDGET }, describeElement),
    readNode: async (windowId, path) => {
      const el = await elementAtPath(await elementOf(windowId), path);
      return el.value ?? el.name;
    },
    pattern: async (windowId, path, action, value) => {
      const el = await elementAtPath(await elementOf(windowId), path);
      switch (action) {
        case "press":
          await el.press();
          break;
        case "setValue":
          await el.setValue(value ?? "");
          break;
        case "toggle":
          await el.toggle();
          break;
        case "expand":
          await el.expand();
          break;
        case "select":
          await el.select();
          break;
        case "focus":
          await el.focus();
          break;
      }
      return el.value ?? el.name;
    },
    activate: async (windowId) => {
      const el = await elementOf(windowId);
      await el.activate();
    },
    inputClick: async (x, y, double) => {
      if (double) await input.doubleClick([x, y]);
      else await input.click([x, y]);
    },
    inputType: async (text) => {
      await input.typeText(text);
    },
    screenshot: async (rect): Promise<RawPixels> => {
      const shot = await xa11y.screenshot({ region: rect });
      const [imageOrigin] = shot.desktopRectToImage({ x: rect.x, y: rect.y, width: 1, height: 1 });
      return {
        width: shot.width,
        height: shot.height,
        pixels: new Uint8Array(shot.pixels),
        origin: { x: imageOrigin?.x ?? rect.x, y: imageOrigin?.y ?? rect.y },
        map: (box) => {
          const [mapped] = shot.desktopRectToImage(box);
          return mapped === undefined
            ? null
            : {
                x: Math.round(mapped.x),
                y: Math.round(mapped.y),
                width: Math.max(0, Math.round(mapped.width)),
                height: Math.max(0, Math.round(mapped.height)),
              };
        },
      };
    },
    launch: async (path) => {
      const shell = /\.(bat|cmd|lnk)$/i.test(path);
      const child = NodeChildProcess.spawn(shell ? "cmd.exe" : path, shell ? ["/c", path] : [], {
        detached: true,
        stdio: "ignore",
      });
      child.unref();
      return { pid: child.pid ?? 0 };
    },
    foregroundPid: async () => os.foregroundPid(),
    lastInputTick: async () => os.lastInputTick(),
    writePng: async (file, png) => {
      const target = NodePath.join(visionDir, file.split(/[\\/]/).pop() ?? file);
      await NodeFSP.mkdir(NodePath.dirname(target), { recursive: true });
      await NodeFSP.writeFile(target, Buffer.from(png));
      return target;
    },
  };
  return driver;
};
