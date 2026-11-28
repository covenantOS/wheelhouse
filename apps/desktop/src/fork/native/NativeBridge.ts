import * as Electron from "electron";

import {
  NATIVE_AREA,
  NativeErrorCode,
  type NativeLaunchEntry,
  type NativeWindow,
  type NativeWindowRef,
} from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { AgentLink } from "../browser/agents/AgentLeaseRegistry.ts";
import { SlpBrowserTabBackend } from "../browser/tabs/TabEngine.ts";
import { gatedScreenshot } from "../secrets/pixelGate.ts";
import { AreaHandlerError, WheelhouseAreaBridge } from "../areas/areaRegistry.ts";
import { createBridgeCore } from "./bridgeCore.ts";
import {
  distDir,
  ensureDir,
  join,
  nativeRoot,
  readLaunchList,
  writeLaunchList,
  writePngFile,
} from "./bridgeFiles.ts";
import { createLeaseOverlay } from "./LeaseOverlay.ts";
import { NativeWorkerHost } from "./NativeWorkerHost.ts";
import { createTabVision } from "./tabVision.ts";
import type { WorkerCommand } from "./types.ts";

const COMMANDS_ROUTE = "/api/slp-browser/native/commands";
const RESULT_ROUTE = "/api/slp-browser/native/commands/result";
const REPORT_ROUTE = "/api/slp-browser/native/report";
const POLL_WAIT_MS = 25_000;
const BOUNDS_TICK = Duration.millis(250);
const POLL_BACKOFF = Duration.seconds(2);
const ISOLATED_WORLD = 1_011;

const DEFAULT_ALLOWLIST: ReadonlyArray<NativeLaunchEntry> = [
  { id: "notepad", label: "Notepad", path: "notepad.exe" },
  { id: "excel", label: "Microsoft Excel", path: "EXCEL.EXE" },
  { id: "explorer", label: "File Explorer", path: "explorer.exe" },
  { id: "quickbooks", label: "QuickBooks Desktop", path: "QBW32.EXE" },
];

const decodeErrorCodeOption = Schema.decodeUnknownOption(NativeErrorCode);
const decodeErrorCode = (code: string) => decodeErrorCodeOption(code).pipe(Option.getOrUndefined);

const PolledCommand = Schema.Struct({
  command: Schema.NullOr(Schema.Struct({ id: Schema.String, payload: Schema.Unknown })),
});
const decodePoll = Schema.decodeUnknownEffect(PolledCommand);

class NativePollError extends Schema.TaggedError<NativePollError>()("NativePollError", {
  message: Schema.String,
}) {}

const areaError = (method: string) => (cause: unknown) =>
  new AreaHandlerError({ area: "native", method, message: String(cause) });

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const link = yield* AgentLink;
    const bridge = yield* WheelhouseAreaBridge;
    const tabBackend = yield* SlpBrowserTabBackend;
    const context = yield* Effect.context<never>();
    const scope = yield* Effect.scope;
    const runInScope = <E>(effect: Effect.Effect<unknown, E>) =>
      Effect.runForkWith(context)(Effect.ignore(effect).pipe(Effect.forkIn(scope)));

    const nativeDir = nativeRoot();
    const visionDir = join(nativeDir, "vision");
    const allowlistFile = join(nativeDir, "launch-list.json");
    const preloadPath = join(distDir(), "slp-native-chip-preload.cjs");

    let allowlist: ReadonlyArray<NativeLaunchEntry> =
      (yield* Effect.promise(() => readLaunchList(allowlistFile))) ?? DEFAULT_ALLOWLIST;
    yield* Effect.promise(() => ensureDir(visionDir));

    const report = (body: Record<string, unknown>): void => {
      runInScope(link.post(REPORT_ROUTE, body));
    };

    const tabContents = new Map<string, number>();
    yield* tabBackend.subscribeTabState((tabId, state) => {
      if (state.webContentsId === null) tabContents.delete(tabId);
      else tabContents.set(tabId, state.webContentsId);
    });

    const tabVision = createTabVision({
      webContentsIdFor: (tabId) => tabContents.get(tabId) ?? null,
      gatedScreenshot: (id, params) => gatedScreenshot(id, params),
      evaluate: async (id, expression) => {
        const contents = Electron.webContents.fromId(id);
        if (contents === undefined || contents.isDestroyed()) throw new Error("The tab is gone.");
        return contents.executeJavaScriptInIsolatedWorld(ISOLATED_WORLD, [{ code: expression }]);
      },
      contentsOf: (id) => Electron.webContents.fromId(id) ?? null,
      writePng: (file, png) => writePngFile(visionDir, file, png),
      visionDir,
    });

    const workerHost: { current: NativeWorkerHost | null } = { current: null };
    const core = createBridgeCore({
      dispatchWorker: (payload, id) => {
        const host = workerHost.current;
        return host === null
          ? Promise.reject(new Error("worker host not ready"))
          : host.dispatch(payload, id);
      },
      stopWorker: () => workerHost.current?.stop(),
      report,
      leaseChanged: (window, leased) => {
        runInScope(
          bridge.emit(NATIVE_AREA, "windowLeaseChanged", {
            window: window as NativeWindowRef,
            leased,
          }),
        );
      },
      refused: (window, code) => {
        const parsed = decodeErrorCode(code);
        if (parsed === undefined) return;
        runInScope(
          bridge.emit(NATIVE_AREA, "refusal", {
            window: window as NativeWindowRef | null,
            code: parsed,
          }),
        );
      },
      createOverlay: (onAction) =>
        createLeaseOverlay(
          { BrowserWindow: Electron.BrowserWindow, ipcMain: Electron.ipcMain },
          preloadPath,
          () => Electron.nativeTheme.shouldUseDarkColors,
          onAction,
        ),
      tabVision,
    });

    workerHost.current = new NativeWorkerHost({
      visionDir,
      launchListFile: allowlistFile,
      onEvent: core.onWorkerEvent,
      onReady: (hostname, platform) => report({ kind: "hello", host: hostname, platform }),
      onExit: core.onWorkerExit,
    });
    workerHost.current.setAllowlist([...allowlist]);

    runInScope(
      Effect.forever(
        Effect.promise(core.trackBounds).pipe(Effect.andThen(Effect.sleep(BOUNDS_TICK))),
      ),
    );

    const pollOnce = Effect.gen(function* () {
      const body = yield* link.get(`${COMMANDS_ROUTE}?wait=${POLL_WAIT_MS}`);
      const { command } = yield* decodePoll(body);
      if (command === null) return;
      const workerCommand = command as WorkerCommand;
      const outcome = yield* Effect.tryPromise({
        try: () => core.runCommand(workerCommand),
        catch: (cause) =>
          new NativePollError({ message: cause instanceof Error ? cause.message : String(cause) }),
      }).pipe(
        Effect.map((result) => ({ id: workerCommand.id, ok: true, result })),
        Effect.catchTags({
          NativePollError: (error) =>
            Effect.succeed({ id: workerCommand.id, ok: false, error: error.message }),
        }),
      );
      yield* link.post(RESULT_ROUTE, outcome);
    });

    runInScope(Effect.forever(pollOnce.pipe(Effect.catch(() => Effect.sleep(POLL_BACKOFF)))));

    let seq = 0;
    yield* bridge.register(NATIVE_AREA, {
      windows: () =>
        Effect.tryPromise({
          try: () => {
            const host = workerHost.current;
            return host === null
              ? Promise.resolve([])
              : host.dispatch({ op: "windows" }, `area-windows-${++seq}`);
          },
          catch: areaError("windows"),
        }).pipe(Effect.map((result) => result as ReadonlyArray<NativeWindow>)),
      launchList: () => Effect.succeed([...allowlist]),
      updateLaunchList: (input) =>
        Effect.tryPromise({
          try: async () => {
            allowlist = input;
            await writeLaunchList(allowlistFile, allowlist);
            workerHost.current?.setAllowlist([...allowlist]);
          },
          catch: areaError("updateLaunchList"),
        }),
      release: ({ window }) => Effect.sync(() => core.takeOver(window)),
      stop: () => Effect.sync(() => core.stopAll()),
    });
  }),
);
