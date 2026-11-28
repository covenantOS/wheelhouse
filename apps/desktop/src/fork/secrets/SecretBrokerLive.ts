/**
 * Wires the secret broker into the desktop: one long poll against the server's job queue,
 * handlers that resolve credentials and seeds from the desktop's own stores, the page driver over
 * `webContents`, the screenshot blur guard on every tab's debugger, and the Settings > Agents >
 * Two-factor area handlers. Values exist only inside this process for the span of one job.
 */
import { BrowserWindow, dialog, webContents } from "electron";

import { SECRET_JOB_ROUTES, SECRETS_AREA } from "@t3tools/contracts";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as DesktopAppIdentity from "../../app/DesktopAppIdentity.ts";
import { ElectronSafeStorage } from "../../electron/ElectronSafeStorage.ts";
import { AreaHandlerError, WheelhouseAreaBridge } from "../areas/areaRegistry.ts";
import { AgentLink, layerAgentLink } from "../browser/agents/AgentLeaseRegistry.ts";
import { SlpBrowserStore } from "../browser/store/BrowserStore.ts";
import { SlpBrowserTabBackend } from "../browser/tabs/TabEngine.ts";
import { registerDesktopCdpTap } from "../cdpTaps.ts";
import {
  seedsFromBitwardenCsv,
  seedsFromBitwardenJson,
  type ImportedSeed,
} from "./bitwardenTotp.ts";
import {
  dispatchBrokerJob,
  registerBrokerHandler,
  type BrokerJob,
  type BrokerResult,
} from "./jobRegistry.ts";
import { unlockWithHuman } from "./humanUnlock.ts";
import { GUARD_STYLE_SOURCE } from "./pageScripts.ts";
import { makeBrokerHandlers, type PageDriver } from "./SecretBroker.ts";
import { secretDocuments } from "./secretDocuments.ts";
import { makeSeedVault, type SeedVault } from "./SeedVault.ts";
import { makeFetchTransport, makeSessionVaultClient } from "./SessionVaultClient.ts";

const CLAIM_ROUTE = SECRET_JOB_ROUTES.claim;
const RESULT_ROUTE = SECRET_JOB_ROUTES.result;
const OTP_SETTINGS_ROUTE = "/api/slp-browser/otp/settings";
const LOCKS_ROUTE = SECRET_JOB_ROUTES.locks;
const UNLOCK_BEGIN_ROUTE = SECRET_JOB_ROUTES.unlockBegin;
const UNLOCK_ROUTE = SECRET_JOB_ROUTES.unlock;
const ISOLATED_WORLD = 7_141;
const POLL_WAIT_MS = 20_000;

/** The one place that turns a tab id into a page driver; exported for the files lane's sorter. */
export const tabWebContentsIds = new Map<string, number>();

const navigationEpochs = new Map<number, number>();
const watchedGuests = new Set<number>();

const isMainFrameDocumentNavigation = (args: ReadonlyArray<unknown>): boolean => {
  const details = args[0];
  if (typeof details === "object" && details !== null && "isMainFrame" in details) {
    const record = details as { isMainFrame?: unknown; isSameDocument?: unknown };
    return record.isMainFrame === true && record.isSameDocument !== true;
  }
  return args[3] === true && args[2] !== true;
};

/**
 * Counts each main-frame document change of a guest from the main process, so a fill bound to
 * one navigation notices the next before its value leaves; the document's secret record goes
 * with it.
 */
const watchNavigations = (guest: Electron.WebContents) => {
  if (watchedGuests.has(guest.id)) return;
  watchedGuests.add(guest.id);
  const id = guest.id;
  const bump = () => {
    navigationEpochs.set(id, (navigationEpochs.get(id) ?? 0) + 1);
    secretDocuments.clear(id);
  };
  const emitter = guest as unknown as NodeJS.EventEmitter;
  emitter.on("did-start-navigation", (...args: unknown[]) => {
    if (isMainFrameDocumentNavigation(args)) bump();
  });
  emitter.on("did-navigate", bump);
  emitter.on("render-process-gone", bump);
  emitter.once("destroyed", () => {
    watchedGuests.delete(id);
    navigationEpochs.delete(id);
    secretDocuments.clear(id);
  });
};

const frameOf = (guest: Electron.WebContents) => {
  const main = guest.mainFrame as
    | (Electron.WebFrameMain & { readonly frameTreeNodeId?: number; readonly detached?: boolean })
    | undefined;
  if (main === undefined || main.detached === true) return null;
  return {
    frame: `${main.processId}:${main.routingId}:${main.frameTreeNodeId ?? 0}`,
    epoch: navigationEpochs.get(guest.id) ?? 0,
    url: main.url === "" ? guest.getURL() : main.url,
  };
};

const pageFor = (tabId: string): PageDriver | null => {
  const id = tabWebContentsIds.get(tabId);
  const guest = id === undefined ? undefined : webContents.fromId(id);
  if (guest === undefined || guest.isDestroyed()) return null;
  watchNavigations(guest);
  return {
    webContentsId: guest.id,
    frame: () => (guest.isDestroyed() ? null : frameOf(guest)),
    evaluate: <T>(expression: string) =>
      guest.executeJavaScriptInIsolatedWorld(ISOLATED_WORLD, [{ code: expression }]) as Promise<T>,
  };
};

const confirmUnlock = async (): Promise<boolean> => {
  const options: Electron.MessageBoxOptions = {
    type: "warning",
    buttons: ["Unlock", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    message: "Unlock this tab for agents?",
    detail:
      "Wheelhouse filled a password or code here and could not confirm the page is clear. Agents regain page reads and scripts for this tab. Screenshots stay masked.",
  };
  const parent = BrowserWindow.getFocusedWindow();
  const { response } =
    parent === null
      ? await dialog.showMessageBox(options)
      : await dialog.showMessageBox(parent, options);
  return response === 0;
};

const areaError = (method: string) => (cause: unknown) =>
  new AreaHandlerError({
    area: "secrets",
    method,
    message: `The server did not answer: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const link = yield* AgentLink;
    const bridge = yield* WheelhouseAreaBridge;
    const backend = yield* SlpBrowserTabBackend;
    const store = yield* SlpBrowserStore;
    const safeStorage = yield* ElectronSafeStorage;
    const identity = yield* DesktopAppIdentity.DesktopAppIdentity;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const context = yield* Effect.context<never>();
    const runPromise = Effect.runPromiseWith(context);
    const runFork = Effect.runForkWith(context);

    const keystoneUrl = yield* Config.option(Config.String("KEYSTONE_URL"));
    const keystoneToken = yield* Config.option(Config.String("KEYSTONE_API_KEY"));

    const userData = yield* identity.resolveUserDataPath;
    const seedFile = path.join(userData, "slp-browser", "totp-seeds.json");
    const seeds: SeedVault = makeSeedVault({
      read: () =>
        runPromise(
          fileSystem.readFileString(seedFile).pipe(Effect.orElseSucceed((): string | null => null)),
        ),
      write: (text) =>
        runPromise(
          fileSystem
            .makeDirectory(path.dirname(seedFile), { recursive: true })
            .pipe(Effect.andThen(fileSystem.writeFileString(seedFile, text, { mode: 0o600 }))),
        ),
      encrypt: (text) =>
        runPromise(
          safeStorage
            .encryptString(text)
            .pipe(Effect.map((bytes) => Buffer.from(bytes).toString("base64"))),
        ),
      decrypt: (blob) => runPromise(safeStorage.decryptString(Buffer.from(blob, "base64"))),
    });

    yield* backend.subscribeTabState((tabId, state) => {
      if (state.webContentsId !== null) {
        tabWebContentsIds.set(tabId, state.webContentsId);
        const guest = webContents.fromId(state.webContentsId);
        if (guest !== undefined && !guest.isDestroyed()) watchNavigations(guest);
      } else tabWebContentsIds.delete(tabId);
    });

    const handlers = makeBrokerHandlers({
      sources: {
        usernames: (origin) =>
          runPromise(
            store.listCredentials(origin as never).pipe(
              Effect.map((rows) => rows.map((row) => row.username)),
              Effect.orElseSucceed((): string[] => []),
            ),
          ),
        password: (origin, username) =>
          runPromise(
            Effect.gen(function* () {
              const rows = yield* store.listCredentials(origin as never);
              const row = rows.find((entry) => entry.username === username);
              if (row === undefined) return null;
              const blob = yield* store.getCredentialSecret(row.id);
              const password = yield* safeStorage.decryptString(blob);
              yield* store.touchCredentialUsed(row.id);
              return password;
            }).pipe(Effect.orElseSucceed((): string | null => null)),
          ),
        totpSeed: (origin, username) => seeds.get(origin, username),
        totpUsernames: (origin) => seeds.usernames(origin),
      },
      pageFor,
      now: () => DateTime.toEpochMillis(DateTime.nowUnsafe()),
      sleep: (ms) => runPromise(Effect.sleep(Duration.millis(ms))),
    });
    const unregisterHandlers = Object.entries(handlers).map(([kind, handler]) =>
      registerBrokerHandler(kind, handler),
    );
    yield* Effect.addFinalizer(() => Effect.sync(() => unregisterHandlers.forEach((off) => off())));

    const unregisterGuard = registerDesktopCdpTap({
      name: "secretGuard",
      attached(_id, send) {
        void send("Page.enable", {})
          .then(() =>
            send("Page.addScriptToEvaluateOnNewDocument", {
              source: GUARD_STYLE_SOURCE,
              runImmediately: true,
            }),
          )
          .catch(() => undefined);
      },
      message() {},
      detached() {},
    });
    yield* Effect.addFinalizer(() => Effect.sync(unregisterGuard));

    const handle = (job: BrokerJob) =>
      Effect.promise(() => dispatchBrokerJob(job)).pipe(
        Effect.flatMap((result: BrokerResult) => link.post(RESULT_ROUTE, result)),
        Effect.catch(() => Effect.void),
      );

    const poll = Effect.gen(function* () {
      const body = (yield* link.get(`${CLAIM_ROUTE}?wait=${POLL_WAIT_MS}`)) as {
        jobs?: ReadonlyArray<BrokerJob>;
      };
      for (const job of body.jobs ?? []) runFork(handle(job));
    }).pipe(
      Effect.catch(() => Effect.sleep(Duration.seconds(3))),
      Effect.forever,
    );
    yield* Effect.forkScoped(poll);

    yield* bridge.register(SECRETS_AREA, {
      listOtpSettings: () =>
        link.get(OTP_SETTINGS_ROUTE).pipe(
          Effect.map((body) => ((body as { settings?: unknown[] }).settings ?? []) as never),
          Effect.mapError(areaError("listOtpSettings")),
        ),
      updateOtpSettings: (input) =>
        link
          .post(OTP_SETTINGS_ROUTE, input)
          .pipe(Effect.mapError(areaError("updateOtpSettings")), Effect.asVoid),
      importTotp: (input) =>
        Effect.tryPromise({
          try: () => importBitwardenSeeds(seeds, input.text, input.format),
          catch: () =>
            new AreaHandlerError({
              area: "secrets",
              method: "importTotp",
              message: "Could not read that export.",
            }),
        }).pipe(Effect.map((stored) => ({ stored }))),
      listTabLocks: () =>
        link.get(LOCKS_ROUTE).pipe(
          Effect.map((body) => ((body as { locks?: unknown[] }).locks ?? []) as never),
          Effect.mapError(areaError("listTabLocks")),
        ),
      unlockTab: (input) =>
        Effect.tryPromise({
          try: () =>
            unlockWithHuman(
              {
                confirm: confirmUnlock,
                begin: (tabId) =>
                  runPromise(
                    link.post(UNLOCK_BEGIN_ROUTE, { tabId }).pipe(
                      Effect.map((body) => (body as { gesture?: unknown }).gesture),
                      Effect.map((gesture) => (typeof gesture === "string" ? gesture : null)),
                      Effect.orElseSucceed(() => null),
                    ),
                  ),
                finish: (tabId, gesture) =>
                  runPromise(
                    link
                      .post(UNLOCK_ROUTE, { tabId, gesture })
                      .pipe(
                        Effect.map((body) => (body as { unlocked?: unknown }).unlocked === true),
                      ),
                  ),
              },
              input.tabId,
            ),
          catch: areaError("unlockTab"),
        }).pipe(Effect.asVoid),
      listVaultSessions: () =>
        Effect.tryPromise({
          try: async () => {
            if (
              Option.isNone(keystoneUrl) ||
              Option.isNone(keystoneToken) ||
              keystoneToken.value === ""
            )
              return [];
            return makeSessionVaultClient(
              makeFetchTransport(new URL(keystoneUrl.value).origin, keystoneToken.value),
            ).list();
          },
          catch: areaError("listVaultSessions"),
        }).pipe(Effect.orElseSucceed(() => [])) as never,
    });
  }),
).pipe(Layer.provideMerge(layerAgentLink));

/** Imports seeds from an unencrypted Bitwarden export the user picked; returns the count stored. */
const importBitwardenSeeds = async (
  vault: SeedVault,
  text: string,
  format: "csv" | "json",
): Promise<number> => {
  const items: ReadonlyArray<ImportedSeed> =
    format === "csv" ? seedsFromBitwardenCsv(text) : seedsFromBitwardenJson(text);
  let stored = 0;
  for (const item of items) {
    if (await vault.put(item.origin, item.username, item.raw)) stored += 1;
  }
  return stored;
};
