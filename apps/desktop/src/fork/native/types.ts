/**
 * The desktop half of the native wire. `WorkerDriver` is the
 * OS boundary the UIA worker runs against, the Windows implementation wraps
 * `@crowecawcaw/xa11y` and ffi-rs (windowsDriver.ts); tests run a fake. Everything here is
 * platform-free TypeScript.
 */
import type {
  NativeActionKind,
  NativeBounds,
  NativeLaunchEntry,
  NativeWindow,
  VisionMark,
} from "@t3tools/contracts";

/** One node of the accessibility tree exactly as the driver hands it up (pre-flatten). */
export interface AxNode {
  readonly role: string;
  readonly name: string;
  readonly value?: string | null;
  readonly states: ReadonlyArray<string>;
  readonly bounds?: NativeBounds | null;
  readonly children?: ReadonlyArray<AxNode>;
  readonly incomplete?: boolean;
}

/** What the driver knows about a top-level window. */
export interface RawWindow {
  /** Opaque per-window handle (hwnd on Windows); becomes part of the NativeWindowRef. */
  readonly id: string;
  readonly pid: number;
  readonly app: string;
  readonly title: string;
  readonly bounds: NativeBounds;
  readonly elevated: boolean;
}

export interface RawPixels {
  readonly width: number;
  readonly height: number;
  /** RGBA, width*height*4 bytes. */
  readonly pixels: Uint8Array;
  /** Screen-space origin the pixels start at; mark boxes keep window/screen space. */
  readonly origin: { x: number; y: number };
  /** Desktop-rect → image-rect mapping when capture DPI ≠ 1:1 (xa11y `desktopRectToImage`). */
  readonly map?: (box: NativeBounds) => NativeBounds | null;
}

/** The OS boundary the worker core drives. `null`/throws encode "window gone". */
export interface WorkerDriver {
  readonly platform: string;
  readonly windows: () => Promise<ReadonlyArray<RawWindow>>;
  readonly boundsOf: (windowId: string) => Promise<NativeBounds | null>;
  readonly tree: (windowId: string) => Promise<AxNode>;
  /** Current value/state read for a resolved node path, postcondition checks. */
  readonly readNode: (windowId: string, path: ReadonlyArray<number>) => Promise<string | null>;
  readonly pattern: (
    windowId: string,
    path: ReadonlyArray<number>,
    action: Exclude<NativeActionKind, "typeText" | "click">,
    value: string | null,
  ) => Promise<string | null>;
  readonly activate: (windowId: string) => Promise<void>;
  readonly inputClick: (x: number, y: number, double: boolean) => Promise<void>;
  readonly inputType: (text: string) => Promise<void>;
  readonly screenshot: (rect: NativeBounds) => Promise<RawPixels>;
  readonly launch: (path: string) => Promise<{ pid: number }>;
  readonly foregroundPid: () => Promise<number | null>;
  /** GetLastInputInfo's tick; the worker diff-checks it against its own sends. */
  readonly lastInputTick: () => Promise<number>;
  /** Write a PNG to disk; the worker keeps vision image paths on the desktop. */
  readonly writePng: (file: string, png: Uint8Array) => Promise<string>;
}

export const windowRefOf = (w: RawWindow): string => `win:${w.pid}:${w.id}`;

export const parseWindowRef = (ref: string): { pid: number; id: string } | null => {
  const m = /^win:(\d+):(.+)$/.exec(ref);
  return m === null ? null : { pid: Number(m[1]), id: m[2]! };
};

export const toNativeWindow = (w: RawWindow): NativeWindow => ({
  ref: windowRefOf(w) as NativeWindow["ref"],
  app: w.app.slice(0, 256) as NativeWindow["app"],
  title: w.title.slice(0, 512),
  pid: w.pid as NativeWindow["pid"],
  bounds: w.bounds,
  elevated: w.elevated,
});

/** Commands the server sends down the wire; mirrors server/fork/native/wire.ts. */
export interface WorkerCommand {
  readonly id: string;
  readonly payload:
    | { op: "windows" }
    | { op: "snapshot"; window: string }
    | {
        op: "act";
        input: { window: string; ref: string; action: NativeActionKind; value: string | null };
        generation: number;
        moneyApproval?: {
          actionId: string;
          window: string;
          ref: string;
          action: NativeActionKind;
          terms: {
            hash: string;
            amounts: ReadonlyArray<string>;
            payee: string | null;
            orderId: string | null;
            locale: string;
            raw: string;
          };
        };
      }
    | { op: "read"; window: string; ref: string; generation: number }
    | { op: "launch"; query: string }
    | { op: "screenshot"; window: string }
    | { op: "visionMarks"; scope: { window: string; box?: NativeBounds } }
    /** Desktop-internal: the overlay's bounds tracker + the chip's Hand back. */
    | { op: "bounds"; window: string }
    | { op: "resume" }
    | { op: "pause" }
    | { op: "release"; window: string }
    | {
        op: "visionAct";
        scope: { window: string; box?: NativeBounds };
        capture: number;
        mark: number;
        action: "click" | "doubleClick" | "type";
        text: string | null;
      }
    /** Wheelhouse tabs: the tab-vision port in NativeBridge handles these, never the worker. */
    | { op: "tabMarks"; tabId: string }
    | {
        op: "tabAct";
        tabId: string;
        capture: number;
        mark: number;
        action: "click" | "doubleClick" | "type";
        text: string | null;
      }
    | { op: "stop" };
}

export interface WorkerResult {
  readonly id: string;
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: string;
}

/** Events the worker/host pushes upstream (POST /report). */
export type WorkerEvent =
  | { kind: "input" }
  | { kind: "resume" }
  | { kind: "window-closed"; window: string };

export interface AllowlistStore {
  readonly entries: () => ReadonlyArray<NativeLaunchEntry>;
}

export const OVERLAY_TITLE_RING = "Wheelhouse lease ring";
export const OVERLAY_TITLE_CHIP = "Wheelhouse lease chip";

export const isOverlayTitle = (title: string): boolean =>
  title === OVERLAY_TITLE_RING || title === OVERLAY_TITLE_CHIP;

export const matchLaunchEntry = (
  entries: ReadonlyArray<NativeLaunchEntry>,
  query: string,
): NativeLaunchEntry | null => {
  const q = query.trim().toLowerCase();
  if (q === "") return null;
  const base = (p: string) => p.split(/[\\/]/).pop()?.toLowerCase() ?? p.toLowerCase();
  return (
    entries.find((e) => e.id.toLowerCase() === q) ??
    entries.find((e) => e.label.toLowerCase() === q) ??
    entries.find((e) => e.path.toLowerCase() === q) ??
    entries.find((e) => base(e.path) === q) ??
    null
  );
};

/** Marks the worker composes for a capture; `ax` when the tree reached the content, else `grid`. */
export interface VisionCapture {
  readonly capture: number;
  readonly key: string;
  readonly window: string;
  readonly bounds: NativeBounds;
  readonly marks: ReadonlyArray<VisionMark>;
  readonly at: number;
}
