import * as Electron from "electron";

import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import type {
  BrowserWindowId,
  BrowserWindowKind,
  BrowserThreadRef,
  BrowserWindowState,
  OpenBrowserWindowInput,
  OpenLittleWindowInput,
  OpenMissionWindowInput,
  UpdateWindowInput,
} from "@t3tools/contracts";
import {
  browserShortcutFor,
  DEFAULT_BROWSER_SETTINGS,
  SLP_BROWSER_EVENTS,
  LITTLE_WINDOW_DEFAULT_SIZE,
  type BrowserWindowMaterial,
  type WindowChromeInput,
  type WindowChromeState,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { SecureRandom } from "effect/crypto";

import { DesktopEnvironment } from "../../app/DesktopEnvironment.ts";
import { DesktopPrimaryPaste } from "../../app/DesktopPrimaryPaste.ts";
import { ElectronApp } from "../../electron/ElectronApp.ts";
import { ElectronMenu } from "../../electron/ElectronMenu.ts";
import { ElectronTheme } from "../../electron/ElectronTheme.ts";
import { ElectronWindow } from "../../electron/ElectronWindow.ts";
import { getDesktopUrl } from "../../electron/ElectronProtocol.ts";
import {
  awaitDesktopHostReady,
  handLaunchToMainWindow,
  setBrowserActivator,
} from "./launchPolicy.ts";
import {
  DesktopWindow,
  type DesktopWindowError,
  hardenAttachingWebview,
} from "../../window/DesktopWindow.ts";
import { PreviewManager } from "../../preview/Manager.ts";
import { PreviewPasskeys } from "../../preview/Passkeys.ts";
import { SlpBrowserStore, type SlpBrowserStoreFailure } from "../browser/store/BrowserStore.ts";
import { SlpBrowserTabs } from "../browser/tabs/TabEngine.ts";
import { quitsWithLastVisibleWindow } from "./closeQuit.ts";
import { appShortcutFor, type AppShortcut } from "./appShortcuts.ts";
import { registerBrowserHost } from "./BrowserHosts.ts";
import {
  captionOverlayFor,
  defaultChromeColors,
  effectiveMaterial,
  windowChromeOptions,
  WindowsBuild,
  type ChromeColors,
  type ChromeInputs,
} from "./windowChrome.ts";

export class SlpBrowserWindowError extends Schema.TaggedError<SlpBrowserWindowError>()(
  "SlpBrowserWindowError",
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}

export type SlpBrowserWindowFailure = SlpBrowserWindowError | SlpBrowserStoreFailure;

const newWindowId = (kind: BrowserWindowKind): BrowserWindowId =>
  `${kind === "browser" ? "bw" : kind === "little" ? "lw" : "mw"}-${SecureRandom.uuidV4Unsafe().slice(0, 8)}` as BrowserWindowId;

export class SlpBrowserWindows extends Context.Service<
  SlpBrowserWindows,
  {
    readonly openBrowserWindow: (
      input: OpenBrowserWindowInput,
    ) => Effect.Effect<BrowserWindowState, SlpBrowserWindowFailure>;
    readonly openLittleWindow: (
      input: OpenLittleWindowInput,
    ) => Effect.Effect<BrowserWindowState, SlpBrowserWindowFailure>;
    readonly openMissionWindow: (
      input: OpenMissionWindowInput,
    ) => Effect.Effect<BrowserWindowId, SlpBrowserWindowFailure>;
    readonly updateWindow: (
      input: UpdateWindowInput,
    ) => Effect.Effect<void, SlpBrowserWindowFailure>;
    /**
     * Apply a shell's title bar colors to its native caption buttons and re-assert the backdrop
     * from the current setting. Answers what is really applied; the renderer paints from that.
     */
    readonly setWindowChrome: (
      input: WindowChromeInput,
    ) => Effect.Effect<WindowChromeState, SlpBrowserWindowFailure>;
    readonly closeWindow: (
      windowId: BrowserWindowId,
    ) => Effect.Effect<void, SlpBrowserWindowFailure>;
    /** The Electron window behind a persisted id, when it is open. */
    readonly electronWindowFor: (windowId: BrowserWindowId) => Electron.BrowserWindow | null;
    /** Map a host renderer's `webContents.id` back to its fork window. */
    readonly windowIdForWebContents: (webContentsId: number) => BrowserWindowId | null;
    readonly listOpen: () => Effect.Effect<ReadonlyArray<BrowserWindowState>>;
    /** Reopen every persisted browser window row. Called once at app start. */
    readonly restoreSessionWindows: () => Effect.Effect<void, SlpBrowserWindowFailure>;
    /** Focus the ordinary T3 main window (FocusT3Window channel). */
    readonly focusT3Window: (
      thread?: BrowserThreadRef | undefined,
    ) => Effect.Effect<void, SlpBrowserWindowFailure>;
  }
>()("@t3tools/desktop/fork/windows/BrowserWindows/SlpBrowserWindows") {}

export const SlpBrowserWindowsLive = Layer.effect(
  SlpBrowserWindows,
  Effect.gen(function* () {
    const electronWindow = yield* ElectronWindow;
    const electronApp = yield* ElectronApp;
    const electronMenu = yield* ElectronMenu;
    const electronTheme = yield* ElectronTheme;
    const desktopWindow = yield* DesktopWindow;
    const store = yield* SlpBrowserStore;
    const tabs = yield* SlpBrowserTabs;
    const environment = yield* DesktopEnvironment;
    const previewManager = yield* PreviewManager;
    const passkeys = yield* PreviewPasskeys;
    const primaryPaste = yield* DesktopPrimaryPaste;
    const runFork = Effect.runForkWith(yield* Effect.context<never>());
    const platform = yield* HostProcess.Platform;
    const windowsBuild = yield* WindowsBuild;
    let quitting = false;
    let pendingChrome: Fiber.Fiber<void, unknown> | null = null;
    const cancelPendingChrome = () => {
      if (pendingChrome === null) return;
      runFork(Fiber.interrupt(pendingChrome));
      pendingChrome = null;
    };
    yield* electronApp.on("before-quit", () => {
      quitting = true;
      cancelPendingChrome();
    });

    const openWindows = new Map<BrowserWindowId, Electron.BrowserWindow>();
    setBrowserActivator(() => {
      const browserWindows = [...openWindows.entries()]
        .filter(
          ([id, window]) => chromeByWindow.get(id)?.kind === "browser" && !window.isDestroyed(),
        )
        .map(([, window]) => window);
      const target =
        browserWindows.find((window) => window === Electron.BrowserWindow.getFocusedWindow()) ??
        browserWindows.at(-1);
      if (target === undefined) return false;
      if (target.isMinimized()) target.restore();
      target.show();
      target.focus();
      return true;
    });
    const lastFocusedMain = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
    const chromeByWindow = new Map<
      BrowserWindowId,
      { readonly kind: BrowserWindowKind; colors: ChromeColors }
    >();

    const chromeInputs = (
      kind: BrowserWindowKind,
      material: BrowserWindowMaterial,
      colors: ChromeColors,
    ): ChromeInputs => ({ platform, kind, material, windowsBuild, colors });

    const currentMaterial = Effect.fn("SlpBrowserWindows.currentMaterial")(function* () {
      const settings = yield* store.getSettings().pipe(Effect.option);
      return Option.isSome(settings)
        ? settings.value.windowMaterial
        : DEFAULT_BROWSER_SETTINGS.windowMaterial;
    });

    const applyChrome = (
      window: Electron.BrowserWindow,
      kind: BrowserWindowKind,
      material: BrowserWindowMaterial,
      colors: ChromeColors,
    ): WindowChromeState => {
      const inputs = chromeInputs(kind, material, colors);
      if (platform !== "win32" || window.isDestroyed()) {
        return { material: "solid", captionOverlay: false };
      }
      const options = windowChromeOptions(inputs);
      let applied = effectiveMaterial(inputs);
      try {
        if (options.titleBarOverlay !== undefined) {
          window.setTitleBarOverlay(options.titleBarOverlay);
        }
        window.setBackgroundColor(options.backgroundColor);
        window.setBackgroundMaterial(options.backgroundMaterial ?? "none");
      } catch (cause) {
        applied = "solid";
        runFork(Effect.logWarning("Wheelhouse could not apply the window material", { cause }));
        const solid = windowChromeOptions(chromeInputs(kind, "solid", colors));
        try {
          window.setBackgroundMaterial("none");
          window.setBackgroundColor(solid.backgroundColor);
          if (solid.titleBarOverlay !== undefined) window.setTitleBarOverlay(solid.titleBarOverlay);
        } catch {
          // The window is already opaque from creation.
        }
      }
      return { material: applied, captionOverlay: captionOverlayFor(inputs) };
    };
    const windowIdByContentsId = new Map<number, BrowserWindowId>();
    const harden = hardenAttachingWebview({
      isBrowserPartition: (partition) => previewManager.isBrowserPartition(partition),
      passkeys: { bridgeEnabled: passkeys.bridgeEnabled },
      primaryPaste: { enabled: primaryPaste.enabled },
    });

    /**
     * The main app's theme sync resets every overlay window to its own caption colors when the
     * system theme changes; this runs after it and puts the space colors back.
     */
    const reapplyAllChrome = Effect.fn("SlpBrowserWindows.reapplyAllChrome")(function* () {
      if (quitting) return;
      const material = yield* currentMaterial();
      for (const [windowId, known] of chromeByWindow) {
        const window = openWindows.get(windowId);
        if (window !== undefined) applyChrome(window, known.kind, material, known.colors);
      }
    });
    if (platform === "win32") {
      yield* electronTheme.onUpdated(() => {
        if (quitting) return;
        cancelPendingChrome();
        pendingChrome = runFork(
          Effect.andThen(Effect.sleep(Duration.millis(100)), reapplyAllChrome()),
        );
      });
    }

    const windowUrl = (
      kind: BrowserWindowKind,
      windowId: BrowserWindowId,
      view: OpenMissionWindowInput["view"] = null,
    ): string => {
      const base = getDesktopUrl(environment.isDevelopment);
      const route =
        kind === "browser"
          ? `/browser/${windowId}`
          : kind === "little"
            ? `/little/${windowId}`
            : `/mission/${windowId}${view === null ? "" : `?view=${view}`}`;
      return `${base}#${route}`;
    };

    const runAppShortcut = (shortcut: AppShortcut) => {
      const action: Effect.Effect<unknown, DesktopWindowError | SlpBrowserWindowFailure> =
        shortcut === "quit"
          ? electronApp.quit
          : shortcut === "settings"
            ? desktopWindow.dispatchMenuAction("open-settings", { reveal: true })
            : shortcut === "new-browser-window"
              ? openBrowserWindow({})
              : shortcut === "new-little-window"
                ? openLittleWindow({})
                : openMissionWindow({ view: null });
      return Effect.asVoid(action).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Wheelhouse could not run an app shortcut from a page", {
            shortcut,
            cause,
          }),
        ),
      );
    };

    const persistBounds = (windowId: BrowserWindowId, window: Electron.BrowserWindow) =>
      Effect.suspend(() => {
        if (window.isDestroyed()) return Effect.void;
        const bounds = window.getBounds();
        const normalized = window.isMaximized() ? undefined : bounds;
        return store
          .patchWindowRow(windowId, {
            bounds: normalized === undefined ? null : normalized,
            maximized: window.isMaximized(),
          })
          .pipe(Effect.ignore);
      });

    const create = Effect.fn("SlpBrowserWindows.create")(function* (
      kind: BrowserWindowKind,
      state: BrowserWindowState,
      parent?: Electron.BrowserWindow,
    ) {
      const windowId = state.id;
      const colors = defaultChromeColors(yield* electronTheme.shouldUseDarkColors);
      const material = yield* currentMaterial();
      const bounds = state.bounds ?? {
        x: undefined,
        y: undefined,
        width: kind === "little" ? LITTLE_WINDOW_DEFAULT_SIZE.width : 1440,
        height: kind === "little" ? LITTLE_WINDOW_DEFAULT_SIZE.height : 900,
      };
      const xy: { x: number; y: number } | {} =
        bounds !== null && bounds !== undefined ? { x: bounds.x, y: bounds.y } : {};
      const window = yield* electronWindow
        .create(
          {
            ...xy,
            width: bounds?.width ?? 1200,
            height: bounds?.height ?? 800,
            minWidth: kind === "browser" ? 480 : kind === "mission" ? 900 : 360,
            minHeight: kind === "browser" ? 360 : kind === "mission" ? 600 : 300,
            show: false,
            ...(parent === undefined ? {} : { parent }),
            ...windowChromeOptions(chromeInputs(kind, material, colors)),
            ...(kind === "mission" ? { titleBarStyle: "hidden" as const } : {}),
            webPreferences: {
              preload: environment.preloadPath,
              backgroundThrottling: false,
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true,
              webviewTag: true,
              disableHtmlFullscreenWindowResize: true,
            },
          },
          { auxiliary: true, appearanceManaged: true },
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new SlpBrowserWindowError({
                operation: "create",
                message: `Could not create ${kind} window.`,
                cause,
              }),
          ),
        );
      openWindows.set(windowId, window);
      chromeByWindow.set(windowId, { kind, colors });
      const contentsId = window.webContents.id;
      windowIdByContentsId.set(contentsId, windowId);
      registerBrowserHost(window.webContents);
      // Guests may only attach with a real browser partition; everything else is denied.
      window.webContents.on("will-attach-webview", harden);
      window.webContents.on("did-attach-webview", (_event, contents) => {
        runFork(previewManager.prepareWebview(contents));
        contents.on("before-input-event", (event, input) => {
          if (input.type !== "keyDown" || window.isDestroyed()) return;
          const appShortcut = appShortcutFor(
            {
              key: input.key,
              ctrl: input.control,
              meta: input.meta,
              alt: input.alt,
              shift: input.shift,
            },
            platform === "darwin",
          );
          if (appShortcut !== null) {
            event.preventDefault();
            runFork(runAppShortcut(appShortcut));
            return;
          }
          const command = browserShortcutFor(
            {
              key: input.key,
              ctrl: input.control,
              meta: input.meta,
              alt: input.alt,
              shift: input.shift,
            },
            platform === "darwin",
          );
          if (command === null) return;
          event.preventDefault();
          window.webContents.send(SLP_BROWSER_EVENTS.shellCommand.channel, { windowId, command });
        });
      });
      window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

      const persist = () => runFork(persistBounds(windowId, window));
      // The T3 window loads hidden, so closing the last visible window would leave the app
      // running with nothing on screen. Quit as the close starts: waiting for `closed` makes
      // the shutdown wait on the window's renderer and guests being torn down first.
      const quitsWhenLastVisibleWindowCloses = () =>
        quitsWithLastVisibleWindow({
          platform,
          quitting,
          others: (Electron.BrowserWindow?.getAllWindows?.() ?? []).filter(
            (other) => other !== window,
          ),
        });
      window.on("close", () => {
        if (quitsWhenLastVisibleWindowCloses()) Electron.app.quit();
      });
      window.on("close", persist);
      window.on("moved", persist);
      window.on("resized", persist);
      window.on("maximize", persist);
      window.on("unmaximize", persist);
      window.on("closed", () => {
        chromeByWindow.delete(windowId);
        openWindows.delete(windowId);
        windowIdByContentsId.delete(contentsId);
        if (quitting) return;
        if (quitsWhenLastVisibleWindowCloses()) {
          Electron.app.quit();
          return;
        }
        runFork(
          Effect.gen(function* () {
            const row = yield* store.getWindowRow(windowId).pipe(Effect.option);
            if (Option.isSome(row) && row.value.kind === "mission") return;
            if (Option.isSome(row) && row.value.activeItemId !== null) {
              const item = yield* store.getItem(row.value.activeItemId).pipe(Effect.option);
              if (Option.isSome(item) && item.value.spaceId === null) {
                yield* store.deleteItems([item.value.id]).pipe(Effect.ignore);
              }
            }
            yield* store.removeWindowRow(windowId).pipe(Effect.ignore);
          }),
        );
      });
      // The app's hash router replaces the URL while the first load runs, which Electron reports
      // as an aborted load (ERR_FAILED) although the page loaded; the main window ignores it too.
      void window.loadURL(windowUrl(kind, windowId)).catch((cause: unknown) => {
        runFork(Effect.logWarning("Wheelhouse window load did not finish", { windowId, cause }));
      });
      if (state.maximized) window.maximize();
      window.show();
      return window;
    });

    const openBrowserWindow: SlpBrowserWindows["Service"]["openBrowserWindow"] = Effect.fn(
      "openBrowserWindow",
    )(function* (input: OpenBrowserWindowInput) {
      const windowId = newWindowId("browser");
      const initial: BrowserWindowState = {
        id: windowId,
        kind: "browser",
        bounds: null,
        maximized: false,
        activeSpaceId: input.spaceId ?? null,
        activeItemId: null,
        sidebarWidth: 264,
        sidebarCollapsed: false,
        panelOpen: false,
        panelWidth: 360,
        panelThread: null,
      };
      yield* store.upsertWindowRow(initial);
      yield* create("browser", initial);
      return initial;
    });

    const openLittleWindow: SlpBrowserWindows["Service"]["openLittleWindow"] = Effect.fn(
      "SlpBrowserWindows.openLittleWindow",
    )(function* (input: OpenLittleWindowInput) {
      const windowId = newWindowId("little");
      const spaces = yield* store.listSpaces();
      const activeSpace =
        spaces.find((space) => space.profileId === (input.profileId ?? "default")) ??
        spaces[0] ??
        (yield* store.createSpace({ name: "Personal", icon: "✦", color: "#5865d8" }));
      let initial: BrowserWindowState = {
        id: windowId,
        kind: "little",
        bounds: null,
        maximized: false,
        activeSpaceId: activeSpace.id,
        activeItemId: null,
        sidebarWidth: 264,
        sidebarCollapsed: true,
        panelOpen: false,
        panelWidth: 360,
        panelThread: null,
      };
      yield* store.upsertWindowRow(initial);
      if (input.url !== undefined) {
        const item = yield* store.createItem(
          { kind: "today", url: input.url, title: input.url },
          { allowGlobalToday: true },
        );
        initial = yield* store.patchWindowRow(windowId, { activeItemId: item.id });
      }
      yield* create("little", initial);
      if (initial.activeItemId !== null) {
        yield* tabs.activateItem({ windowId, itemId: initial.activeItemId }).pipe(
          Effect.mapError(
            (cause) =>
              new SlpBrowserWindowError({
                operation: "openLittleWindow",
                message: "Could not open the Little Arc tab.",
                cause,
              }),
          ),
        );
      }
      return initial;
    });

    const openMissionWindow: SlpBrowserWindows["Service"]["openMissionWindow"] = Effect.fn(
      "SlpBrowserWindows.openMissionWindow",
    )(function* (input) {
      const existing = [...openWindows].find(
        ([windowId]) => chromeByWindow.get(windowId)?.kind === "mission",
      );
      if (existing !== undefined) {
        const [windowId, window] = existing;
        if (!window.isDestroyed()) {
          if (input.view !== null) {
            yield* Effect.tryPromise({
              try: () => window.loadURL(windowUrl("mission", windowId, input.view)),
              catch: (cause) =>
                new SlpBrowserWindowError({
                  operation: "focusMission",
                  message: "Could not select the mission-control view.",
                  cause,
                }),
            });
          }
          window.show();
          window.focus();
          return windowId;
        }
      }
      const saved = (yield* store.listWindowRows()).find((row) => row.kind === "mission");
      const state: BrowserWindowState = saved ?? {
        id: newWindowId("mission"),
        kind: "mission",
        bounds: null,
        maximized: false,
        activeSpaceId: null,
        activeItemId: null,
        sidebarWidth: 264,
        sidebarCollapsed: true,
        panelOpen: false,
        panelWidth: 360,
        panelThread: null,
      };
      yield* store.upsertWindowRow(state);
      const focusedParent = yield* Ref.get(lastFocusedMain);
      yield* create(
        "mission",
        state,
        Option.isSome(focusedParent) ? focusedParent.value : undefined,
      );
      return state.id;
    });

    const updateWindow: SlpBrowserWindows["Service"]["updateWindow"] = (input) =>
      store
        .patchWindowRow(input.windowId, {
          ...(input.sidebarWidth !== undefined ? { sidebarWidth: input.sidebarWidth } : {}),
          ...(input.sidebarCollapsed !== undefined
            ? { sidebarCollapsed: input.sidebarCollapsed }
            : {}),
          ...(input.panelOpen !== undefined ? { panelOpen: input.panelOpen } : {}),
          ...(input.panelWidth !== undefined ? { panelWidth: input.panelWidth } : {}),
          ...(input.panelThread !== undefined ? { panelThread: input.panelThread } : {}),
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new SlpBrowserWindowError({
                operation: "updateWindow",
                message: `Could not update window ${input.windowId}.`,
                cause,
              }),
          ),
          Effect.asVoid,
        );

    const setWindowChrome: SlpBrowserWindows["Service"]["setWindowChrome"] = Effect.fn(
      "SlpBrowserWindows.setWindowChrome",
    )(function* (input) {
      const window = openWindows.get(input.windowId);
      const known = chromeByWindow.get(input.windowId);
      if (window === undefined || known === undefined || window.isDestroyed()) {
        return { material: "solid", captionOverlay: false } satisfies WindowChromeState;
      }
      known.colors = {
        frameColor: input.frameColor,
        symbolColor: input.symbolColor,
        dark: input.dark,
      };
      return applyChrome(window, known.kind, yield* currentMaterial(), known.colors);
    });

    const closeWindow: SlpBrowserWindows["Service"]["closeWindow"] = (windowId) =>
      Effect.suspend(() => {
        const window = openWindows.get(windowId);
        if (window !== undefined && !window.isDestroyed()) window.close();
        return Effect.void;
      });

    const service: SlpBrowserWindows["Service"] = {
      openBrowserWindow,
      openLittleWindow,
      openMissionWindow,
      updateWindow,
      setWindowChrome,
      closeWindow,
      electronWindowFor: (windowId) => {
        const window = openWindows.get(windowId);
        return window !== undefined && !window.isDestroyed() ? window : null;
      },
      windowIdForWebContents: (webContentsId) => windowIdByContentsId.get(webContentsId) ?? null,
      listOpen: () =>
        Effect.succeed(
          [...openWindows.keys()].map((windowId) => {
            const window = openWindows.get(windowId)!;
            return {
              id: windowId,
              kind: chromeByWindow.get(windowId)?.kind ?? "browser",
              bounds: window.isMaximized() ? null : window.getBounds(),
              maximized: window.isMaximized(),
              activeSpaceId: null,
              activeItemId: null,
              sidebarWidth: 264,
              sidebarCollapsed: false,
              panelOpen: false,
              panelWidth: 0,
              panelThread: null,
            } satisfies BrowserWindowState;
          }),
        ),
      restoreSessionWindows: Effect.fn("restoreSessionWindows")(function* () {
        const rows = yield* store.listWindowRows();
        for (const row of rows) {
          if (row.kind !== "browser" || openWindows.has(row.id)) continue;
          const created = yield* Effect.exit(create("browser", row));
          if (created._tag === "Failure" || row.activeItemId === null) continue;
          yield* tabs.wakeItem(row.activeItemId, row.id).pipe(Effect.ignore);
        }
      }),
      focusT3Window: Effect.fn("focusT3Window")(function* (thread) {
        const main = yield* desktopWindow.revealOrCreateMain.pipe(Effect.option);
        if (main._tag === "None" || main.value.isDestroyed()) return;
        const contents = main.value.webContents;
        if (thread !== undefined) {
          const route = `#/${encodeURIComponent(thread.environmentId)}/${encodeURIComponent(thread.threadId)}`;
          const navigate = () =>
            void contents
              .executeJavaScript(`window.location.hash = ${JSON.stringify(route)};`)
              .catch(() => undefined);
          if (contents.isLoading()) contents.once("did-finish-load", navigate);
          else navigate();
        }
        main.value.show();
        main.value.focus();
      }),
    };

    if (platform === "win32") {
      yield* Effect.gen(function* () {
        const focused = yield* electronWindow.currentMainOrFirst;
        if (Option.isSome(focused) && !focused.value.isDestroyed()) {
          yield* Ref.set(lastFocusedMain, focused);
        }
        yield* Effect.sleep(Duration.seconds(3));
      }).pipe(Effect.forever, Effect.forkScoped);
    }
    yield* electronMenu.setApplicationMenu([
      ...(platform === "darwin" ? [{ role: "appMenu" as const }] : []),
      {
        label: "File",
        submenu: [
          {
            label: "Mission control",
            accelerator: "CommandOrControl+Shift+M",
            click: () =>
              runFork(
                openMissionWindow({ view: null }).pipe(
                  Effect.catch((cause) =>
                    Effect.logWarning("Wheelhouse could not open Mission control", { cause }),
                  ),
                ),
              ),
          },
          { type: "separator" },
          { role: platform === "darwin" ? "close" : "quit" },
        ],
      },
      { role: "editMenu" },
      {
        role: "help",
        submenu: [
          {
            label: "Wheelhouse by Keystone",
            click: () => void Electron.shell.openExternal("https://keystonecloud.ai"),
          },
        ],
      },
    ]);
    return service;
  }),
);

/**
 * Starts the tab engine and opens the browser on launch: a first space on a fresh store, then the persisted browser windows
 * (Settings: restore windows on launch) or one new browser window.
 */
export const SlpBrowserLaunchLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const windows = yield* SlpBrowserWindows;
    const store = yield* SlpBrowserStore;
    const electronApp = yield* ElectronApp;
    const desktopWindow = yield* DesktopWindow;
    // Tab state, history, open-link routing (Peek), archive and sleep sweeps.
    yield* (yield* SlpBrowserTabs).start();
    yield* Effect.forkScoped(
      Effect.gen(function* () {
        yield* electronApp.whenReady;
        // Startup registers the app protocol, IPC handlers, stored settings, and local backend;
        // fail recoverably on launch timeout instead of proceeding without host readiness.
        const readySignal = yield* Effect.promise(() => awaitDesktopHostReady()).pipe(
          Effect.as(true),
          Effect.timeoutOption(Duration.seconds(30)),
        );
        if (readySignal._tag === "None") {
          return yield* new SlpBrowserWindowError({
            operation: "awaitDesktopHostReady",
            message: "Desktop host backend did not become ready within 30 seconds.",
          });
        }
        if ((yield* store.listSpaces()).length === 0) {
          yield* store.createSpace({ name: "Personal", icon: "✦", color: "#5865d8" });
        }
        const settings = yield* store.getSettings();
        const saved = (yield* store.listWindowRows()).filter((row) => row.kind === "browser");
        if (settings.restoreWindowsOnLaunch && saved.length > 0) {
          yield* windows
            .restoreSessionWindows()
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logError(
                  "Wheelhouse could not restore its windows; opening a new one",
                  cause,
                ),
              ),
            );
        }
        if ((yield* windows.listOpen()).some((window) => window.kind === "browser")) return;
        yield* windows.openBrowserWindow({}).pipe(
          Effect.retry({ times: 1 }),
          Effect.tapCause((cause) =>
            Effect.logError("Wheelhouse could not open a browser window on launch", cause),
          ),
        );
      }).pipe(
        Effect.catchCause(() =>
          Effect.sync(handLaunchToMainWindow).pipe(
            Effect.andThen(desktopWindow.revealOrCreateMain),
            Effect.ignore,
          ),
        ),
      ),
    );
  }),
);
