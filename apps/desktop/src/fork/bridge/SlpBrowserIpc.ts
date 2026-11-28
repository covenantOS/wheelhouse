import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { BrowserItemId, BrowserProfile } from "@t3tools/contracts";
import { dialog, ipcMain, webContents } from "electron";
import { SecureRandom } from "effect/crypto";
import {
  AgentRequestId,
  AutofillFill,
  AutofillFillRequest,
  AutofillQuery,
  AutofillSubmitted,
  AutofillSuggestions,
  BUILT_IN_BROWSER_PROFILES,
  BrowserProfileId,
  BrowserProfileName,
  BrowserShellCommandEvent,
  BrowserStoreEvent,
  SLP_AUTOFILL_GUEST_CHANNELS,
  SLP_BROWSER_EVENTS,
  SLP_BROWSER_INVOKE,
} from "@t3tools/contracts";

import {
  make as makeDesktopIpc,
  DesktopIpcUntrustedSenderError,
  makeIpcMethod,
  type DesktopIpcInvokeEvent,
  type DesktopIpcMethod,
} from "../../ipc/DesktopIpc.js";
import { ElectronWindow } from "../../electron/ElectronWindow.js";
import { ElectronSafeStorage } from "../../electron/ElectronSafeStorage.js";
import { DesktopClientSettings } from "../../settings/DesktopClientSettings.js";
import { PreviewManager } from "../../preview/Manager.js";
import { isBrowserHost } from "../windows/BrowserHosts.ts";
import { fetchSearchSuggestions } from "../browser/searchSuggestions.ts";
import { SlpBrowserStore } from "../browser/store/BrowserStore.js";
import { SlpBrowserTabs } from "../browser/tabs/TabEngine.js";
import { SlpBrowserWindows } from "../windows/BrowserWindows.js";
import { SlpBrowserAgentContext, SlpBrowserAgentHooks, SlpBrowserArcImport } from "./AgentHooks.js";

type EventName = keyof typeof SLP_BROWSER_EVENTS;

/** The page origin of an autofill guest frame; a page may only read or save its own logins. */
const frameOrigin = (frame: Electron.WebFrameMain | null | undefined): string | null => {
  if (frame === null || frame === undefined) return null;
  const origin = frame.origin;
  return origin === "" || origin === "null" ? null : origin;
};

const eventPayloadEncoders = Object.fromEntries(
  (Object.keys(SLP_BROWSER_EVENTS) as Array<EventName>).map((name) => [
    name,
    Schema.encodeUnknownEffect(SLP_BROWSER_EVENTS[name].payload),
  ]),
) as Record<EventName, (payload: unknown) => Effect.Effect<unknown, Schema.SchemaError>>;

const encodeAutofillQuery = Schema.decodeUnknownEffect(AutofillQuery);
const encodeAutofillFillRequest = Schema.decodeUnknownEffect(AutofillFillRequest);
const encodeAutofillSubmitted = Schema.decodeUnknownEffect(AutofillSubmitted);
const encodeAutofillSuggestions = Schema.encodeUnknownEffect(AutofillSuggestions);
const encodeAutofillFill = Schema.encodeUnknownEffect(AutofillFill);
const encodeBrowserStoreEvent = Schema.encodeUnknownEffect(BrowserStoreEvent);
const encodeBrowserProfileId = Schema.decodeEffect(BrowserProfileId);
const encodeBrowserProfileName = Schema.decodeEffect(BrowserProfileName);

/**
 * Main-side `SlpBrowserBridge`: one decoded `ipcMain.handle` per contract invoke channel, plus
 * event broadcast (`storeChanged`, `openRequest`, …) to every window. Registration and listeners
 * live in the layer's scope so app shutdown tears them down.
 */
export class SlpBrowserBridge extends Context.Service<
  SlpBrowserBridge,
  {
    /** Push a shell command to the browser window that should act on it. */
    readonly emitShellCommand: (
      windowId: import("@t3tools/contracts").BrowserWindowId,
      command: import("@t3tools/contracts").BrowserShellCommand,
    ) => Effect.Effect<void>;
    /** Lanes L3+ broadcast through here. */
    readonly broadcast: (
      event: keyof typeof SLP_BROWSER_EVENTS,
      payload: unknown,
    ) => Effect.Effect<void, Schema.SchemaError>;
  }
>()("@t3tools/desktop/fork/bridge/SlpBrowserIpc/SlpBrowserBridge") {}

export const SlpBrowserBridgeLive = Layer.effect(
  SlpBrowserBridge,
  Effect.gen(function* () {
    const store = yield* SlpBrowserStore;
    const tabs = yield* SlpBrowserTabs;
    const windows = yield* SlpBrowserWindows;
    const agentHooks = yield* SlpBrowserAgentHooks;
    const agentContext = yield* SlpBrowserAgentContext;
    const arcImport = yield* SlpBrowserArcImport;
    const clientSettings = yield* DesktopClientSettings;
    const electronWindow = yield* ElectronWindow;
    const previewManager = yield* PreviewManager;
    const safeStorage = yield* ElectronSafeStorage;
    const runFork = Effect.runForkWith(yield* Effect.context<never>());
    const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());

    /**
     * The stock `DesktopIpc` layer only trusts the main window's renderer. Browser and Little
     * windows are app shell renderers too, so the fork registers its channels on an instance
     * whose guard also accepts registered browser hosts.
     */
    const browserIpc = makeDesktopIpc(ipcMain, (event: DesktopIpcInvokeEvent) =>
      Effect.map(electronWindow.main, (main) => {
        if (
          Option.isSome(main) &&
          main.value.webContents.id === event.sender.id &&
          main.value.webContents.mainFrame === event.senderFrame
        ) {
          return true;
        }
        return isBrowserHost(webContents.fromId(event.sender.id));
      }),
    );

    /** Autofill guest channels come from webview pages hosted by a fork window, never shell renderers. */
    const guestIsBrowser = (senderId: number) => {
      const guest = webContents.fromId(senderId);
      return (
        guest !== undefined &&
        !guest.isDestroyed() &&
        guest.getType() === "webview" &&
        isBrowserHost(guest.hostWebContents)
      );
    };

    const broadcast = Effect.fn("SlpBrowserBridge.broadcast")(function* (
      event: keyof typeof SLP_BROWSER_EVENTS,
      payload: unknown,
    ) {
      const spec = SLP_BROWSER_EVENTS[event];
      const encoded = yield* eventPayloadEncoders[event](payload);
      yield* electronWindow.sendAll(spec.channel, encoded);
    });

    const profiles = Effect.map(clientSettings.get, (maybe) => {
      const custom = Option.isSome(maybe) ? (maybe.value.browserProfiles ?? []) : [];
      const seen = new Set(BUILT_IN_BROWSER_PROFILES.map((profile) => profile.id));
      const merged: BrowserProfile[] = [...BUILT_IN_BROWSER_PROFILES];
      for (const profile of custom) {
        if (seen.has(profile.id)) continue;
        seen.add(profile.id);
        merged.push(profile);
      }
      return merged;
    });

    const methods: Array<DesktopIpcMethod<unknown, never>> = [
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.getSnapshot.channel,
        payload: SLP_BROWSER_INVOKE.getSnapshot.input,
        result: SLP_BROWSER_INVOKE.getSnapshot.output,
        handler: () => store.snapshot(),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.createSpace.channel,
        payload: SLP_BROWSER_INVOKE.createSpace.input,
        result: SLP_BROWSER_INVOKE.createSpace.output,
        handler: (input) => store.createSpace(input),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.updateSpace.channel,
        payload: SLP_BROWSER_INVOKE.updateSpace.input,
        result: SLP_BROWSER_INVOKE.updateSpace.output,
        handler: (input) => store.updateSpace(input),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.deleteSpace.channel,
        payload: SLP_BROWSER_INVOKE.deleteSpace.input,
        result: SLP_BROWSER_INVOKE.deleteSpace.output,
        handler: (input) => store.deleteSpace(input),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.moveSpace.channel,
        payload: SLP_BROWSER_INVOKE.moveSpace.input,
        result: SLP_BROWSER_INVOKE.moveSpace.output,
        handler: (input) => store.moveSpace(input),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.separateSpaceProfile.channel,
        payload: SLP_BROWSER_INVOKE.separateSpaceProfile.input,
        result: SLP_BROWSER_INVOKE.separateSpaceProfile.output,
        handler: Effect.fn("handler")(function* (input) {
          const space = yield* store.getSpace(input.spaceId);
          const existing = yield* profiles;
          const profileId = yield* encodeBrowserProfileId(
            `space-${input.spaceId}`.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 48),
          );
          const name = yield* encodeBrowserProfileName(
            input.profileName ?? `${space.name} profile`.slice(0, 48),
          );
          if (!existing.some((profile) => profile.id === profileId)) {
            const current = yield* clientSettings.get;
            if (Option.isSome(current)) {
              yield* clientSettings.set({
                ...current.value,
                browserProfiles: [
                  ...(current.value.browserProfiles ?? []),
                  { id: profileId, name, kind: "persistent" },
                ],
              });
            }
          }
          return yield* store.updateSpace({ spaceId: input.spaceId, profileId });
        }),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.createItem.channel,
        payload: SLP_BROWSER_INVOKE.createItem.input,
        result: SLP_BROWSER_INVOKE.createItem.output,
        handler: (input) => tabs.createItem(input),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.updateItem.channel,
        payload: SLP_BROWSER_INVOKE.updateItem.input,
        result: SLP_BROWSER_INVOKE.updateItem.output,
        handler: (input) => store.updateItem(input),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.moveItem.channel,
        payload: SLP_BROWSER_INVOKE.moveItem.input,
        result: SLP_BROWSER_INVOKE.moveItem.output,
        handler: (input) => store.moveItem(input),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.archiveItems.channel,
        payload: SLP_BROWSER_INVOKE.archiveItems.input,
        result: SLP_BROWSER_INVOKE.archiveItems.output,
        handler: (input) => tabs.archiveItems(input.itemIds),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.restoreItem.channel,
        payload: SLP_BROWSER_INVOKE.restoreItem.input,
        result: SLP_BROWSER_INVOKE.restoreItem.output,
        handler: (input) => store.restoreItem(input.itemId),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.deleteItems.channel,
        payload: SLP_BROWSER_INVOKE.deleteItems.input,
        result: SLP_BROWSER_INVOKE.deleteItems.output,
        handler: (input) => Effect.asVoid(tabs.deleteItems(input.itemIds)),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.resetItemToPinnedUrl.channel,
        payload: SLP_BROWSER_INVOKE.resetItemToPinnedUrl.input,
        result: SLP_BROWSER_INVOKE.resetItemToPinnedUrl.output,
        handler: (input) =>
          Effect.andThen(tabs.resetItemToPinnedUrl(input.itemId), store.getItem(input.itemId)),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.searchArchivedItems.channel,
        payload: SLP_BROWSER_INVOKE.searchArchivedItems.input,
        result: SLP_BROWSER_INVOKE.searchArchivedItems.output,
        handler: (input) => store.searchArchivedItems(input),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.searchSuggestions.channel,
        payload: SLP_BROWSER_INVOKE.searchSuggestions.input,
        result: SLP_BROWSER_INVOKE.searchSuggestions.output,
        handler: (input) =>
          store.getSettings().pipe(
            Effect.flatMap((settings) =>
              settings.searchSuggestions
                ? Effect.promise(() =>
                    fetchSearchSuggestions({
                      engine: settings.defaultSearchEngine,
                      query: input.query,
                    }),
                  )
                : Effect.succeed([]),
            ),
          ),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.createSplit.channel,
        payload: SLP_BROWSER_INVOKE.createSplit.input,
        result: SLP_BROWSER_INVOKE.createSplit.output,
        handler: (input) => store.createSplit(input),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.updateSplit.channel,
        payload: SLP_BROWSER_INVOKE.updateSplit.input,
        result: SLP_BROWSER_INVOKE.updateSplit.output,
        handler: (input) => store.updateSplit(input),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.dissolveSplit.channel,
        payload: SLP_BROWSER_INVOKE.dissolveSplit.input,
        result: SLP_BROWSER_INVOKE.dissolveSplit.output,
        handler: (input) => store.dissolveSplit(input.splitId),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.activateItem.channel,
        payload: SLP_BROWSER_INVOKE.activateItem.input,
        result: SLP_BROWSER_INVOKE.activateItem.output,
        handler: (input) => tabs.activateItem(input),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.activateSpace.channel,
        payload: SLP_BROWSER_INVOKE.activateSpace.input,
        result: SLP_BROWSER_INVOKE.activateSpace.output,
        handler: (input) => tabs.activateSpace(input),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.wakeItem.channel,
        payload: SLP_BROWSER_INVOKE.wakeItem.input,
        result: SLP_BROWSER_INVOKE.wakeItem.output,
        handler: (input) => tabs.wakeItem(input.itemId),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.sleepItem.channel,
        payload: SLP_BROWSER_INVOKE.sleepItem.input,
        result: SLP_BROWSER_INVOKE.sleepItem.output,
        handler: (input) => tabs.sleepItem(input.itemId),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.reopenClosedItem.channel,
        payload: SLP_BROWSER_INVOKE.reopenClosedItem.input,
        result: SLP_BROWSER_INVOKE.reopenClosedItem.output,
        handler: (input) => tabs.reopenClosedItem(input.windowId),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.openBrowserWindow.channel,
        payload: SLP_BROWSER_INVOKE.openBrowserWindow.input,
        result: SLP_BROWSER_INVOKE.openBrowserWindow.output,
        handler: (input) => windows.openBrowserWindow(input),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.openLittleWindow.channel,
        payload: SLP_BROWSER_INVOKE.openLittleWindow.input,
        result: SLP_BROWSER_INVOKE.openLittleWindow.output,
        handler: (input) => windows.openLittleWindow(input),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.updateWindow.channel,
        payload: SLP_BROWSER_INVOKE.updateWindow.input,
        result: SLP_BROWSER_INVOKE.updateWindow.output,
        handler: (input) =>
          Effect.andThen(windows.updateWindow(input), store.getWindowRow(input.windowId)),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.closeWindow.channel,
        payload: SLP_BROWSER_INVOKE.closeWindow.input,
        result: SLP_BROWSER_INVOKE.closeWindow.output,
        handler: (input) => windows.closeWindow(input.windowId),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.setWindowChrome.channel,
        payload: SLP_BROWSER_INVOKE.setWindowChrome.input,
        result: SLP_BROWSER_INVOKE.setWindowChrome.output,
        handler: (input) => windows.setWindowChrome(input),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.moveLittleToSpace.channel,
        payload: SLP_BROWSER_INVOKE.moveLittleToSpace.input,
        result: SLP_BROWSER_INVOKE.moveLittleToSpace.output,
        handler: Effect.fn("handler")(function* (input) {
          // Little Arc "Open in space": turn the Little's item into a real item there.
          const little = yield* store.getWindowRow(input.littleWindowId);
          const itemId = little.activeItemId;
          if (itemId === null) {
            return yield* store.createItem({
              kind: "today",
              spaceId: input.spaceId,
              url: "about:blank",
            });
          }
          return yield* store.moveItem({
            itemId,
            spaceId: input.spaceId,
            kind: "today",
            parentId: null,
            index: 0,
          });
        }),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.moveItemToWindow.channel,
        payload: SLP_BROWSER_INVOKE.moveItemToWindow.input,
        result: SLP_BROWSER_INVOKE.moveItemToWindow.output,
        handler: (input) => tabs.moveItemToWindow(input.itemId, input.targetWindowId),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.focusT3Window.channel,
        payload: SLP_BROWSER_INVOKE.focusT3Window.input,
        result: SLP_BROWSER_INVOKE.focusT3Window.output,
        handler: (thread) => windows.focusT3Window(thread),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.searchHistory.channel,
        payload: SLP_BROWSER_INVOKE.searchHistory.input,
        result: SLP_BROWSER_INVOKE.searchHistory.output,
        handler: (input) => store.searchHistory(input),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.clearHistory.channel,
        payload: SLP_BROWSER_INVOKE.clearHistory.input,
        result: SLP_BROWSER_INVOKE.clearHistory.output,
        handler: (input) => store.clearHistory(input),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.listProfiles.channel,
        payload: SLP_BROWSER_INVOKE.listProfiles.input,
        result: SLP_BROWSER_INVOKE.listProfiles.output,
        handler: () => profiles,
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.getSettings.channel,
        payload: SLP_BROWSER_INVOKE.getSettings.input,
        result: SLP_BROWSER_INVOKE.getSettings.output,
        handler: () => store.getSettings(),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.setSettings.channel,
        payload: SLP_BROWSER_INVOKE.setSettings.input,
        result: SLP_BROWSER_INVOKE.setSettings.output,
        handler: (input) => store.setSettings(input),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.getAgentContextSettings.channel,
        payload: SLP_BROWSER_INVOKE.getAgentContextSettings.input,
        result: SLP_BROWSER_INVOKE.getAgentContextSettings.output,
        handler: () => store.getAgentContextSettings(),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.setAgentContextSettings.channel,
        payload: SLP_BROWSER_INVOKE.setAgentContextSettings.input,
        result: SLP_BROWSER_INVOKE.setAgentContextSettings.output,
        handler: (input) => store.setAgentContextSettings(input),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.bootstrapAgentProject.channel,
        payload: SLP_BROWSER_INVOKE.bootstrapAgentProject.input,
        result: SLP_BROWSER_INVOKE.bootstrapAgentProject.output,
        handler: () => agentContext.bootstrap(),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.detectArc.channel,
        payload: SLP_BROWSER_INVOKE.detectArc.input,
        result: SLP_BROWSER_INVOKE.detectArc.output,
        handler: () => arcImport.detect(),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.importArc.channel,
        payload: SLP_BROWSER_INVOKE.importArc.input,
        result: SLP_BROWSER_INVOKE.importArc.output,
        handler: (input) =>
          arcImport.run(input, (progress) => {
            runFork(Effect.ignore(broadcast("importProgress", progress)));
          }),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.pickPasswordFile.channel,
        payload: SLP_BROWSER_INVOKE.pickPasswordFile.input,
        result: SLP_BROWSER_INVOKE.pickPasswordFile.output,
        handler: Effect.fn("handler")(function* () {
          const owner = yield* electronWindow.focusedMainOrFirst;
          const options: Electron.OpenDialogOptions = {
            properties: ["openFile"],
            filters: [{ name: "Password export", extensions: ["csv", "json"] }],
          };
          const picked = yield* Effect.promise(() =>
            Option.isSome(owner)
              ? dialog.showOpenDialog(owner.value, options)
              : dialog.showOpenDialog(options),
          );
          const [first] = picked.filePaths;
          return picked.canceled || first === undefined || first.trim() === "" ? null : first;
        }),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.listCredentials.channel,
        payload: SLP_BROWSER_INVOKE.listCredentials.input,
        result: SLP_BROWSER_INVOKE.listCredentials.output,
        handler: (input) => store.listCredentials(input.origin),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.deleteCredential.channel,
        payload: SLP_BROWSER_INVOKE.deleteCredential.input,
        result: SLP_BROWSER_INVOKE.deleteCredential.output,
        handler: (input) => store.deleteCredential(input.credentialId),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.respondToCredentialSavePrompt.channel,
        payload: SLP_BROWSER_INVOKE.respondToCredentialSavePrompt.input,
        result: SLP_BROWSER_INVOKE.respondToCredentialSavePrompt.output,
        handler: Effect.fn("handler")(function* (input) {
          const pending = pendingSavePrompts.get(input.promptId);
          pendingSavePrompts.delete(input.promptId);
          if (pending === undefined) return;
          if (input.response === "save") {
            const secret = yield* safeStorage.encryptString(pending.password);
            yield* store.upsertCredential({
              origin: pending.origin,
              username: pending.username,
              secret,
              source: "saved",
            });
          } else if (input.response === "never-for-site") {
            yield* store.addNeverSaveOrigin(pending.origin);
          }
        }),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.getAgentActivity.channel,
        payload: SLP_BROWSER_INVOKE.getAgentActivity.input,
        result: SLP_BROWSER_INVOKE.getAgentActivity.output,
        handler: () => agentHooks.activity(),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.setServerTab.channel,
        payload: SLP_BROWSER_INVOKE.setServerTab.input,
        result: SLP_BROWSER_INVOKE.setServerTab.output,
        handler: (input) => previewManager.setServerTab(input.tabId, input.serverTab),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.lendTab.channel,
        payload: SLP_BROWSER_INVOKE.lendTab.input,
        result: SLP_BROWSER_INVOKE.lendTab.output,
        handler: (input) => agentHooks.lendTab(input),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.returnTab.channel,
        payload: SLP_BROWSER_INVOKE.returnTab.input,
        result: SLP_BROWSER_INVOKE.returnTab.output,
        handler: (input) => agentHooks.returnTab(input.leaseId),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.respondToLendRequest.channel,
        payload: SLP_BROWSER_INVOKE.respondToLendRequest.input,
        result: SLP_BROWSER_INVOKE.respondToLendRequest.output,
        handler: (input) => agentHooks.respondToLendRequest(input),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.takeOver.channel,
        payload: SLP_BROWSER_INVOKE.takeOver.input,
        result: SLP_BROWSER_INVOKE.takeOver.output,
        handler: (input) => agentHooks.takeOver(input.leaseId),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.handBack.channel,
        payload: SLP_BROWSER_INVOKE.handBack.input,
        result: SLP_BROWSER_INVOKE.handBack.output,
        handler: (input) => agentHooks.handBack(input.leaseId),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.stopLease.channel,
        payload: SLP_BROWSER_INVOKE.stopLease.input,
        result: SLP_BROWSER_INVOKE.stopLease.output,
        handler: (input) => agentHooks.stopLease(input.leaseId),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.reloadForAgent.channel,
        payload: SLP_BROWSER_INVOKE.reloadForAgent.input,
        result: SLP_BROWSER_INVOKE.reloadForAgent.output,
        handler: (input) => agentHooks.reloadForAgent(input.leaseId),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.stopAllAgents.channel,
        payload: SLP_BROWSER_INVOKE.stopAllAgents.input,
        result: SLP_BROWSER_INVOKE.stopAllAgents.output,
        handler: () => agentHooks.stopAllAgents(),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.stopAgent.channel,
        payload: SLP_BROWSER_INVOKE.stopAgent.input,
        result: SLP_BROWSER_INVOKE.stopAgent.output,
        handler: (input) => agentHooks.stopAgent(input.threadId),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.listPendingAgentRequests.channel,
        payload: SLP_BROWSER_INVOKE.listPendingAgentRequests.input,
        result: SLP_BROWSER_INVOKE.listPendingAgentRequests.output,
        handler: () => agentHooks.pendingRequests(),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.listAgentGrants.channel,
        payload: SLP_BROWSER_INVOKE.listAgentGrants.input,
        result: SLP_BROWSER_INVOKE.listAgentGrants.output,
        handler: () => agentHooks.listGrants(),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.resumeAgentGrant.channel,
        payload: SLP_BROWSER_INVOKE.resumeAgentGrant.input,
        result: SLP_BROWSER_INVOKE.resumeAgentGrant.output,
        handler: (input) => agentHooks.resumeGrant(input.clientId),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.revokeAgentGrant.channel,
        payload: SLP_BROWSER_INVOKE.revokeAgentGrant.input,
        result: SLP_BROWSER_INVOKE.revokeAgentGrant.output,
        handler: (input) => agentHooks.revokeGrant(input.clientId),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.resolveHandoff.channel,
        payload: SLP_BROWSER_INVOKE.resolveHandoff.input,
        result: SLP_BROWSER_INVOKE.resolveHandoff.output,
        handler: (input) => agentHooks.resolveHandoff(input.handoffId, input.outcome),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.listAudit.channel,
        payload: SLP_BROWSER_INVOKE.listAudit.input,
        result: SLP_BROWSER_INVOKE.listAudit.output,
        handler: (input) => store.listAudit(input),
      }),
      makeIpcMethod({
        channel: SLP_BROWSER_INVOKE.clearAudit.channel,
        payload: SLP_BROWSER_INVOKE.clearAudit.input,
        result: SLP_BROWSER_INVOKE.clearAudit.output,
        handler: () =>
          Effect.andThen(store.clearAudit(), agentHooks.clearAudit().pipe(Effect.ignore)),
      }),
    ];

    for (const method of methods) {
      yield* browserIpc.handle(method);
    }

    /**
     * Pending credential-save prompts: the submitted password never leaves the main process.
     * `respondToCredentialSavePrompt` resolves by `promptId` and drops the entry either way.
     */
    const pendingSavePrompts = new Map<
      string,
      { origin: string; username: string; password: string }
    >();

    const registerGuestChannel = Effect.fn("SlpBrowserBridge.registerGuestChannel")(function* (
      channel: string,
      listener: (senderId: number, senderOrigin: string | null, raw: unknown) => unknown,
    ) {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          ipcMain.removeHandler(channel);
          ipcMain.handle(channel, (event, raw) =>
            listener(event.sender.id, frameOrigin(event.senderFrame), raw),
          );
        }),
        () => Effect.sync(() => ipcMain.removeHandler(channel)),
      );
    });

    yield* registerGuestChannel(SLP_AUTOFILL_GUEST_CHANNELS.query, (senderId, senderOrigin, raw) =>
      runPromise(
        Effect.gen(function* () {
          if (!guestIsBrowser(senderId)) {
            return yield* new DesktopIpcUntrustedSenderError({
              channel: SLP_AUTOFILL_GUEST_CHANNELS.query,
            });
          }
          const query = yield* encodeAutofillQuery(raw);
          if (query.origin !== senderOrigin) {
            return yield* encodeAutofillSuggestions({ suggestions: [] });
          }
          const neverSave = new Set(yield* store.listNeverSaveOrigins());
          if (neverSave.has(query.origin)) {
            return yield* encodeAutofillSuggestions({ suggestions: [] });
          }
          const credentials = yield* store.listCredentials(query.origin);
          return yield* encodeAutofillSuggestions({
            suggestions: credentials.map((credential) => ({
              credentialId: credential.id,
              username: credential.username,
            })),
          });
        }).pipe(Effect.orDie),
      ),
    );

    yield* registerGuestChannel(SLP_AUTOFILL_GUEST_CHANNELS.fill, (senderId, senderOrigin, raw) =>
      runPromise(
        Effect.gen(function* () {
          if (!guestIsBrowser(senderId)) {
            return yield* new DesktopIpcUntrustedSenderError({
              channel: SLP_AUTOFILL_GUEST_CHANNELS.fill,
            });
          }
          const request = yield* encodeAutofillFillRequest(raw);
          if (request.origin !== senderOrigin) {
            return yield* new DesktopIpcUntrustedSenderError({
              channel: SLP_AUTOFILL_GUEST_CHANNELS.fill,
            });
          }
          const credentials = yield* store.listCredentials(request.origin);
          const credential = credentials.find((entry) => entry.id === request.credentialId);
          if (credential === undefined) {
            return yield* new DesktopIpcUntrustedSenderError({
              channel: SLP_AUTOFILL_GUEST_CHANNELS.fill,
            });
          }
          const secret = yield* store.getCredentialSecret(request.credentialId);
          const password = yield* safeStorage.decryptString(secret);
          yield* store.touchCredentialUsed(request.credentialId);
          return yield* encodeAutofillFill({
            username: credential.username,
            password,
          });
        }).pipe(Effect.orDie),
      ),
    );

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        ipcMain.removeAllListeners(SLP_AUTOFILL_GUEST_CHANNELS.submitted);
        ipcMain.on(SLP_AUTOFILL_GUEST_CHANNELS.submitted, (event, raw) => {
          runFork(
            Effect.ignore(
              Effect.gen(function* () {
                if (!guestIsBrowser(event.sender.id)) return;
                const submitted = yield* encodeAutofillSubmitted(raw);
                if (submitted.origin !== frameOrigin(event.senderFrame)) return;
                const settings = yield* store.getSettings();
                if (!settings.offerToSavePasswords) return;
                if (store.credentialExistsFor(submitted.origin, submitted.username)) return;
                const neverSave = yield* store.listNeverSaveOrigins();
                if (neverSave.includes(submitted.origin)) return;
                const guest = webContents.fromId(event.sender.id);
                const hostId = guest?.hostWebContents?.id;
                const windowId =
                  hostId === undefined ? null : windows.windowIdForWebContents(hostId);
                if (windowId === null) return;
                const itemId = tabs.resolveItemForWebContents(event.sender.id) ?? null;
                const promptId =
                  `req_${SecureRandom.uuidV4Unsafe().replaceAll("-", "").slice(0, 20)}` as AgentRequestId;
                pendingSavePrompts.set(promptId, {
                  origin: submitted.origin,
                  username: submitted.username,
                  password: submitted.password,
                });
                yield* broadcast("credentialSavePrompt", {
                  promptId,
                  windowId,
                  itemId: itemId as BrowserItemId | null,
                  origin: submitted.origin,
                  username: submitted.username,
                  updatesExisting: false,
                });
              }),
            ),
          );
        });
      }),
      () => Effect.sync(() => ipcMain.removeAllListeners(SLP_AUTOFILL_GUEST_CHANNELS.submitted)),
    );

    // Push store changes to every window; each renderer reconciles by revision.
    yield* store.subscribeEvents((event) => {
      runFork(
        Effect.ignore(
          encodeBrowserStoreEvent(event).pipe(
            Effect.flatMap((encoded) =>
              electronWindow.sendAll(SLP_BROWSER_EVENTS.storeChanged.channel, encoded),
            ),
          ),
        ),
      );
    });

    yield* tabs.onOpenRequest((request) => {
      runFork(Effect.ignore(broadcast("openRequest", request)));
    });

    return SlpBrowserBridge.of({
      emitShellCommand: Effect.fn("SlpBrowserBridge.emitShellCommand")((windowId, command) =>
        Effect.ignore(
          broadcast("shellCommand", { windowId, command } satisfies BrowserShellCommandEvent),
        ),
      ),
      broadcast,
    });
  }),
);
