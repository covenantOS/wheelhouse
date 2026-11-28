/* oxlint-disable shadcn/no-unknown-classes -- Wheelhouse design classes are defined in design.css. */
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import type { BrowserWindowId, NativeLaunchEntry, NativeWindow } from "@t3tools/contracts";

import { render } from "../../../test/render";
import "~/index.css";
import { installAreaClient } from "../history/areaClient";
import { NativePanel } from "./NativePanel";
import { resetNativeStore } from "./nativeStore";
import "./native.css";

type LeaseChipState = "working" | "paused" | "human";
type Rect = { x: number; y: number; width: number; height: number };

interface OverlayTokens {
  readonly carbonGlow: string;
}

const desktopModules = import.meta.glob<Record<string, unknown>>(
  "../../../../desktop/src/fork/native/{LeaseOverlay,overlayTheme}.ts",
  { eager: true },
);

const desktopExport = <T,>(file: string, name: string): T => {
  const module = Object.entries(desktopModules).find(([path]) => path.endsWith(`/${file}.ts`))?.[1];
  if (module === undefined || !(name in module)) throw new Error(`${file}.${name} not found`);
  return module[name] as T;
};

const chipHtml = desktopExport<(t: OverlayTokens, s: LeaseChipState, a: boolean) => string>(
  "LeaseOverlay",
  "chipHtml",
);
const ringHtml = desktopExport<(t: OverlayTokens, s: LeaseChipState, a: boolean) => string>(
  "LeaseOverlay",
  "ringHtml",
);
const overlayGeometry = desktopExport<(b: Rect) => { ring: Rect; chip: Rect }>(
  "LeaseOverlay",
  "overlayGeometry",
);
const OVERLAY_TOKENS = desktopExport<Record<"light" | "dark", OverlayTokens>>(
  "overlayTheme",
  "OVERLAY_TOKENS",
);

const SCREENS = "../../../../../.t3/screens/L13";
const WINDOW_ID = "window-1" as BrowserWindowId;
const NOTEPAD_BOUNDS = { x: 190, y: 160, width: 760, height: 470 };

const WINDOWS: NativeWindow[] = [
  {
    ref: "win:4012:a" as NativeWindow["ref"],
    app: "Notepad",
    title: "Untitled - Notepad",
    pid: 4012 as NativeWindow["pid"],
    bounds: NOTEPAD_BOUNDS,
    elevated: false,
  },
  {
    ref: "win:5120:b" as NativeWindow["ref"],
    app: "Registry Editor",
    title: "Registry Editor",
    pid: 5120 as NativeWindow["pid"],
    bounds: { x: 0, y: 0, width: 600, height: 400 },
    elevated: true,
  },
  {
    ref: "win:7788:c" as NativeWindow["ref"],
    app: "QuickBooks Desktop",
    title: "Enter Bills - Test Company",
    pid: 7788 as NativeWindow["pid"],
    bounds: { x: 0, y: 0, width: 900, height: 600 },
    elevated: false,
  },
];

const ENTRIES = [
  { id: "notepad", label: "Notepad", path: "notepad.exe" },
  { id: "excel", label: "Microsoft Excel", path: "EXCEL.EXE" },
  { id: "quickbooks", label: "QuickBooks Desktop", path: "QBW32.EXE" },
] as unknown as NativeLaunchEntry[];

const installNativeArea = (leased: ReadonlyArray<string>): Disposable => {
  resetNativeStore();
  installAreaClient({
    available: true,
    invoke: async <A,>(_area: string, method: string): Promise<A | null> => {
      if (method === "windows") return WINDOWS as A;
      if (method === "launchList") return ENTRIES as A;
      return null;
    },
    on: (_area, _event, listener) => {
      queueMicrotask(() => {
        for (const window of leased) listener({ window, leased: true });
      });
      return () => undefined;
    },
  });
  return { [Symbol.dispose]: () => installAreaClient(null) };
};

const setTheme = (dark: boolean): Disposable => {
  document.documentElement.classList.toggle("dark", dark);
  return { [Symbol.dispose]: () => document.documentElement.classList.remove("dark") };
};

function Overlay({
  html,
  rect,
}: {
  html: string;
  rect: { x: number; y: number; width: number; height: number };
}) {
  return (
    <iframe
      title="overlay"
      sandbox=""
      srcDoc={html}
      style={{
        position: "absolute",
        left: rect.x,
        top: rect.y,
        width: rect.width,
        height: rect.height,
        border: 0,
        background: "transparent",
        colorScheme: "normal",
        pointerEvents: "none",
      }}
    />
  );
}

function FakeNotepad({ dark }: { dark: boolean }) {
  const ink = dark ? "#e6e6ea" : "#1a1a1f";
  const surface = dark ? "#2b2b30" : "#ffffff";
  const bar = dark ? "#1f1f24" : "#f3f3f5";
  return (
    <div
      style={{
        position: "absolute",
        left: NOTEPAD_BOUNDS.x,
        top: NOTEPAD_BOUNDS.y,
        width: NOTEPAD_BOUNDS.width,
        height: NOTEPAD_BOUNDS.height,
        background: surface,
        color: ink,
        borderRadius: 8,
        overflow: "hidden",
        boxShadow: "0 8px 30px rgba(0,0,0,.25)",
        font: "13px 'Segoe UI Variable Text','Segoe UI',system-ui,sans-serif",
      }}
    >
      <div
        style={{
          height: 34,
          background: bar,
          display: "flex",
          alignItems: "center",
          padding: "0 12px",
        }}
      >
        Untitled - Notepad
      </div>
      <div
        style={{
          height: 28,
          background: bar,
          display: "flex",
          gap: 16,
          alignItems: "center",
          padding: "0 12px",
          opacity: 0.8,
        }}
      >
        <span>File</span>
        <span>Edit</span>
        <span>View</span>
      </div>
      <pre style={{ margin: 0, padding: 16, font: "14px 'Cascadia Mono',Consolas,monospace" }}>
        {"Bill 2026-1117\nVendor: Acme Plumbing\nAmount: 120.00\nDue: 2026-12-01"}
      </pre>
    </div>
  );
}

function Scene({ state, dark }: { state: LeaseChipState; dark: boolean }) {
  const tokens = OVERLAY_TOKENS[dark ? "dark" : "light"];
  const geo = overlayGeometry(NOTEPAD_BOUNDS);
  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        background: dark
          ? "linear-gradient(135deg, oklch(0.2 0.022 268), oklch(0.26 0.03 268))"
          : "linear-gradient(135deg, oklch(0.94 0.02 265), oklch(0.9 0.04 268))",
      }}
    >
      <FakeNotepad dark={dark} />
      <Overlay html={ringHtml(tokens, state, false)} rect={geo.ring} />
      <Overlay html={chipHtml(tokens, state, false)} rect={geo.chip} />
    </div>
  );
}

const settled = () => expect.poll(() => document.getAnimations().length).toBe(0);

const shot = async (name: string) => {
  for (const [width, height] of [
    [1440, 900],
    [1280, 800],
  ] as const) {
    await page.viewport(width, height);
    await settled();
    await page.screenshot({ path: `${SCREENS}/${name}-${width}x${height}.png` });
  }
};

it("draws the ring and the Working chip around a leased window, light and dark", async () => {
  {
    using _theme = setTheme(false);
    await using _screen = await render(<Scene state="working" dark={false} />);
    await shot("ring-working-light");
  }
  {
    using _theme = setTheme(true);
    await using _screen = await render(<Scene state="working" dark />);
    await shot("ring-working-dark");
  }
  expect(overlayGeometry(NOTEPAD_BOUNDS).chip.y).toBeLessThan(NOTEPAD_BOUNDS.y);
});

it("turns the ring canary and offers Hand back when Will types or takes over", async () => {
  {
    using _theme = setTheme(false);
    await using _screen = await render(<Scene state="paused" dark={false} />);
    await shot("chip-paused-light");
  }
  {
    using _theme = setTheme(true);
    await using _screen = await render(<Scene state="human" dark />);
    await shot("chip-control-dark");
  }
});

it("lists windows, marks the leased one and says why an elevated app cannot be driven", async () => {
  using _area = installNativeArea([WINDOWS[0]!.ref]);
  {
    using _theme = setTheme(false);
    await using screen = await render(
      <div
        className="wh"
        style={{ position: "fixed", inset: 0, padding: 32, background: "var(--wh-paper)" }}
      >
        <NativePanel windowId={WINDOW_ID} />
      </div>,
    );
    await expect.element(screen.getByText("Elevated. Wheelhouse can't drive it.")).toBeVisible();
    await expect.element(screen.getByText("leased")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Take over" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Stop" })).toBeVisible();
    await shot("panel-elevated-light");
  }
  {
    using _theme = setTheme(true);
    await using _screen = await render(
      <div
        className="wh"
        style={{ position: "fixed", inset: 0, padding: 32, background: "var(--wh-paper)" }}
      >
        <NativePanel windowId={WINDOW_ID} />
      </div>,
    );
    await shot("panel-elevated-dark");
  }
});
