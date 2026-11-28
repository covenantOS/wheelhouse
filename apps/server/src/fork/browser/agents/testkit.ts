import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  type BrowserItemId,
  EnvironmentId,
  PREVIEW_AUTOMATION_SERVER_OPERATIONS,
  type PreviewAutomationRequest,
  type PreviewEvent,
  PreviewTabId,
  ProviderInstanceId,
  ThreadId,
  type AgentBindCommand,
  type AgentControlEvent,
  type AgentInventory,
  type OutsideClientId,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import type * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import type * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../../mcp/McpToolAccess.ts";
import * as PreviewAutomationBroker from "../../../mcp/PreviewAutomationBroker.ts";
import { SessionControl } from "../../../preview/SessionControl.ts";
import * as ActionPipeline from "../../actions/ActionPipeline.ts";
import * as ApprovalLedger from "../../actions/ApprovalLedger.ts";
import type { ActivateInput } from "../toolkit/activation.ts";
import * as Handlers from "../toolkit/handlers.ts";
import { classifyPageAction, decodeProbe } from "../toolkit/pageCommit.ts";
import * as PageActions from "../toolkit/pageActions.ts";
import type { SiteTools } from "../../siteTools/SiteTools.ts";
import { BrowserSnapshotToolkit, BrowserToolkitTools } from "../toolkit/tools.ts";
import * as AgentControl from "./AgentControl.ts";
import * as AgentStore from "./AgentStore.ts";
import * as AuditFallback from "./AuditFallback.ts";
import * as AgentIdentities from "./identities.ts";

export const ENVIRONMENT_ID = EnvironmentId.make("browser-environment");
export const MIRROR_THREAD_ID = ThreadId.make("mirror-thread-1");
export const LOCAL_THREAD_ID = ThreadId.make("local-thread-1");
export const WILL_TAB = PreviewTabId.make("will-tab-1");
export const OTHER_TAB = PreviewTabId.make("will-tab-2");
export const WILL_ITEM = "item-mail" as BrowserItemId;
export const OTHER_ITEM = "item-docs" as BrowserItemId;

export const outsideScope = (
  sessionId = "oauth-session-1",
  access: "full-access" | "read-only" = "full-access",
  label = "Claude Code",
): McpInvocationContext.McpInvocationScope => ({
  environmentId: ENVIRONMENT_ID,
  requestNamespace: `client:${sessionId}`,
  thread: undefined,
  client: { sessionId, label, access },
  capabilities: new Set(["orchestration", "worktree", "pull-requests"] as const),
  issuedAt: 1,
});

export const threadScope = (
  threadId = LOCAL_THREAD_ID,
): McpInvocationContext.McpInvocationScope => ({
  environmentId: ENVIRONMENT_ID,
  requestNamespace: "provider-session-1",
  thread: {
    threadId,
    providerSessionId: "provider-session-1",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["orchestration", "preview"] as const),
  issuedAt: 1,
});

export const inventory = (
  overrides: Partial<AgentInventory> = {},
  revision = 1,
): AgentInventory => ({
  revision,
  spaces: [{ id: "space-work" as never, name: "Work", profileId: "default", shownInWindow: true }],
  profiles: [{ id: "default", name: "Default", kind: "persistent" }],
  items: [
    {
      itemId: WILL_ITEM,
      spaceId: "space-work" as never,
      kind: "pinned",
      title: "Inbox",
      url: "https://mail.example.com/inbox?id=secret",
      profileId: "default",
      tabId: WILL_TAB,
      shown: true,
      archived: false,
      lastAgentInputAt: null,
    },
    {
      itemId: OTHER_ITEM,
      spaceId: "space-work" as never,
      kind: "today",
      title: "Docs",
      url: "https://docs.example.com/page",
      profileId: "default",
      tabId: OTHER_TAB,
      shown: false,
      archived: false,
      lastAgentInputAt: null,
    },
  ],
  current: { windowId: "window-1" as never, itemId: WILL_ITEM },
  localLendApproval: "auto",
  outsideLendApproval: "prompt-once-per-client",
  ...overrides,
});

export interface HostTab {
  readonly control: SessionControl;
  readonly dropped: Deferred.Deferred<void>;
}

export interface DesktopBinding {
  readonly threadId: string;
  readonly bindId: string;
}

export interface Recorder {
  readonly adopted: Array<{ threadId: string; tabId: string; mode: string }>;
  readonly released: Array<{ threadId: string; tabId: string }>;
  readonly interrupted: Array<string>;
  readonly binds: Array<AgentBindCommand>;
  readonly desktopEvents: Array<AgentControlEvent>;
  readonly requests: Array<PreviewAutomationRequest>;
  readonly performed: Array<{ readonly operation: string; readonly tabId: string | undefined }>;
  readonly gates: Map<string, Deferred.Deferred<void>>;
  readonly started: Map<string, Deferred.Deferred<void>>;
  readonly runningGates: Map<string, Deferred.Deferred<void>>;
  readonly running: Map<string, Deferred.Deferred<void>>;
  readonly answered: Map<string, Deferred.Deferred<void>>;
  readonly steps: Map<"bind" | "adopt" | "wake", Deferred.Deferred<void>>;
  readonly reached: Map<"bind" | "adopt" | "wake", Deferred.Deferred<void>>;
  readonly hostTabs: Map<string, HostTab>;
  readonly pendingDrops: Set<string>;
  readonly droppedTabs: Set<string>;
  readonly binding: Map<string, DesktopBinding>;
  readonly sessions: Set<string>;
  readonly waiters: Array<{
    readonly tag: string;
    readonly found: Deferred.Deferred<AgentControlEvent>;
  }>;
  readonly interruptedSignal: Deferred.Deferred<void>;
  readonly previewListeners: Set<(event: PreviewEvent) => void>;
  /** Operations whose running work ignores the host's cancel, like a script awaiting a promise. */
  readonly ignoresCancel: Set<string>;
  readonly runningWork: Map<string, Set<Deferred.Deferred<void>>>;
  readonly cancelled: Array<string>;
  readonly fence: { global: number; readonly threads: Map<string, number> };
  readonly inFlightThreads: Map<string, number>;
  /** Host tabs whose hold fails, as when the host cannot attach a viewer to them. */
  readonly failingHolds: Set<string>;
  readonly holdAttempts: Array<string>;
  /** What the page gate's probe script reads on the page; unset, a script returns 42. */
  readonly page: { current: unknown };
  /** What any other script returns. */
  readonly script: { current: unknown };
  /** What a page action other than a script or a read returns; unset, an empty result. */
  readonly act: { current: unknown };
  /** Fields a status or open answer carries on top of the defaults. */
  readonly status: { current: Record<string, unknown> };
}

export const makeRecorder = (): Recorder => ({
  adopted: [],
  released: [],
  interrupted: [],
  binds: [],
  desktopEvents: [],
  requests: [],
  performed: [],
  gates: new Map(),
  started: new Map(),
  runningGates: new Map(),
  running: new Map(),
  answered: new Map(),
  steps: new Map(),
  reached: new Map(),
  hostTabs: new Map(),
  pendingDrops: new Set(),
  droppedTabs: new Set(),
  binding: new Map(),
  sessions: new Set(),
  waiters: [],
  interruptedSignal: Deferred.makeUnsafe<void>(),
  previewListeners: new Set(),
  ignoresCancel: new Set(),
  runningWork: new Map(),
  cancelled: [],
  fence: { global: 0, threads: new Map() },
  inFlightThreads: new Map(),
  failingHolds: new Set(),
  holdAttempts: [],
  page: { current: undefined },
  script: { current: 42 },
  act: { current: {} },
  status: { current: {} },
});

/** Publishes a server preview event, as PreviewManager does when a session opens or closes. */
export const emitPreviewEvent = (recorder: Recorder, event: PreviewEvent) =>
  Effect.sync(() => {
    for (const listener of recorder.previewListeners) listener(event);
  });

const previewEventsOf = (recorder: Recorder): Stream.Stream<PreviewEvent> =>
  Stream.callback<PreviewEvent>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const listener = (event: PreviewEvent) => {
          Queue.offerUnsafe(queue, event);
        };
        recorder.previewListeners.add(listener);
        return listener;
      }),
      (listener) => Effect.sync(() => recorder.previewListeners.delete(listener)),
    ),
  );

export const hostKey = (threadId: string, tabId: string) => `${threadId}\u0000${tabId}`;

/** Holds the next `step` until the test opens it, and reports when a caller reaches it. */
export const holdStep = (recorder: Recorder, step: "bind" | "adopt" | "wake") => {
  const gate = Deferred.makeUnsafe<void>();
  const reached = Deferred.makeUnsafe<void>();
  recorder.steps.set(step, gate);
  recorder.reached.set(step, reached);
  return { open: Deferred.succeed(gate, undefined), reached: Deferred.await(reached) };
};

const passStep = (recorder: Recorder, step: "bind" | "adopt" | "wake") =>
  Effect.suspend(() => {
    const gate = recorder.steps.get(step);
    if (gate === undefined) return Effect.void;
    const reached = recorder.reached.get(step);
    if (reached !== undefined) Deferred.doneUnsafe(reached, Effect.void);
    return Deferred.await(gate);
  });

/** Lets other fibers run until they block, so interleavings settle before the next step. */
export const letOthersRun = Effect.forEach(Array.from({ length: 50 }), () => Effect.yieldNow, {
  discard: true,
});

/** The first desktop event with this tag, waiting for it if it has not arrived. */
export const nextDesktopEvent = <Tag extends AgentControlEvent["_tag"]>(
  recorder: Recorder,
  tag: Tag,
) =>
  Effect.suspend(() => {
    const seen = recorder.desktopEvents.find((event) => event._tag === tag);
    if (seen !== undefined)
      return Effect.succeed(seen as Extract<AgentControlEvent, { _tag: Tag }>);
    const found = Deferred.makeUnsafe<AgentControlEvent>();
    recorder.waiters.push({ tag, found });
    return Deferred.await(found) as Effect.Effect<Extract<AgentControlEvent, { _tag: Tag }>>;
  });

const layerFakePorts = (
  recorder: Recorder,
  previewEvents: Stream.Stream<PreviewEvent> = previewEventsOf(recorder),
) =>
  Layer.succeed(AgentControl.AgentControlPorts, {
    previews: {
      adopt: (input) =>
        passStep(recorder, "adopt").pipe(
          Effect.andThen(
            Effect.sync(() => {
              recorder.adopted.push({
                threadId: input.threadId,
                tabId: input.tabId,
                mode: input.mode,
              });
              const key = hostKey(input.threadId, input.tabId);
              recorder.sessions.add(key);
              recorder.pendingDrops.delete(key);
              recorder.droppedTabs.delete(key);
              if (!recorder.hostTabs.has(key))
                recorder.hostTabs.set(key, {
                  control: new SessionControl(null),
                  dropped: Deferred.makeUnsafe<void>(),
                });
              return true;
            }),
          ),
        ),
      release: (input) =>
        Effect.sync(() => {
          recorder.released.push({ threadId: input.threadId, tabId: input.tabId });
          const key = hostKey(input.threadId, input.tabId);
          recorder.sessions.delete(key);
          recorder.pendingDrops.add(key);
        }),
      events: previewEvents,
    },
    threads: {
      interrupt: (threadId) =>
        Effect.sync(() => {
          recorder.interrupted.push(threadId);
          Deferred.doneUnsafe(recorder.interruptedSignal, Effect.void);
        }),
      createMirror: () => Effect.succeed(MIRROR_THREAD_ID),
      describe: () => Effect.succeed({ title: "Fix the inbox", providerInstanceId: null }),
    },
  });

type StoreLayer = Layer.Layer<AgentStore.AgentStore, AgentStore.AgentStoreError>;
type FallbackLayer = Layer.Layer<
  AuditFallback.AuditFallback,
  AuditFallback.AuditFallbackError,
  FileSystem.FileSystem | Path.Path
>;

const layerControl = (
  recorder: Recorder,
  store: StoreLayer = AgentStore.layerMemory,
  fallback: FallbackLayer = AuditFallback.layerMemory,
) =>
  AgentIdentities.layer.pipe(
    Layer.provideMerge(AgentControl.layer.pipe(Layer.provide(layerFakePorts(recorder)))),
    Layer.provide(Layer.mergeAll(store, fallback)),
  );

export const layerHarness = (
  recorder: Recorder,
  store: StoreLayer = AgentStore.layerMemory,
  fallback: FallbackLayer = AuditFallback.layerMemory,
  siteTools: Layer.Layer<SiteTools> | null = null,
) =>
  (siteTools === null ? PageActions.layer : PageActions.layer.pipe(Layer.provide(siteTools))).pipe(
    Layer.provideMerge(ActionPipeline.layer.pipe(Layer.provideMerge(ApprovalLedger.layerMemory))),
    Layer.provideMerge(
      Layer.mergeAll(PreviewAutomationBroker.layer, layerControl(recorder, store, fallback)),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const snapshotResult = {
  url: "https://mail.example.com/inbox?id=secret",
  title: "Inbox",
  loading: false,
  visibleText: "Inbox (3)",
  interactiveElements: [],
  accessibilityTree: {
    role: "WebArea",
    children: [{ role: "button", name: "Archive", ref: "e5" }],
  },
  consoleEntries: [],
  networkEntries: [],
  actionTimeline: [],
  screenshot: { width: 1280, height: 800 },
};

const HOST_READ_OPERATIONS = new Set(["status", "snapshot", "waitFor"]);

/** What the host performs: an activation is the click or key press it commits; a read is a script. */
const hostOperation = (request: PreviewAutomationRequest): string =>
  request.operation === "activate"
    ? (request.input as ActivateInput).action
    : request.operation === "evaluateReadOnly"
      ? "evaluate"
      : request.operation;

const isPageProbe = (request: PreviewAutomationRequest) =>
  typeof (request.input as { readonly expression?: unknown } | null)?.expression === "string" &&
  (request.input as { readonly expression: string }).expression.includes("const squash = ");

/**
 * The executor's `activate` against the page `recorder.page.current` describes: classify, ask when
 * it pays or sends, and commit only when an approved page still matches.
 */
const fakeActivation = (recorder: Recorder, input: ActivateInput) => {
  const probe = decodeProbe(recorder.page.current);
  const identity = JSON.stringify(recorder.page.current ?? null);
  const classification = classifyPageAction({
    operation: input.action as "click" | "press",
    input: input.input,
    url: probe?.url ?? null,
    probe,
    site: input.site,
  });
  const bound = classification.risk === "money" || classification.risk === "people";
  const lateGuard = (recorder.page.current as { readonly lateGuard?: unknown } | undefined)
    ?.lateGuard;
  if (input.expect.kind === "ordinary" && !bound && lateGuard === true)
    return {
      status: "changed",
      action: input.action,
      result: {
        status: "changed",
        code: "late-guard",
        reason: "this page was open before Wheelhouse could guard it; nothing was sent.",
      },
    } as const;
  if (input.expect.kind === "ordinary" && bound)
    return {
      status: "approval",
      action: input.action,
      result: { status: "approval", classification, identity },
    } as const;
  if (
    input.expect.kind === "approved" &&
    (input.expect.identity !== identity || input.expect.risk !== classification.risk)
  )
    return {
      status: "changed",
      action: input.action,
      result: { status: "changed", reason: "the page changed" },
    } as const;
  return {
    status: "done",
    action: input.action,
    result: { status: "done", risk: classification.risk },
  } as const;
};

const resultFor = (recorder: Recorder, request: PreviewAutomationRequest) =>
  (request.operation === "evaluate" || request.operation === "evaluateReadOnly") &&
  recorder.page.current !== undefined &&
  isPageProbe(request)
    ? recorder.page.current
    : request.operation === "snapshot"
      ? snapshotResult
      : request.operation === "status" || request.operation === "open"
        ? {
            available: true,
            visible: true,
            tabId: request.tabId ?? null,
            url: snapshotResult.url,
            title: "Inbox",
            loading: false,
            ...recorder.status.current,
          }
        : request.operation === "evaluate" || request.operation === "evaluateReadOnly"
          ? recorder.script.current
          : recorder.act.current;

/** The user's hold on a host tab, the way ServerBrowser's operating viewer takes control. */
const fakeHumanControl = (recorder: Recorder): AgentControl.HumanControl => ({
  fence: (threadId) =>
    Effect.sync(() => {
      if (threadId === null) recorder.fence.global += 1;
      else recorder.fence.threads.set(threadId, (recorder.fence.threads.get(threadId) ?? 0) + 1);
      return [...recorder.inFlightThreads.keys()]
        .filter((candidate) => threadId === null || candidate === threadId)
        .map((threadId) => ThreadId.make(threadId));
    }),
  hold: (input) =>
    Effect.sync(() => {
      const key = hostKey(input.threadId, input.tabId);
      recorder.holdAttempts.push(key);
      if (recorder.failingHolds.has(key)) return null;
      const tab = recorder.hostTabs.get(key);
      if (tab === undefined) return null;
      const taking = tab.control.take("user").then(
        () => true,
        () => false,
      );
      const cancel = Effect.sync(() => {
        recorder.cancelled.push(key);
        for (const abort of recorder.runningWork.get(key) ?? [])
          Deferred.doneUnsafe(abort, Effect.void);
      });
      return {
        settle: cancel.pipe(Effect.andThen(Effect.promise(() => taking)), Effect.asVoid),
        dropped: Deferred.await(tab.dropped),
        release: Effect.promise(() => taking).pipe(
          Effect.flatMap((took) =>
            took
              ? Effect.promise(() => tab.control.release("user").catch(() => undefined))
              : Effect.void,
          ),
        ),
      } satisfies AgentControl.HeldTab;
    }),
});

/**
 * A browser host on the real broker. Tabs a lend adopted run every action through upstream's
 * SessionControl, as ServerBrowser does: `gates` hold a request before the host admits it,
 * `runningGates` hold it while the host is performing it, and `performed` lists what ran.
 */
export const connectFakeHost = Effect.fn("BrowserAgentsTest.connectFakeHost")(function* (
  recorder: Recorder,
) {
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  const control = yield* AgentControl.AgentControl;
  yield* control.setHumanControl(fakeHumanControl(recorder));
  const context = yield* Effect.context<never>();
  const connected = yield* Deferred.make<void>();
  const events = yield* broker.connect({
    clientId: "fake-host",
    environmentId: ENVIRONMENT_ID,
    supportedOperations: [...PREVIEW_AUTOMATION_SERVER_OPERATIONS],
  });
  yield* Stream.runForEach(events, (event) => {
    if (event.type === "connected") return Deferred.succeed(connected, undefined);
    const request = event.request;
    recorder.requests.push(request);
    const admitted = {
      global: recorder.fence.global,
      thread: recorder.fence.threads.get(request.threadId) ?? 0,
    };
    recorder.inFlightThreads.set(
      request.threadId,
      (recorder.inFlightThreads.get(request.threadId) ?? 0) + 1,
    );
    const settleInFlight = Effect.sync(() => {
      const left = (recorder.inFlightThreads.get(request.threadId) ?? 1) - 1;
      if (left <= 0) recorder.inFlightThreads.delete(request.threadId);
      else recorder.inFlightThreads.set(request.threadId, left);
    });
    const fenced = () =>
      admitted.global !== recorder.fence.global ||
      admitted.thread !== (recorder.fence.threads.get(request.threadId) ?? 0);
    const runPerform = Effect.runPromiseWith(context);
    const interrupted = { _tag: "PreviewAutomationControlInterruptedError", message: "Stopped." };
    const perform = Effect.gen(function* () {
      if (fenced()) return yield* Effect.fail(interrupted);
      const runningGate = recorder.runningGates.get(hostOperation(request));
      const running = recorder.running.get(hostOperation(request));
      if (running !== undefined) yield* Deferred.succeed(running, undefined);
      if (runningGate !== undefined) {
        const key = hostKey(request.threadId, request.tabId ?? "");
        const abort = Deferred.makeUnsafe<void>();
        let works = recorder.runningWork.get(key);
        if (works === undefined) {
          works = new Set();
          recorder.runningWork.set(key, works);
        }
        works.add(abort);
        const cancelled = yield* Effect.raceFirst(
          Deferred.await(runningGate).pipe(Effect.as(false)),
          recorder.ignoresCancel.has(hostOperation(request))
            ? Effect.never
            : Deferred.await(abort).pipe(Effect.as(true)),
        ).pipe(Effect.ensuring(Effect.sync(() => works.delete(abort))));
        if (cancelled) return yield* Effect.fail(interrupted);
      }
      if (request.operation === "activate") {
        if ((request.input as ActivateInput).action === "inspect")
          return {
            status: "read",
            probe: recorder.page.current ?? null,
            first:
              (recorder.page.current as { readonly lateGuard?: unknown } | undefined)?.lateGuard !==
              true,
          };
        const activation = fakeActivation(recorder, request.input as ActivateInput);
        if (activation.status === "done")
          recorder.performed.push({ operation: activation.action, tabId: request.tabId });
        return activation.result;
      }
      recorder.performed.push({ operation: request.operation, tabId: request.tabId });
      return resultFor(recorder, request);
    });
    const execute = Effect.suspend(() => {
      if (request.tabId === undefined) return perform;
      const key = hostKey(request.threadId, request.tabId);
      if (recorder.droppedTabs.has(key))
        return Effect.fail({ _tag: "PreviewAutomationTabNotFoundError", message: "Tab closed." });
      const tab = recorder.hostTabs.get(key);
      if (tab === undefined) return perform;
      const agentSessionId = request.agentSessionId ?? "";
      return Effect.tryPromise({
        try: () =>
          HOST_READ_OPERATIONS.has(request.operation)
            ? tab.control.observe(() => runPerform(perform))
            : tab.control.agent(agentSessionId, () => runPerform(perform)),
        catch: (cause) => ({
          _tag: "PreviewAutomationControlInterruptedError",
          message: cause instanceof Error ? cause.message : String(cause),
        }),
      });
    });
    const answer = Effect.gen(function* () {
      const gate = recorder.gates.get(hostOperation(request));
      const started = recorder.started.get(hostOperation(request));
      if (started !== undefined) yield* Deferred.succeed(started, undefined);
      if (gate !== undefined) yield* Deferred.await(gate);
      const outcome = yield* Effect.result(execute).pipe(Effect.ensuring(settleInFlight));
      yield* broker
        .respond(
          outcome._tag === "Success"
            ? {
                clientId: "fake-host",
                connectionId: event.connectionId,
                requestId: request.requestId,
                ok: true,
                result: outcome.success,
              }
            : {
                clientId: "fake-host",
                connectionId: event.connectionId,
                requestId: request.requestId,
                ok: false,
                error: outcome.failure,
              },
        )
        .pipe(Effect.ignore);
      const answered = recorder.answered.get(hostOperation(request));
      if (answered !== undefined) yield* Deferred.succeed(answered, undefined);
    });
    return Effect.forkScoped(answer).pipe(Effect.asVoid);
  }).pipe(Effect.forkScoped);
  yield* Deferred.await(connected);
});

const applyBind = (recorder: Recorder, bind: AgentBindCommand) => {
  if (bind.serverTab !== null) {
    recorder.binding.set(bind.tabId, { threadId: bind.serverTab.threadId, bindId: bind.bindId });
    return;
  }
  const releases = (bind as { readonly releasesBindId?: string }).releasesBindId;
  const current = recorder.binding.get(bind.tabId);
  if (releases !== undefined && current?.bindId !== releases) return;
  recorder.binding.delete(bind.tabId);
};

/** The desktop side of the link: records events, applies binds like the registry, and reports the inventory. */
export const connectFakeDesktop = Effect.fn("BrowserAgentsTest.connectFakeDesktop")(function* (
  recorder: Recorder,
  initial: AgentInventory = inventory(),
  onWake: (itemId: BrowserItemId) => AgentInventory | undefined = () => undefined,
) {
  const control = yield* AgentControl.AgentControl;
  const ready = yield* Deferred.make<void>();
  yield* control.desktopEvents.pipe(
    Stream.runForEach((event) =>
      Effect.gen(function* () {
        recorder.desktopEvents.push(event);
        for (const waiter of recorder.waiters)
          if (waiter.tag === event._tag) Deferred.doneUnsafe(waiter.found, Effect.succeed(event));
        if (event._tag === "Activity") yield* Deferred.succeed(ready, undefined);
        if (event._tag === "Wake") {
          const woke = onWake(event.itemId);
          if (woke !== undefined)
            yield* passStep(recorder, "wake").pipe(
              Effect.andThen(control.pushInventory(woke)),
              Effect.forkScoped,
            );
        }
        if (event._tag === "Bind") {
          recorder.binds.push(event.bind);
          if (event.bind.serverTab === null) {
            applyBind(recorder, event.bind);
            return;
          }
          yield* passStep(recorder, "bind");
          applyBind(recorder, event.bind);
          yield* control.bindResult({ bindId: event.bind.bindId, ok: true });
        }
      }),
    ),
    Effect.forkScoped,
  );
  yield* Deferred.await(ready);
  yield* control.pushInventory(initial);
});

export interface CallOutcome {
  readonly ok: boolean;
  readonly value: unknown;
  readonly code: string | undefined;
}

const codeOf = (value: unknown): string | undefined => {
  if (typeof value !== "object" || value === null) return undefined;
  if ("code" in value && typeof value.code === "string") return value.code;
  if ("_tag" in value && typeof value._tag === "string") return value._tag;
  return undefined;
};

const settle = <
  A extends { readonly result: unknown; readonly isFailure: boolean },
  E1,
  E2,
  R1,
  R2,
>(
  handled: Effect.Effect<Stream.Stream<A, E1, R1>, E2, R2>,
) =>
  Stream.unwrap(handled).pipe(
    Stream.runCollect,
    Effect.map((results): CallOutcome => {
      const last = results.at(-1);
      const value = last?.result;
      return { ok: last !== undefined && !last.isFailure, value, code: codeOf(value) };
    }),
    Effect.catch((error) =>
      Effect.succeed<CallOutcome>({ ok: false, value: error, code: codeOf(error) }),
    ),
  );

type Tools = (typeof BrowserToolkitTools)["tools"];

/**
 * Ties an OAuth session to an agent identity, as the approver does on the identity page:
 * to `clientId` when given, else to the identity already approved under the session's name,
 * else to a new one on `machine`.
 */
export const approveSession = Effect.fn("BrowserAgentsTest.approveSession")(function* (
  scope: McpInvocationContext.McpInvocationScope,
  options: { readonly clientId?: string; readonly machine?: string } = {},
) {
  const client = scope.client;
  if (client === undefined) return undefined;
  const identities = yield* AgentIdentities.AgentIdentities;
  const control = yield* AgentControl.AgentControl;
  if (options.clientId === undefined) {
    const bound = yield* identities.sessionIdentity(client.sessionId);
    if (bound !== undefined) return bound;
  }
  const grants = yield* control.listGrants;
  const clientId =
    options.clientId ??
    (options.machine === undefined
      ? grants.find((grant) => grant.clientName === client.label)?.clientId
      : undefined) ??
    (yield* control.registerIdentity({
      clientId:
        `agent-${client.label.toLowerCase().replaceAll(/\W+/g, "-")}-${grants.length}` as OutsideClientId,
      clientName: client.label,
      machine: options.machine ?? "Lewis",
      state: "active",
    })).clientId;
  yield* identities.bindSession(client.sessionId, clientId);
  return clientId;
});

/**
 * Calls the browser tools the way `/mcp` does, as the caller `scope` names. An outside
 * session signs in as the agent already approved under its name unless `approve` is false.
 */
export const clientsFor = Effect.gen(function* () {
  const tools = yield* BrowserToolkitTools.pipe(
    Effect.provide(McpToolAccess.HandlersLayer.layer(Handlers.layerTools)),
  );
  const snapshot = yield* BrowserSnapshotToolkit.pipe(
    Effect.provide(McpToolAccess.HandlersLayer.layer(Handlers.layerSnapshot)),
  );
  return (scope: McpInvocationContext.McpInvocationScope, approve = true) => {
    const signIn = approve ? Effect.asVoid(approveSession(scope)) : Effect.void;
    return {
      call: <Name extends keyof Tools>(name: Name, params: Schema.Json) =>
        signIn.pipe(
          Effect.andThen(settle(tools.handle(name, params))),
          Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        ),
      read: (params: Schema.Json) =>
        signIn.pipe(
          Effect.andThen(settle(snapshot.handle("browser_snapshot", params))),
          Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        ),
    };
  };
});
