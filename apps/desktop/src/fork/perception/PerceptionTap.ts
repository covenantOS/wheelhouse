/**
 * The desktop half of perception (ARCHITECTURE-W2 2.3): a `perception.dom` CDP tap installs the
 * observer script the server sends, then forwards binding emits, dialogs and navigations back
 * over `POST /perception/events`. `PERCEPTION_AREA.pageMap` runs the extract script in the guest
 * and lets the server build the map.
 */
import { webContents } from "electron";

import { PERCEPTION_AREA, PageMap } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import { registerDesktopCdpTap } from "../cdpTaps.ts";
import { AgentLink } from "../browser/agents/AgentLeaseRegistry.ts";
import { AreaHandlerError, WheelhouseAreaBridge } from "../areas/areaRegistry.ts";
import { SlpBrowserTabBackend } from "../browser/tabs/TabEngine.ts";

const SUBSCRIPTIONS_ROUTE = "/api/slp-browser/perception/subscriptions";
const SCRIPTS_ROUTE = "/api/slp-browser/perception/scripts";
const EVENTS_ROUTE = "/api/slp-browser/perception/events";
const MAP_ROUTE = "/api/slp-browser/perception/map-material";
const BINDING = "__slpPerceptionEmit";

const decodePageMap = Schema.decodeUnknownEffect(PageMap);

const REFRESH_MS = 30_000;
const FLUSH_MS = 1_000;
const FLUSH_AT = 8;

interface DomSpec {
  readonly id: string;
  readonly selector: string;
  readonly condition: string;
}

interface TapState {
  send: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  tabId: string | null;
  watched: boolean;
  specKey: string;
}

interface QueuedEvent {
  kind: string;
  tabId: string | null;
  subscriptionId: string | null;
  detail: unknown;
}

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const link = yield* AgentLink;
    const bridge = yield* WheelhouseAreaBridge;
    const backend = yield* SlpBrowserTabBackend;
    const context = yield* Effect.context<never>();
    const runFork = Effect.runForkWith(context);

    let observerSource: string | null = null;
    let extractSource: string | null = null;
    /** tabId → watched (any tab-scoped source) and Dom specs for the observer. */
    const watched = new Map<string, { specs: DomSpec[]; any: boolean }>();
    const tabByWebContents = new Map<number, string>();
    const states = new Map<number, TapState>();
    const queue: QueuedEvent[] = [];

    const flush = Effect.suspend(() => {
      if (queue.length === 0) return Effect.void;
      const events = queue.splice(0);
      return link.post(EVENTS_ROUTE, { events }).pipe(Effect.ignore);
    });

    const emit = (event: QueuedEvent) => {
      queue.push(event);
      if (queue.length >= FLUSH_AT) runFork(flush);
    };

    const install = (id: number, state: TapState) => {
      if (observerSource === null) return;
      const entry = state.tabId === null ? undefined : watched.get(state.tabId);
      const specs = entry?.specs ?? [];
      const wants = entry !== undefined && entry.any;
      const key = JSON.stringify(specs.map((spec) => spec.id).sort());
      if (state.watched === wants && state.specKey === key) return;
      state.watched = wants;
      state.specKey = key;
      if (!wants) return;
      const expression = `(${observerSource})(${JSON.stringify(specs)})`;
      void state
        .send("Runtime.addBinding", { name: BINDING })
        .catch(() => undefined)
        .then(() => state.send("Runtime.enable", {}).catch(() => undefined))
        .then(() =>
          state
            .send("Page.addScriptToEvaluateOnNewDocument", { source: expression })
            .catch(() => undefined),
        )
        .then(() =>
          state
            .send("Runtime.evaluate", { expression, returnByValue: true })
            .catch(() => undefined),
        );
    };

    const refresh = Effect.suspend(() =>
      Effect.all(
        [
          link.get(SUBSCRIPTIONS_ROUTE).pipe(
            Effect.map((body) => {
              const subscriptions =
                (
                  body as {
                    subscriptions?: Array<{
                      id: string;
                      source?: {
                        _tag?: string;
                        tabId?: string;
                        selector?: string;
                        condition?: string;
                      };
                    }>;
                  }
                ).subscriptions ?? [];
              watched.clear();
              for (const sub of subscriptions) {
                const source = sub.source;
                if (source?.tabId === undefined) continue;
                const entry = watched.get(source.tabId) ?? { specs: [], any: false };
                entry.any = true;
                if (source._tag === "Dom" && source.selector !== undefined) {
                  entry.specs.push({
                    id: sub.id,
                    selector: source.selector,
                    condition: source.condition ?? "appears",
                  });
                }
                watched.set(source.tabId, entry);
              }
            }),
            Effect.ignore,
          ),
          observerSource !== null && extractSource !== null
            ? Effect.void
            : link.get(SCRIPTS_ROUTE).pipe(
                Effect.map((body) => {
                  const scripts = body as { observer?: string; extract?: string };
                  observerSource = scripts.observer ?? observerSource;
                  extractSource = scripts.extract ?? extractSource;
                }),
                Effect.ignore,
              ),
        ],
        { concurrency: "unbounded", discard: true },
      ).pipe(
        Effect.andThen(
          Effect.sync(() => {
            for (const [id, state] of states) install(id, state);
          }),
        ),
      ),
    );

    yield* backend.subscribeTabState((tabId, state) => {
      if (state.webContentsId !== null) {
        tabByWebContents.set(state.webContentsId, tabId);
        const existing = states.get(state.webContentsId);
        if (existing !== undefined) existing.tabId = tabId;
      } else {
        for (const [id, mapped] of tabByWebContents) {
          if (mapped === tabId) tabByWebContents.delete(id);
        }
      }
    });

    const unregister = registerDesktopCdpTap({
      name: "perception.dom",
      attached(webContentsId, send) {
        const state: TapState = {
          send,
          tabId: tabByWebContents.get(webContentsId) ?? null,
          watched: false,
          specKey: "",
        };
        states.set(webContentsId, state);
        install(webContentsId, state);
      },
      message(webContentsId, method, params) {
        const state = states.get(webContentsId);
        if (state === undefined) return;
        if (method === "Runtime.bindingCalled") {
          if (params["name"] !== BINDING || typeof params["payload"] !== "string") return;
          try {
            const emitted = JSON.parse(params["payload"] as string) as {
              id?: string | null;
              kind?: string;
              detail?: unknown;
            };
            const kind =
              emitted.kind === "formError" ? "formError" : emitted.kind === "dom" ? "dom" : null;
            if (kind === null) return;
            emit({
              kind,
              tabId: state.tabId,
              subscriptionId: emitted.id ?? null,
              detail: emitted.detail ?? null,
            });
          } catch {
            return;
          }
          return;
        }
        if (method === "Page.javascriptDialogOpening") {
          emit({
            kind: "dialog",
            tabId: state.tabId,
            subscriptionId: null,
            detail: { type: params["type"] ?? "alert", message: params["message"] ?? "" },
          });
          return;
        }
        if (method === "Page.frameNavigated") {
          const frame = params["frame"] as { url?: string; parentId?: string } | undefined;
          if (frame?.parentId !== undefined) return;
          emit({
            kind: "navigation",
            tabId: state.tabId,
            subscriptionId: null,
            detail: { url: frame?.url ?? "" },
          });
          // The persisted new-document script covers the load; refresh installs catch new subs.
          state.specKey = "";
          install(webContentsId, state);
        }
      },
      detached(webContentsId) {
        states.delete(webContentsId);
      },
    });

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        unregister();
        runFork(flush);
      }),
    );

    yield* Effect.forkScoped(refresh.pipe(Effect.repeat(Schedule.spaced(REFRESH_MS))));
    yield* Effect.forkScoped(
      Effect.sleep(FLUSH_MS).pipe(Effect.andThen(flush), Effect.repeat(Schedule.spaced(FLUSH_MS))),
    );

    yield* bridge.register(PERCEPTION_AREA, {
      pageMap: Effect.fn("perceptionArea.pageMap")(function* (input) {
        let webContentsId: number | null = null;
        for (const [id, tabId] of tabByWebContents) {
          if (tabId === input.tabId) webContentsId = id;
        }
        const guest = webContentsId === null ? undefined : webContents.fromId(webContentsId);
        if (guest === undefined || extractSource === null) return null;
        const extract = yield* Effect.tryPromise({
          try: () => guest.executeJavaScript(`(${extractSource})()`, true),
          catch: () =>
            new AreaHandlerError({
              area: "perception",
              method: "pageMap",
              message: "The page did not answer.",
            }),
        });
        const body = yield* link
          .post(MAP_ROUTE, {
            url: guest.getURL(),
            title: guest.getTitle(),
            extract: extract ?? null,
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new AreaHandlerError({
                  area: "perception",
                  method: "pageMap",
                  message: `The server did not answer: ${cause instanceof Error ? cause.message : String(cause)}`,
                }),
            ),
          );
        return yield* decodePageMap(body).pipe(
          Effect.mapError(
            (cause) =>
              new AreaHandlerError({
                area: "perception",
                method: "pageMap",
                message: `The server answered with a bad map: ${cause instanceof Error ? cause.message : String(cause)}`,
              }),
          ),
        );
      }),
    });
  }),
);
