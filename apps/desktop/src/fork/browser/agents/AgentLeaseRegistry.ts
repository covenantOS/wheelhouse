import * as Electron from "electron";

import {
  type AgentActivitySnapshot,
  AgentLease,
  BUILT_IN_BROWSER_PROFILES,
  BrowserToolErrorCode,
  ListAgentGrantsResult,
  PendingAgentRequests,
  type BrowserProfile,
  type BrowserWindowId,
  SLP_BROWSER_EVENTS,
  AGENT_ROUTES,
  AgentControlEvent,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as DesktopBackendPool from "../../../backend/DesktopBackendPool.ts";
import * as DesktopLocalEnvironmentAuth from "../../../backend/DesktopLocalEnvironmentAuth.ts";
import { ElectronWindow } from "../../../electron/ElectronWindow.ts";
import * as DesktopBrowserHost from "../../../preview/DesktopBrowserHost.ts";
import { PreviewManager } from "../../../preview/Manager.ts";
import { DesktopClientSettings } from "../../../settings/DesktopClientSettings.ts";
import {
  SlpBrowserAgentHooks,
  SlpBrowserLeaseCheck,
  SlpBrowserUnavailable,
} from "../../bridge/AgentHooks.ts";
import { SlpBrowserWindows } from "../../windows/BrowserWindows.ts";
import { SlpBrowserStore } from "../store/BrowserStore.ts";
import { SlpBrowserTabBackend, SlpBrowserTabs } from "../tabs/TabEngine.ts";
import {
  type AgentPointerClick,
  isHumanKeyPress,
  isHumanMousePress,
  isStopAllChord,
} from "./humanInput.ts";
import { makeBindingLedger } from "./bindings.ts";
import { buildInventory, isAgentActive, isAgentDriving, withLocalDriving } from "./inventory.ts";
import { AgentTray } from "./AgentTray.ts";

export class AgentLinkError extends Schema.TaggedError<AgentLinkError>()("AgentLinkError", {
  route: Schema.String,
  status: Schema.optional(Schema.Number),
  cause: Schema.optional(Schema.Defect()),
}) {}

/** The desktop's authenticated line to its own server's `/api/slp-browser/agents/*` routes. */
export class AgentLink extends Context.Service<
  AgentLink,
  {
    readonly post: (route: string, body: unknown) => Effect.Effect<unknown, AgentLinkError>;
    readonly get: (route: string) => Effect.Effect<unknown, AgentLinkError>;
    readonly events: Stream.Stream<AgentControlEvent, AgentLinkError>;
  }
>()("@t3tools/desktop/fork/browser/agents/AgentLeaseRegistry/AgentLink") {}

const decodeEventLine = Schema.decodeUnknownOption(Schema.fromJsonString(AgentControlEvent));
const decodeLease = Schema.decodeUnknownEffect(AgentLease);

const eventEncoders = Object.fromEntries(
  Object.entries(SLP_BROWSER_EVENTS).map(([name, spec]) => [
    name,
    Schema.encodeUnknownEffect(spec.payload as Schema.Top),
  ]),
) as Record<
  keyof typeof SLP_BROWSER_EVENTS,
  (payload: unknown) => Effect.Effect<unknown, Schema.SchemaError>
>;

export const layerAgentLink = Layer.effect(
  AgentLink,
  Effect.gen(function* () {
    const pool = yield* DesktopBackendPool.DesktopBackendPool;
    const auth = yield* DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth;
    const client = yield* HttpClient.HttpClient;

    const target = Effect.fn("AgentLink.target")(function* (route: string) {
      const primary = yield* pool.primary;
      yield* primary.waitForReady(Duration.seconds(30));
      const config = yield* primary.currentConfig;
      if (Option.isNone(config)) return yield* new AgentLinkError({ route });
      const token = yield* auth.getBearerToken.pipe(
        Effect.mapError((cause) => new AgentLinkError({ route, cause })),
      );
      return { url: new URL(route, config.value.httpBaseUrl), token };
    });

    const send = Effect.fn("AgentLink.send")(function* (route: string, body: unknown) {
      const { url, token } = yield* target(route);
      const request =
        body === undefined
          ? HttpClientRequest.get(url).pipe(HttpClientRequest.bearerToken(token))
          : HttpClientRequest.post(url).pipe(
              HttpClientRequest.bearerToken(token),
              HttpClientRequest.bodyJsonUnsafe(body),
            );
      const response = yield* client
        .execute(request)
        .pipe(Effect.mapError((cause) => new AgentLinkError({ route, cause })));
      const json = yield* response.json.pipe(
        Effect.mapError((cause) => new AgentLinkError({ route, status: response.status, cause })),
      );
      if (response.status >= 400)
        return yield* new AgentLinkError({ route, status: response.status, cause: json });
      return json;
    });

    const events = Stream.unwrap(
      Effect.gen(function* () {
        const { url, token } = yield* target(AGENT_ROUTES.events);
        return HttpClientResponse.stream(
          client
            .execute(HttpClientRequest.get(url).pipe(HttpClientRequest.bearerToken(token)))
            .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk)),
        ).pipe(
          Stream.mapError((cause) => new AgentLinkError({ route: AGENT_ROUTES.events, cause })),
        );
      }),
    ).pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.map((line) => decodeEventLine(line)),
      Stream.filter(Option.isSome),
      Stream.map((event) => event.value),
    );

    return AgentLink.of({
      post: Effect.fn("AgentLink.post")((route: string, body: unknown) => send(route, body)),
      get: Effect.fn("AgentLink.get")((route: string) => send(route, undefined)),
      events,
    });
  }),
);

const isAgentLinkError = Schema.is(AgentLinkError);
const ServerFailure = Schema.Struct({ error: BrowserToolErrorCode, message: Schema.String });
const decodeServerFailure = Schema.decodeUnknownOption(ServerFailure);
const decodePending = Schema.decodeUnknownEffect(PendingAgentRequests);
const decodeGrants = Schema.decodeUnknownEffect(ListAgentGrantsResult);

const unavailable = (feature: string) => (cause: unknown) => {
  const server = isAgentLinkError(cause) ? decodeServerFailure(cause.cause) : Option.none();
  return Effect.logWarning("Wheelhouse agent call failed", { feature, cause }).pipe(
    Effect.andThen(
      Effect.fail(
        Option.isSome(server)
          ? new SlpBrowserUnavailable({
              feature,
              errorCode: server.value.error,
              detail: server.value.message,
            })
          : new SlpBrowserUnavailable({ feature }),
      ),
    ),
  );
};

const INVENTORY_DEBOUNCE = Duration.millis(250);
const DRIVING_TICK = Duration.seconds(1);
const RECONNECT = Schedule.spaced(Duration.seconds(2));

const nowMs = () => performance.timeOrigin + performance.now();

const sameDriving = (left: AgentActivitySnapshot, right: AgentActivitySnapshot) =>
  left.leases.length === right.leases.length &&
  left.backgroundTabs.length === right.backgroundTabs.length &&
  left.leases.every((lease, index) => lease.driving === right.leases[index]?.driving) &&
  left.backgroundTabs.every((tab, index) => tab.driving === right.backgroundTabs[index]?.driving);

/**
 * Joins the server's leases with what this machine sees: agent input per guest (the ring),
 * a person's input on a lent tab (takeover), binds, the tray dot and the Stop-all chord.
 */
const make = Effect.gen(function* () {
  const link = yield* AgentLink;
  const store = yield* SlpBrowserStore;
  const tabs = yield* SlpBrowserTabs;
  const tabBackend = yield* SlpBrowserTabBackend;
  const windows = yield* SlpBrowserWindows;
  const previewManager = yield* PreviewManager;
  const electronWindow = yield* ElectronWindow;
  const clientSettings = yield* DesktopClientSettings;
  const browserHost = yield* Effect.serviceOption(DesktopBrowserHost.DesktopBrowserHost);
  const tray = yield* AgentTray;
  const leaseCheck = yield* SlpBrowserLeaseCheck;
  const scope = yield* Effect.scope;
  const platform = yield* HostProcess.Platform;

  let serverActivity: AgentActivitySnapshot = { leases: [], backgroundTabs: [] };
  let merged: AgentActivitySnapshot = serverActivity;
  let revision = 0;
  let inventoryPending = false;
  const guests = new Map<string, number>();
  const agentInputAt = new Map<string, number>();
  const agentClicks = new Map<string, AgentPointerClick[]>();
  const watched = new Map<string, () => void>();
  const bindings = makeBindingLedger();
  const reported = new Set<string>();

  const context = yield* Effect.context<never>();
  const runInScope = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.runForkWith(context)(Effect.ignore(effect).pipe(Effect.forkIn(scope)));

  const broadcast = (event: keyof typeof SLP_BROWSER_EVENTS, payload: unknown) =>
    eventEncoders[event](payload).pipe(
      Effect.flatMap((encoded) =>
        electronWindow.sendAll(SLP_BROWSER_EVENTS[event].channel, encoded),
      ),
      Effect.ignore,
    );

  const inputAt = (tabId: string) => agentInputAt.get(tabId) ?? null;

  const profiles = Effect.map(clientSettings.get, (maybe) => {
    const custom = Option.isSome(maybe) ? (maybe.value.browserProfiles ?? []) : [];
    const seen = new Set(BUILT_IN_BROWSER_PROFILES.map((profile) => profile.id));
    const all: BrowserProfile[] = [...BUILT_IN_BROWSER_PROFILES];
    for (const profile of custom) {
      if (seen.has(profile.id)) continue;
      seen.add(profile.id);
      all.push(profile);
    }
    return all;
  });

  const focusedWindowId = (ids: ReadonlyArray<BrowserWindowId>) =>
    ids.find((id) => windows.electronWindowFor(id)?.isFocused() === true) ?? null;

  const pushInventory = Effect.gen(function* () {
    const snapshot = yield* store.snapshot();
    revision = Math.max(revision + 1, Math.floor(nowMs()));
    const inventory = buildInventory({
      revision,
      snapshot,
      profiles: yield* profiles,
      settings: yield* store.getSettings(),
      focusedWindowId: focusedWindowId(snapshot.windows.map((window) => window.id)),
      agentInputAt: inputAt,
    });
    yield* link.post(AGENT_ROUTES.inventory, inventory);
  });

  const scheduleInventory = () => {
    if (inventoryPending) return;
    inventoryPending = true;
    runInScope(
      Effect.sleep(INVENTORY_DEBOUNCE).pipe(
        Effect.andThen(
          Effect.sync(() => {
            inventoryPending = false;
          }),
        ),
        Effect.andThen(pushInventory),
      ),
    );
  };

  const guestFor = (tabId: string) => {
    const id = guests.get(tabId);
    const guest = id === undefined ? undefined : Electron.webContents.fromId(id);
    return guest === undefined || guest.isDestroyed() ? undefined : guest;
  };

  const reportHuman = (tabId: string) => {
    if (reported.has(tabId)) return;
    reported.add(tabId);
    runInScope(link.post(AGENT_ROUTES.humanInput, { tabId }));
  };

  const watchGuest = (tabId: string) => {
    const guest = guestFor(tabId);
    if (guest === undefined) return undefined;
    const onMouse = (_event: Electron.Event, mouse: Electron.MouseInputEvent) => {
      if (isHumanMousePress(mouse, agentClicks.get(tabId) ?? [], nowMs())) reportHuman(tabId);
    };
    const onKey = (_event: Electron.Event, input: Electron.Input) => {
      const driving = Option.isSome(browserHost) && browserHost.value.agentLedPage(guest);
      if (isHumanKeyPress(input, driving)) reportHuman(tabId);
    };
    guest.on("before-mouse-event", onMouse);
    guest.on("before-input-event", onKey);
    return () => {
      if (guest.isDestroyed()) return;
      guest.off("before-mouse-event", onMouse);
      guest.off("before-input-event", onKey);
    };
  };

  const syncWatchers = () => {
    const wanted = new Set(
      merged.leases
        .filter((lease) => lease.mode === "act" && lease.state === "active")
        .map((lease) => lease.tabId),
    );
    for (const lease of merged.leases) if (lease.state === "active") reported.delete(lease.tabId);
    for (const [tabId, dispose] of watched) {
      if (wanted.has(tabId)) continue;
      dispose();
      watched.delete(tabId);
    }
    for (const tabId of wanted) {
      if (watched.has(tabId)) continue;
      const dispose = watchGuest(tabId);
      if (dispose !== undefined) watched.set(tabId, dispose);
    }
  };

  const publish = Effect.gen(function* () {
    merged = withLocalDriving(serverActivity, inputAt, nowMs());
    syncWatchers();
    tray.show({
      active: isAgentActive(merged),
      driving: isAgentDriving(merged),
      count: merged.leases.length + merged.backgroundTabs.length,
    });
    yield* broadcast("agentActivityChanged", merged);
  });

  const bind = Effect.fn("AgentLeaseRegistry.bind")(function* (
    command: Extract<AgentControlEvent, { _tag: "Bind" }>["bind"],
  ) {
    if (!bindings.shouldApply(command)) return;
    const applied = yield* previewManager.setServerTab(command.tabId, command.serverTab).pipe(
      Effect.as(true),
      Effect.catch((cause) =>
        Effect.logWarning("Wheelhouse could not bind a lent tab", { cause }).pipe(Effect.as(false)),
      ),
    );
    bindings.record(command, applied);
    if (command.serverTab !== null)
      yield* link.post(AGENT_ROUTES.bindResult, { bindId: command.bindId, ok: applied });
  });

  const handleEvent = Effect.fn("AgentLeaseRegistry.handleEvent")(
    function* (event: AgentControlEvent) {
      switch (event._tag) {
        case "Activity":
          serverActivity = event.activity;
          return yield* publish;
        case "Bind":
          return yield* bind(event.bind);
        case "Wake":
          return yield* tabs.wakeItem(event.itemId).pipe(Effect.ignore);
        case "Audit":
          return yield* store.appendAudit(event.entry).pipe(Effect.ignore);
        case "LendRequest":
          return yield* broadcast("lendRequest", event.request);
        case "LendRequestSettled":
          return yield* broadcast("lendRequestSettled", { requestId: event.requestId });
        case "Handoff":
          return yield* broadcast("handoff", event.handoff);
        case "HandoffSettled":
          return yield* broadcast("handoffSettled", {
            handoffId: event.handoffId,
            outcome: event.outcome,
          });
        case "KeystoneKillSwitch":
          return Effect.void;
      }
    },
    (effect) => Effect.ignore(effect),
  );

  const connectOnce = link.events.pipe(
    Stream.tap((event) =>
      event._tag === "Activity" ? Effect.sync(scheduleInventory) : Effect.void,
    ),
    Stream.runForEach(handleEvent),
  );

  yield* connectOnce.pipe(
    Effect.andThen(Effect.fail(new AgentLinkError({ route: AGENT_ROUTES.events }))),
    Effect.retry(RECONNECT),
    Effect.ignore,
    Effect.forkScoped,
  );

  yield* store.subscribeEvents(() => scheduleInventory());
  yield* tabBackend.subscribeTabState((tabId, state) => {
    if (state.webContentsId === null) guests.delete(tabId);
    else guests.set(tabId, state.webContentsId);
  });

  if (Option.isSome(browserHost)) {
    yield* browserHost.value.pointers.pipe(
      Stream.runForEach((pointer) =>
        Effect.sync(() => {
          const now = nowMs();
          agentInputAt.set(pointer.key.tabId, now);
          if (pointer.phase !== "click") return;
          const recent = (agentClicks.get(pointer.key.tabId) ?? []).filter(
            (click) => now - click.at <= 1_000,
          );
          recent.push({ x: pointer.x, y: pointer.y, at: now });
          agentClicks.set(pointer.key.tabId, recent);
        }),
      ),
      Effect.forkScoped,
    );
  }

  const drivingTick = Effect.gen(function* () {
    if (!isAgentActive(serverActivity)) return;
    if (Option.isSome(browserHost)) {
      const tabIds = [
        ...serverActivity.leases.map((lease) => lease.tabId),
        ...serverActivity.backgroundTabs.map((tab) => tab.tabId),
      ];
      for (const tabId of tabIds) {
        const guest = guestFor(tabId);
        if (guest !== undefined && browserHost.value.agentLedPage(guest))
          agentInputAt.set(tabId, nowMs());
      }
    }
    const next = withLocalDriving(serverActivity, inputAt, nowMs());
    if (!sameDriving(next, merged)) {
      yield* publish;
      scheduleInventory();
    }
  });
  yield* drivingTick.pipe(Effect.repeat(Schedule.spaced(DRIVING_TICK)), Effect.forkScoped);

  const stopAllNow = Effect.gen(function* () {
    const leased = merged.leases.map((lease) => lease.tabId);
    yield* Effect.forEach(
      leased,
      (tabId) =>
        previewManager
          .setServerTab(tabId, null)
          .pipe(Effect.ignore, Effect.andThen(Effect.sync(() => bindings.clear(tabId)))),
      {
        discard: true,
      },
    );
    yield* link.post(AGENT_ROUTES.stopAll, {});
  });

  const onBeforeInput = (event: Electron.Event, input: Electron.Input) => {
    if (!isStopAllChord(input, platform)) return;
    event.preventDefault();
    runInScope(stopAllNow);
  };
  const listenForChord = (contents: Electron.WebContents) =>
    contents.on("before-input-event", onBeforeInput);
  const onCreated = (_event: Electron.Event, contents: Electron.WebContents) =>
    listenForChord(contents);
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      for (const contents of Electron.webContents.getAllWebContents()) listenForChord(contents);
      Electron.app.on("web-contents-created", onCreated);
    }),
    () =>
      Effect.sync(() => {
        Electron.app.off("web-contents-created", onCreated);
        for (const contents of Electron.webContents.getAllWebContents())
          if (!contents.isDestroyed()) contents.off("before-input-event", onBeforeInput);
        for (const dispose of watched.values()) dispose();
        watched.clear();
      }),
  );
  tray.onStopAll(() => runInScope(stopAllNow));

  const leaseRoute = (feature: string, route: string) =>
    Effect.fn(`AgentLeaseRegistry.${feature}`)(function* (leaseId: string) {
      yield* link.post(route, { leaseId }).pipe(Effect.catch(unavailable(feature)));
    });

  leaseCheck.install((itemId) => merged.leases.some((lease) => lease.itemId === itemId));

  return SlpBrowserAgentHooks.of({
    activity: Effect.fn("AgentLeaseRegistry.activity")(() => Effect.sync(() => merged)),
    isItemLeased: (itemId) => merged.leases.some((lease) => lease.itemId === itemId),
    lendTab: Effect.fn("AgentLeaseRegistry.lendTab")(function* (input) {
      const body = yield* link
        .post(AGENT_ROUTES.lend, input)
        .pipe(Effect.catch(unavailable("lendTab")));
      return yield* decodeLease(body).pipe(Effect.catch(unavailable("lendTab")));
    }),
    returnTab: leaseRoute("returnTab", AGENT_ROUTES.returnTab),
    respondToLendRequest: Effect.fn("AgentLeaseRegistry.respondToLendRequest")(function* (input) {
      yield* link
        .post(AGENT_ROUTES.respondToLendRequest, input)
        .pipe(Effect.catch(unavailable("respondToLendRequest")));
    }),
    takeOver: leaseRoute("takeOver", AGENT_ROUTES.takeOver),
    handBack: leaseRoute("handBack", AGENT_ROUTES.handBack),
    stopLease: Effect.fn("AgentLeaseRegistry.stopLease")(function* (leaseId) {
      const lease = merged.leases.find((candidate) => candidate.leaseId === leaseId);
      const posted = yield* link.post(AGENT_ROUTES.stop, { leaseId }).pipe(Effect.result);
      if (lease !== undefined) {
        yield* previewManager.setServerTab(lease.tabId, null).pipe(Effect.ignore);
        bindings.clear(lease.tabId);
      }
      if (posted._tag === "Failure") return yield* unavailable("stopLease")(posted.failure);
    }),
    reloadForAgent: Effect.fn("AgentLeaseRegistry.reloadForAgent")(function* (leaseId) {
      const lease = merged.leases.find((candidate) => candidate.leaseId === leaseId);
      if (lease === undefined) return;
      yield* previewManager.refresh(lease.tabId).pipe(Effect.catch(unavailable("reloadForAgent")));
    }),
    stopAllAgents: Effect.fn("AgentLeaseRegistry.stopAllAgents")(function* () {
      yield* stopAllNow.pipe(Effect.catch(unavailable("stopAllAgents")));
    }),
    stopAgent: Effect.fn("AgentLeaseRegistry.stopAgent")(function* (threadId) {
      yield* link
        .post(AGENT_ROUTES.stopAgent, { threadId })
        .pipe(Effect.catch(unavailable("stopAgent")));
    }),
    pendingRequests: Effect.fn("AgentLeaseRegistry.pendingRequests")(function* () {
      const body = yield* link
        .get(AGENT_ROUTES.pending)
        .pipe(Effect.catch(unavailable("listPendingAgentRequests")));
      return yield* decodePending(body).pipe(Effect.catch(unavailable("listPendingAgentRequests")));
    }),
    listGrants: Effect.fn("AgentLeaseRegistry.listGrants")(function* () {
      const body = yield* link
        .get(AGENT_ROUTES.grants)
        .pipe(Effect.catch(unavailable("listAgentGrants")));
      return yield* decodeGrants(body).pipe(Effect.catch(unavailable("listAgentGrants")));
    }),
    resumeGrant: Effect.fn("AgentLeaseRegistry.resumeGrant")(function* (clientId) {
      yield* link
        .post(AGENT_ROUTES.resumeGrant, { clientId })
        .pipe(Effect.catch(unavailable("resumeAgentGrant")));
    }),
    revokeGrant: Effect.fn("AgentLeaseRegistry.revokeGrant")(function* (clientId) {
      yield* link
        .post(AGENT_ROUTES.revokeGrant, { clientId })
        .pipe(Effect.catch(unavailable("revokeAgentGrant")));
    }),
    clearAudit: Effect.fn("AgentLeaseRegistry.clearAudit")(function* () {
      yield* link.post(AGENT_ROUTES.clearAudit, {}).pipe(Effect.catch(unavailable("clearAudit")));
    }),
    resolveHandoff: Effect.fn("AgentLeaseRegistry.resolveHandoff")(function* (handoffId, outcome) {
      yield* link
        .post(AGENT_ROUTES.resolveHandoff, { handoffId, outcome })
        .pipe(Effect.catch(unavailable("resolveHandoff")));
    }),
  });
});

export const layerHooks = Layer.effect(SlpBrowserAgentHooks, make);
