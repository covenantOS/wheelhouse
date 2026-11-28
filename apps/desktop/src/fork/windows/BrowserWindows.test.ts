import * as NodeEvents from "node:events";
import * as NodeSqlite from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  DEFAULT_BROWSER_SETTINGS,
  type BrowserItemId,
  type BrowserWindowMaterial,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import { DesktopEnvironment } from "../../app/DesktopEnvironment.ts";
import { DesktopPrimaryPaste } from "../../app/DesktopPrimaryPaste.ts";
import { ElectronApp } from "../../electron/ElectronApp.ts";
import { ElectronMenu } from "../../electron/ElectronMenu.ts";
import { ElectronTheme } from "../../electron/ElectronTheme.ts";
import { ElectronWindow } from "../../electron/ElectronWindow.ts";
import { PreviewManager } from "../../preview/Manager.ts";
import { PreviewPasskeys } from "../../preview/Passkeys.ts";
import { DesktopWindow } from "../../window/DesktopWindow.ts";
import { SlpBrowserStore, openForTest } from "../browser/store/BrowserStore.ts";
import { SlpBrowserTabs } from "../browser/tabs/TabEngine.ts";
import {
  claimLaunchForBrowser,
  markDesktopHostReady,
  resetDesktopHostReady,
  shouldCreateMainWindowOnLaunch,
} from "./launchPolicy.ts";
import {
  SlpBrowserLaunchLive,
  SlpBrowserWindows,
  SlpBrowserWindowsLive,
} from "./BrowserWindows.ts";
import { WindowsBuild } from "./windowChrome.ts";

class FakeWebContents extends NodeEvents.EventEmitter {
  static nextId = 100;
  readonly id = FakeWebContents.nextId++;
  setWindowOpenHandler() {}
}

class FakeWindow extends NodeEvents.EventEmitter {
  private readonly contents = new FakeWebContents();
  private destroyed = false;

  get webContents() {
    if (this.destroyed) throw new TypeError("Object has been destroyed");
    return this.contents;
  }
  private maximized = false;

  private alive() {
    if (this.destroyed) throw new TypeError("Object has been destroyed");
  }
  isDestroyed() {
    return this.destroyed;
  }
  isMaximized() {
    this.alive();
    return this.maximized;
  }
  getBounds() {
    this.alive();
    return { x: 20, y: 30, width: 900, height: 640 };
  }
  maximize() {
    this.maximized = true;
  }
  readonly overlayCalls: Array<unknown> = [];
  readonly backgroundColors: Array<string> = [];
  readonly materials: Array<string> = [];
  throwOnMaterial = false;
  setTitleBarOverlay(overlay: unknown) {
    this.alive();
    this.overlayCalls.push(overlay);
  }
  setBackgroundColor(color: string) {
    this.alive();
    this.backgroundColors.push(color);
  }
  setBackgroundMaterial(material: string) {
    this.alive();
    if (this.throwOnMaterial && material !== "none") throw new Error("unsupported");
    this.materials.push(material);
  }
  showCount = 0;
  focusCount = 0;
  readonly urls: string[] = [];
  show() {
    this.showCount += 1;
  }
  focus() {
    this.focusCount += 1;
  }
  close() {
    this.emit("close", {});
    this.destroyed = true;
    this.emit("closed");
  }
  async loadURL(url: string) {
    this.urls.push(url);
  }
}

interface HarnessOptions {
  readonly platform?: NodeJS.Platform;
  readonly windowsBuild?: number | null;
  readonly dark?: boolean;
  readonly throwOnMaterial?: boolean;
}

const makeHarness = (options: HarnessOptions = {}) => {
  const fakeWindows: FakeWindow[] = [];
  const createOptions: Array<Record<string, unknown>> = [];
  const createBehaviors: Array<unknown> = [];
  const applicationMenus: Array<unknown> = [];
  let themeUpdated: (() => void) | undefined;
  const activated: BrowserItemId[] = [];
  const woken: Array<{ readonly itemId: BrowserItemId; readonly windowId: string | null }> = [];
  let beforeQuit: (() => void) | undefined;
  let quits = 0;
  const menuActions: string[] = [];
  const electronWindow = ElectronWindow.of({
    currentMainOrFirst: Effect.succeedNone,
    create: (windowOptions: Record<string, unknown>, behavior?: unknown) =>
      Effect.sync(() => {
        createBehaviors.push(behavior);
        const window = new FakeWindow();
        window.throwOnMaterial = options.throwOnMaterial ?? false;
        fakeWindows.push(window);
        createOptions.push(windowOptions);
        return window;
      }),
  } as unknown as ElectronWindow["Service"]);
  const dependencies = Layer.mergeAll(
    NodeServices.layer,
    Layer.succeed(HostProcess.Platform, options.platform ?? "linux"),
    Layer.succeed(WindowsBuild, options.windowsBuild ?? null),
    Layer.succeed(
      ElectronTheme,
      ElectronTheme.of({
        shouldUseDarkColors: Effect.succeed(options.dark ?? false),
        onUpdated: (listener: () => void) =>
          Effect.sync(() => {
            themeUpdated = listener;
          }),
      } as unknown as ElectronTheme["Service"]),
    ),
    Layer.succeed(ElectronWindow, electronWindow),
    Layer.succeed(
      ElectronMenu,
      ElectronMenu.of({
        setApplicationMenu: (template: unknown) =>
          Effect.sync(() => {
            applicationMenus.push(template);
          }),
      } as unknown as ElectronMenu["Service"]),
    ),
    Layer.succeed(
      DesktopWindow,
      DesktopWindow.of({
        revealOrCreateMain: Effect.succeedNone,
        dispatchMenuAction: (action: string) =>
          Effect.sync(() => {
            menuActions.push(action);
          }),
      } as unknown as DesktopWindow["Service"]),
    ),
    Layer.succeed(
      DesktopEnvironment,
      DesktopEnvironment.of({
        isDevelopment: true,
        preloadPath: "/tmp/preload.cjs",
      } as DesktopEnvironment["Service"]),
    ),
    Layer.succeed(
      ElectronApp,
      ElectronApp.of({
        on: (name: string, listener: (...args: unknown[]) => void) => {
          if (name === "before-quit") beforeQuit = listener as () => void;
          return Effect.void;
        },
        quit: Effect.sync(() => {
          quits += 1;
        }),
      } as unknown as ElectronApp["Service"]),
    ),
    Layer.succeed(
      PreviewManager,
      PreviewManager.of({
        isBrowserPartition: () => true,
        prepareWebview: () => Effect.void,
      } as unknown as PreviewManager["Service"]),
    ),
    Layer.succeed(
      PreviewPasskeys,
      PreviewPasskeys.of({ bridgeEnabled: false } as PreviewPasskeys["Service"]),
    ),
    Layer.succeed(DesktopPrimaryPaste, DesktopPrimaryPaste.of({ enabled: true })),
    Layer.succeed(
      SlpBrowserTabs,
      SlpBrowserTabs.of({
        activateItem: (input: { readonly itemId: BrowserItemId }) =>
          Effect.sync(() => {
            activated.push(input.itemId);
          }),
        wakeItem: (itemId: BrowserItemId, windowId?: string | null) =>
          Effect.sync(() => {
            woken.push({ itemId, windowId: windowId ?? null });
          }),
        deleteItems: () => Effect.succeed([]),
      } as unknown as SlpBrowserTabs["Service"]),
    ),
    Layer.effect(
      SlpBrowserStore,
      openForTest({ database: new NodeSqlite.DatabaseSync(":memory:") }),
    ).pipe(Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layerPosix))),
  );
  const provide = <A, E>(effect: Effect.Effect<A, E, SlpBrowserWindows | SlpBrowserStore>) =>
    effect.pipe(
      Effect.provide(
        Layer.mergeAll(dependencies, SlpBrowserWindowsLive.pipe(Layer.provideMerge(dependencies))),
      ),
      Effect.scoped,
    );
  return {
    provide,
    activated,
    woken,
    fakeWindows,
    createOptions,
    createBehaviors,
    applicationMenus,
    themeUpdated: () => themeUpdated?.(),
    quit: () => beforeQuit?.(),
    quits: () => quits,
    menuActions,
  };
};

describe("SlpBrowserWindows lifecycle", () => {
  it.effect("opens an external URL in Little Arc with a live item and forgets it on close", () =>
    Effect.gen(function* () {
      const harness = makeHarness();
      yield* harness.provide(
        Effect.gen(function* () {
          const store = yield* SlpBrowserStore;
          const windows = yield* SlpBrowserWindows;
          yield* store.createSpace({ name: "Personal" });
          const little = yield* windows.openLittleWindow({
            url: "https://example.com/from-another-app",
            profileId: "default",
          });
          assert.isNotNull(little.activeItemId);
          const itemId = little.activeItemId!;
          const item = yield* store.getItem(itemId);
          assert.strictEqual(item.url, "https://example.com/from-another-app");
          assert.isNull(item.spaceId);
          assert.deepStrictEqual(harness.activated, [itemId]);
          yield* windows.closeWindow(little.id);
          assert.deepStrictEqual(yield* store.listWindowRows(), []);
        }),
      );
    }),
  );

  it.effect("keeps quit-time browser rows but drops a window the user closed earlier", () =>
    Effect.gen(function* () {
      const harness = makeHarness();
      yield* harness.provide(
        Effect.gen(function* () {
          const store = yield* SlpBrowserStore;
          const windows = yield* SlpBrowserWindows;
          const closed = yield* windows.openBrowserWindow({});
          yield* windows.closeWindow(closed.id);
          assert.deepStrictEqual(yield* store.listWindowRows(), []);

          const restored = yield* windows.openBrowserWindow({});
          harness.quit();
          yield* windows.closeWindow(restored.id);
          assert.deepStrictEqual(
            (yield* store.listWindowRows()).map((row) => row.id),
            [restored.id],
          );
        }),
      );
    }),
  );

  it.effect("a relaunch wakes each restored window's selected tab and leaves the rest asleep", () =>
    Effect.gen(function* () {
      const harness = makeHarness();
      yield* harness.provide(
        Effect.gen(function* () {
          const store = yield* SlpBrowserStore;
          const windows = yield* SlpBrowserWindows;
          const space = yield* store.createSpace({ name: "Personal" });
          const selected = yield* store.createItem({
            spaceId: space.id,
            kind: "today",
            url: "https://selected.example/",
            title: "Selected",
          });
          yield* store.createItem({
            spaceId: space.id,
            kind: "today",
            url: "https://other.example/",
            title: "Other",
          });
          const opened = yield* windows.openBrowserWindow({ spaceId: space.id });
          yield* store.patchWindowRow(opened.id, { activeItemId: selected.id });
          harness.quit();
          yield* windows.closeWindow(opened.id);
          harness.woken.length = 0;
          yield* windows.restoreSessionWindows();
          assert.deepStrictEqual(harness.woken, [{ itemId: selected.id, windowId: opened.id }]);
        }),
      );
    }),
  );

  it.effect("closing a window during quit never reads its destroyed webContents", () =>
    Effect.gen(function* () {
      const harness = makeHarness();
      yield* harness.provide(
        Effect.gen(function* () {
          const windows = yield* SlpBrowserWindows;
          const opened = yield* windows.openBrowserWindow({});
          harness.quit();
          yield* windows.closeWindow(opened.id);
          assert.strictEqual(harness.fakeWindows[0]?.isDestroyed(), true);
        }),
      );
    }),
  );

  it.effect("quits while a theme change still has window chrome pending", () =>
    Effect.gen(function* () {
      const harness = makeHarness({ platform: "win32", windowsBuild: 22631 });
      yield* harness.provide(
        Effect.gen(function* () {
          const windows = yield* SlpBrowserWindows;
          const first = yield* windows.openBrowserWindow({});
          const second = yield* windows.openLittleWindow({ profileId: "default" });
          const overlays = harness.fakeWindows.map((window) => window.overlayCalls.length);
          harness.themeUpdated();
          harness.quit();
          yield* windows.closeWindow(first.id);
          yield* TestClock.adjust("50 millis");
          yield* windows.closeWindow(second.id);
          yield* TestClock.adjust("250 millis");
          harness.themeUpdated();
          yield* TestClock.adjust("250 millis");
          assert.deepStrictEqual(
            harness.fakeWindows.map((window) => window.isDestroyed()),
            [true, true],
          );
          assert.deepStrictEqual(
            harness.fakeWindows.map((window) => window.overlayCalls.length),
            overlays,
          );
        }),
      );
    }),
  );

  it.effect("a window closed while its chrome is pending is never touched again", () =>
    Effect.gen(function* () {
      const harness = makeHarness({ platform: "win32", windowsBuild: 22631 });
      yield* harness.provide(
        Effect.gen(function* () {
          const windows = yield* SlpBrowserWindows;
          const closing = yield* windows.openBrowserWindow({});
          yield* windows.openBrowserWindow({});
          harness.themeUpdated();
          yield* windows.closeWindow(closing.id);
          const closedCalls = harness.fakeWindows[0]?.overlayCalls.length;
          const openCalls = harness.fakeWindows[1]?.overlayCalls.length ?? 0;
          yield* TestClock.adjust("250 millis");
          assert.strictEqual(harness.fakeWindows[0]?.overlayCalls.length, closedCalls);
          assert.isAbove(harness.fakeWindows[1]?.overlayCalls.length ?? 0, openCalls);
        }),
      );
    }),
  );

  it.effect("Ctrl+Q and Ctrl+, from a focused page quit and open Settings", () =>
    Effect.gen(function* () {
      const harness = makeHarness();
      yield* harness.provide(
        Effect.gen(function* () {
          const windows = yield* SlpBrowserWindows;
          yield* windows.openBrowserWindow({});
          const guest = new NodeEvents.EventEmitter();
          harness.fakeWindows[0]?.webContents.emit("did-attach-webview", {}, guest);
          const press = (key: string, control: boolean) => {
            let prevented = false;
            guest.emit(
              "before-input-event",
              { preventDefault: () => (prevented = true) },
              { type: "keyDown", key, control, meta: false, alt: false, shift: false },
            );
            return prevented;
          };
          assert.strictEqual(press("c", true), false);
          assert.strictEqual(press("q", false), false);
          assert.strictEqual(press(",", true), true);
          assert.strictEqual(press("q", true), true);
          yield* Effect.yieldNow;
          assert.strictEqual(harness.quits(), 1);
          assert.deepStrictEqual(harness.menuActions, ["open-settings"]);
        }),
      );
    }),
  );

  it.effect("opens one mission window and remembers its bounds", () =>
    Effect.gen(function* () {
      const harness = makeHarness();
      yield* harness.provide(
        Effect.gen(function* () {
          const windows = yield* SlpBrowserWindows;
          const store = yield* SlpBrowserStore;
          const first = yield* windows.openMissionWindow({ view: null });
          assert.match(String(harness.createOptions[0]?.width), /^1440$/);
          assert.strictEqual(harness.createOptions[0]?.height, 900);
          assert.deepStrictEqual(harness.createBehaviors[0], {
            auxiliary: true,
            appearanceManaged: true,
          });
          assert.strictEqual(
            JSON.stringify(harness.applicationMenus[0]).includes("CommandOrControl+Shift+M"),
            true,
          );

          const second = yield* windows.openMissionWindow({ view: "grid" });
          assert.strictEqual(second, first);
          assert.strictEqual(harness.fakeWindows.length, 1);
          assert.include(harness.fakeWindows[0]?.urls.at(-1), "?view=grid");

          yield* windows.closeWindow(first);
          yield* Effect.yieldNow;
          const saved = (yield* store.listWindowRows()).find((row) => row.kind === "mission");
          assert.strictEqual(saved?.id, first);
          assert.deepStrictEqual(saved?.bounds, { x: 20, y: 30, width: 900, height: 640 });

          const reopened = yield* windows.openMissionWindow({ view: null });
          assert.strictEqual(reopened, first);
          assert.strictEqual(harness.fakeWindows.length, 2);
          assert.strictEqual(harness.createOptions[1]?.width, 900);
          assert.strictEqual(harness.createOptions[1]?.height, 640);
        }),
      );
    }),
  );
});

const chromeInput = (windowId: string, frameColor = "#c9d3ff") => ({
  windowId: windowId as never,
  frameColor,
  symbolColor: "#101322",
  dark: false,
});

const withMaterial = (material: BrowserWindowMaterial) =>
  Effect.gen(function* () {
    const store = yield* SlpBrowserStore;
    yield* store.setSettings({ ...DEFAULT_BROWSER_SETTINGS, windowMaterial: material });
  });

describe("SlpBrowserWindows title bar", () => {
  it.effect("draws native caption buttons over a framed window on Windows", () =>
    Effect.gen(function* () {
      const harness = makeHarness({ platform: "win32", windowsBuild: 22631, dark: true });
      yield* harness.provide(
        Effect.gen(function* () {
          const windows = yield* SlpBrowserWindows;
          yield* windows.openBrowserWindow({});
          const options = harness.createOptions[0]!;
          assert.strictEqual(options.titleBarStyle, "hidden");
          assert.notProperty(options, "frame");
          assert.strictEqual((options.titleBarOverlay as { height: number }).height, 40);
          assert.strictEqual(options.backgroundColor, "#14161d");
          assert.notProperty(options, "backgroundMaterial");
        }),
      );
    }),
  );

  it.effect("keeps the frameless traffic-light window on macOS and Linux", () =>
    Effect.gen(function* () {
      for (const platform of ["darwin", "linux"] as const) {
        const harness = makeHarness({ platform });
        yield* harness.provide(
          Effect.gen(function* () {
            const windows = yield* SlpBrowserWindows;
            yield* windows.openBrowserWindow({});
            const options = harness.createOptions[0]!;
            assert.strictEqual(options.frame, false);
            assert.strictEqual(options.titleBarStyle, "hiddenInset");
            assert.strictEqual(options.backgroundColor, "#0b0d0f");
            assert.notProperty(options, "titleBarOverlay");
            assert.notProperty(options, "backgroundMaterial");
            const state = yield* windows.setWindowChrome(
              chromeInput((yield* windows.listOpen())[0]!.id),
            );
            assert.deepStrictEqual(state, { material: "solid", captionOverlay: false });
            assert.deepStrictEqual(harness.fakeWindows[0]!.overlayCalls, []);
          }),
        );
      }
    }),
  );

  it.effect(
    "is opaque by default and uses Mica only when the setting and Windows 11 allow it",
    () =>
      Effect.gen(function* () {
        const off = makeHarness({ platform: "win32", windowsBuild: 22631 });
        yield* off.provide(
          Effect.gen(function* () {
            const windows = yield* SlpBrowserWindows;
            const opened = yield* windows.openBrowserWindow({});
            assert.notProperty(off.createOptions[0]!, "backgroundMaterial");
            assert.notStrictEqual(off.createOptions[0]!.backgroundColor, "#00000000");
            const state = yield* windows.setWindowChrome(chromeInput(opened.id));
            assert.strictEqual(state.material, "solid");
            assert.deepStrictEqual(off.fakeWindows[0]!.materials, ["none"]);
          }),
        );

        const on = makeHarness({ platform: "win32", windowsBuild: 22631 });
        yield* on.provide(
          Effect.gen(function* () {
            const windows = yield* SlpBrowserWindows;
            yield* withMaterial("mica");
            const opened = yield* windows.openBrowserWindow({});
            assert.strictEqual(on.createOptions[0]!.backgroundMaterial, "mica");
            assert.strictEqual(on.createOptions[0]!.backgroundColor, "#00000000");
            const state = yield* windows.setWindowChrome(chromeInput(opened.id));
            assert.deepStrictEqual(state, { material: "mica", captionOverlay: true });
            assert.deepStrictEqual(on.fakeWindows[0]!.materials, ["mica"]);
          }),
        );

        const windows10 = makeHarness({ platform: "win32", windowsBuild: 19045 });
        yield* windows10.provide(
          Effect.gen(function* () {
            const windows = yield* SlpBrowserWindows;
            yield* withMaterial("mica");
            const opened = yield* windows.openBrowserWindow({});
            assert.notProperty(windows10.createOptions[0]!, "backgroundMaterial");
            assert.notStrictEqual(windows10.createOptions[0]!.backgroundColor, "#00000000");
            const state = yield* windows.setWindowChrome(chromeInput(opened.id));
            assert.strictEqual(state.material, "solid");
          }),
        );
      }),
  );

  it.effect("falls back to the opaque frame when the system refuses the material", () =>
    Effect.gen(function* () {
      const harness = makeHarness({
        platform: "win32",
        windowsBuild: 22631,
        throwOnMaterial: true,
      });
      yield* harness.provide(
        Effect.gen(function* () {
          const windows = yield* SlpBrowserWindows;
          yield* withMaterial("mica");
          const opened = yield* windows.openBrowserWindow({});
          const state = yield* windows.setWindowChrome(chromeInput(opened.id, "#aabbcc"));
          assert.strictEqual(state.material, "solid");
          const fake = harness.fakeWindows[0]!;
          assert.strictEqual(fake.materials.at(-1), "none");
          assert.strictEqual(fake.backgroundColors.at(-1), "#aabbcc");
          assert.deepStrictEqual(fake.overlayCalls.at(-1), {
            color: "#aabbcc",
            symbolColor: "#101322",
            height: 40,
          });
        }),
      );
    }),
  );

  it.effect("sizes Little Arc's captions to its header and never gives it Mica", () =>
    Effect.gen(function* () {
      const harness = makeHarness({ platform: "win32", windowsBuild: 22631 });
      yield* harness.provide(
        Effect.gen(function* () {
          const store = yield* SlpBrowserStore;
          const windows = yield* SlpBrowserWindows;
          yield* store.createSpace({ name: "Personal" });
          yield* withMaterial("mica");
          const little = yield* windows.openLittleWindow({ profileId: "default" });
          const options = harness.createOptions[0]!;
          assert.strictEqual((options.titleBarOverlay as { height: number }).height, 48);
          assert.notProperty(options, "backgroundMaterial");
          const state = yield* windows.setWindowChrome(chromeInput(little.id));
          assert.deepStrictEqual(state, { material: "solid", captionOverlay: true });
        }),
      );
    }),
  );

  it.effect("applies the space colors to the caption buttons and survives a theme sync", () =>
    Effect.gen(function* () {
      const harness = makeHarness({ platform: "win32", windowsBuild: 22631 });
      yield* harness.provide(
        Effect.gen(function* () {
          const windows = yield* SlpBrowserWindows;
          const opened = yield* windows.openBrowserWindow({});
          yield* windows.setWindowChrome(chromeInput(opened.id, "#d8def9"));
          const fake = harness.fakeWindows[0]!;
          assert.deepStrictEqual(fake.overlayCalls.at(-1), {
            color: "#d8def9",
            symbolColor: "#101322",
            height: 40,
          });
          assert.strictEqual(fake.backgroundColors.at(-1), "#d8def9");
          const before = fake.overlayCalls.length;
          harness.themeUpdated();
          yield* TestClock.adjust("250 millis");
          yield* Effect.promise(() => new Promise<void>((resolve) => resolve()));
          assert.isAbove(fake.overlayCalls.length, before);
          assert.strictEqual((fake.overlayCalls.at(-1) as { color: string }).color, "#d8def9");
        }),
      );
    }),
  );

  it.effect(
    "hands launch to main window honestly when desktop host readiness times out after 30s",
    () =>
      Effect.gen(function* () {
        resetDesktopHostReady();
        claimLaunchForBrowser();
        let revealMainCalls = 0;
        const storeLayer = Layer.effect(
          SlpBrowserStore,
          openForTest({ database: new NodeSqlite.DatabaseSync(":memory:") }),
        ).pipe(Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layerPosix)));

        const tabsLayer = Layer.succeed(
          SlpBrowserTabs,
          SlpBrowserTabs.of({
            start: () => Effect.void,
          } as unknown as SlpBrowserTabs["Service"]),
        );
        const openCalls: number[] = [];
        const windowsLayer = Layer.succeed(
          SlpBrowserWindows,
          SlpBrowserWindows.of({
            openBrowserWindow: () =>
              Effect.sync(() => {
                openCalls.push(1);
                return {} as never;
              }),
            restoreSessionWindows: () => Effect.void,
            listOpen: () => Effect.succeed([]),
          } as unknown as SlpBrowserWindows["Service"]),
        );
        const appLayer = Layer.succeed(
          ElectronApp,
          ElectronApp.of({
            whenReady: Effect.void,
          } as unknown as ElectronApp["Service"]),
        );
        const desktopWinLayer = Layer.succeed(
          DesktopWindow,
          DesktopWindow.of({
            revealOrCreateMain: Effect.sync(() => {
              revealMainCalls += 1;
            }),
          } as unknown as DesktopWindow["Service"]),
        );

        yield* Effect.gen(function* () {
          yield* TestClock.adjust("30 seconds");
          yield* Effect.yieldNow;
          assert.strictEqual(openCalls.length, 0);
          assert.strictEqual(revealMainCalls, 1);
          assert.strictEqual(shouldCreateMainWindowOnLaunch(), true);
        }).pipe(
          Effect.provide(
            SlpBrowserLaunchLive.pipe(
              Layer.provide(
                Layer.mergeAll(storeLayer, tabsLayer, windowsLayer, appLayer, desktopWinLayer),
              ),
            ),
          ),
          Effect.scoped,
          Effect.ensuring(
            Effect.sync(() => {
              claimLaunchForBrowser();
              markDesktopHostReady();
            }),
          ),
        );
      }),
  );
});
