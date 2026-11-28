/**
 * The desktop network tap (ARCHITECTURE-W2 2.4.2): one `makeTabTap` per debugger attachment, on
 * while the tab's origin is taught or network-subscribed and the server's salt and approved words
 * have arrived. Only structural samples are posted; header values never leave the process.
 */
import { webContents } from "electron";

import { SITE_TOOLS_AREA, SiteEndpointReview, SiteReviewOutcome } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";

import { claimCdpDomain, registerDesktopCdpTap } from "../cdpTaps.ts";
import { AgentLink } from "../browser/agents/AgentLeaseRegistry.ts";
import { AreaHandlerError, WheelhouseAreaBridge } from "../areas/areaRegistry.ts";
import { SlpBrowserTabBackend } from "../browser/tabs/TabEngine.ts";
import {
  makeStructureLedger,
  makeTabTap,
  type ApprovedWords,
  type NetworkWatch,
  type TabTap,
  type TapSample,
} from "./tapCore.ts";

const SAMPLES_ROUTE = "/api/slp-browser/site-tools/samples";
const CAPTURE_ROUTE = "/api/slp-browser/site-tools/capture";
const SUBSCRIPTIONS_ROUTE = "/api/slp-browser/perception/subscriptions";
const SCRIPTS_ROUTE = "/api/slp-browser/site-tools/scripts";
const TEACH_ROUTE = "/api/slp-browser/site-tools/teach";
const RISK_ROUTE = "/api/slp-browser/site-tools/override-risk";
const ENDPOINTS_ROUTE = "/api/slp-browser/site-tools/endpoints";
const REVIEW_ROUTE = "/api/slp-browser/site-tools/review";
const NAME_WORD_ROUTE = "/api/slp-browser/site-tools/name-word";
const MARK_READ_ROUTE = "/api/slp-browser/site-tools/mark-read";
const DISCLOSURE_ROUTE = "/api/slp-browser/site-tools/disclosure";

const decodeReviews = Schema.decodeUnknownSync(Schema.Array(SiteEndpointReview));
const decodeOutcome = Schema.decodeUnknownSync(SiteReviewOutcome);

const REFRESH_MS = 15_000;
const FLUSH_MS = 2_000;
const FLUSH_AT = 16;
const MAX_QUEUED = 512;

interface TapState {
  readonly tap: TabTap;
  tabId: string | null;
}

interface SubscriptionSource {
  readonly tabId?: string;
  readonly pathTemplate?: string;
  readonly field?: string | null;
  readonly equals?: unknown;
}

const originOf = (webContentsId: number): string | null => {
  try {
    const url = webContents.fromId(webContentsId)?.getURL();
    if (url === undefined || !url.startsWith("http")) return null;
    return new URL(url).origin;
  } catch {
    return null;
  }
};

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const link = yield* AgentLink;
    const bridge = yield* WheelhouseAreaBridge;
    const backend = yield* SlpBrowserTabBackend;
    const context = yield* Effect.context<never>();
    const runFork = Effect.runForkWith(context);

    const taught = new Set<string>();
    const ledger = makeStructureLedger();
    let ledgerReady = false;
    const watchesByTab = new Map<string, NetworkWatch[]>();
    let probeSource: string | null = null;
    const tabByWebContents = new Map<number, string>();
    const states = new Map<number, TapState>();
    const queue: Array<{ origin: string; tabId: string | null; sample: TapSample }> = [];
    const dropped = new Map<string, { origin: string; tabId: string | null; count: number }>();
    const keyOf = (origin: string, tabId: string | null) => `${origin}\u0000${tabId ?? ""}`;

    const noteDropped = (origin: string, tabId: string | null, count: number) => {
      const key = keyOf(origin, tabId);
      const entry = dropped.get(key) ?? { origin, tabId, count: 0 };
      entry.count += count;
      dropped.set(key, entry);
    };

    const flush = Effect.suspend(() => {
      if (queue.length === 0 && dropped.size === 0) return Effect.void;
      const byKey = new Map<
        string,
        { origin: string; tabId: string | null; samples: TapSample[]; dropped: number }
      >();
      for (const item of queue.splice(0)) {
        const key = keyOf(item.origin, item.tabId);
        const entry = byKey.get(key) ?? {
          origin: item.origin,
          tabId: item.tabId,
          samples: [],
          dropped: 0,
        };
        entry.samples.push(item.sample);
        byKey.set(key, entry);
      }
      for (const [key, loss] of dropped) {
        const entry = byKey.get(key) ?? {
          origin: loss.origin,
          tabId: loss.tabId,
          samples: [],
          dropped: 0,
        };
        entry.dropped += loss.count;
        byKey.set(key, entry);
      }
      dropped.clear();
      return Effect.forEach(
        byKey.values(),
        (batch) =>
          link
            .post(SAMPLES_ROUTE, {
              origin: batch.origin,
              tabId: batch.tabId,
              samples: batch.samples,
              ...(batch.dropped > 0 ? { dropped: batch.dropped } : {}),
            })
            .pipe(Effect.ignore),
        { concurrency: 1, discard: true },
      );
    });

    const wantsCapture = (webContentsId: number, state: TapState) => {
      const origin = originOf(webContentsId);
      return (
        origin !== null &&
        ledgerReady &&
        (taught.has(origin) || (state.tabId !== null && watchesByTab.has(state.tabId)))
      );
    };

    const reconcile = () => {
      for (const [id, state] of states) state.tap.setEnabled(wantsCapture(id, state));
    };

    const refresh = Effect.suspend(() =>
      Effect.all(
        [
          link.get(CAPTURE_ROUTE).pipe(
            Effect.map((body) => {
              const capture = body as {
                origins?: string[];
                salt?: string;
                structural?: ApprovedWords;
              };
              taught.clear();
              for (const origin of capture.origins ?? []) taught.add(origin);
              if (typeof capture.salt === "string" && /^[0-9a-f]{64}$/.test(capture.salt)) {
                ledger.configure({
                  salt: Uint8Array.from(Buffer.from(capture.salt, "hex")),
                  approved: capture.structural ?? {},
                });
                ledgerReady = true;
              }
            }),
            Effect.ignore,
          ),
          link.get(SUBSCRIPTIONS_ROUTE).pipe(
            Effect.map((body) => {
              const subs =
                (body as { network?: Array<{ id?: string; source?: SubscriptionSource }> })
                  .network ?? [];
              watchesByTab.clear();
              for (const sub of subs) {
                const source = sub.source;
                if (sub.id === undefined || source?.tabId === undefined) continue;
                const list = watchesByTab.get(source.tabId) ?? [];
                list.push({
                  id: sub.id,
                  pathTemplate: source.pathTemplate ?? "",
                  field: source.field ?? null,
                  equals: source.equals ?? null,
                });
                watchesByTab.set(source.tabId, list);
              }
            }),
            Effect.ignore,
          ),
          probeSource !== null
            ? Effect.void
            : link.get(SCRIPTS_ROUTE).pipe(
                Effect.map((body) => {
                  probeSource = (body as { probe?: string }).probe ?? null;
                }),
                Effect.ignore,
              ),
        ],
        { concurrency: "unbounded", discard: true },
      ).pipe(Effect.andThen(Effect.sync(reconcile))),
    );

    yield* backend.subscribeTabState((tabId, state) => {
      if (state.webContentsId !== null) {
        tabByWebContents.set(state.webContentsId, tabId);
        const existing = states.get(state.webContentsId);
        if (existing !== undefined) {
          existing.tabId = tabId;
          existing.tap.setEnabled(wantsCapture(state.webContentsId, existing));
        }
      } else {
        for (const [id, mapped] of tabByWebContents) {
          if (mapped === tabId) tabByWebContents.delete(id);
        }
      }
    });

    const unregister = registerDesktopCdpTap({
      name: "netTap",
      attached(webContentsId, send) {
        const state: TapState = {
          tabId: tabByWebContents.get(webContentsId) ?? null,
          tap: makeTabTap({
            send,
            ledger,
            probeSource: () => probeSource,
            watches: () => (state.tabId === null ? [] : (watchesByTab.get(state.tabId) ?? [])),
            emit: (sample) => {
              const origin = originOf(webContentsId);
              if (origin === null) return;
              if (queue.length >= MAX_QUEUED) {
                const lost = queue.shift()!;
                noteDropped(lost.origin, lost.tabId, 1);
              }
              queue.push({ origin, tabId: state.tabId, sample });
              if (queue.length >= FLUSH_AT) runFork(flush);
            },
            claimNetwork: () => {
              const claim = claimCdpDomain(webContentsId, "Network", "netTap");
              return claim.ok ? claim : null;
            },
            overflow: (count) => {
              const origin = originOf(webContentsId);
              if (origin !== null) noteDropped(origin, state.tabId, count);
            },
          }),
        };
        states.set(webContentsId, state);
        state.tap.setEnabled(wantsCapture(webContentsId, state));
      },
      message(webContentsId, method, params) {
        states.get(webContentsId)?.tap.message(method, params);
      },
      detached(webContentsId) {
        const state = states.get(webContentsId);
        state?.tap.setEnabled(false);
        state?.tap.detach();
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

    // The site menu calls these through the area bridge; the server is the single source of truth.
    yield* bridge.register(SITE_TOOLS_AREA, {
      list: (input) =>
        link.get(`${ENDPOINTS_ROUTE}?origin=${encodeURIComponent(input.origin)}`).pipe(
          Effect.map((body) => ((body as { endpoints?: unknown[] }).endpoints ?? []) as never),
          Effect.mapError(
            (cause) =>
              new AreaHandlerError({
                area: "siteTools",
                method: "list",
                message: `The server did not answer: ${cause instanceof Error ? cause.message : String(cause)}`,
              }),
          ),
        ),
      teach: Effect.fn("siteToolsArea.teach")(function* (input) {
        let origin: string | null = null;
        for (const [id, mapped] of tabByWebContents) {
          if (mapped === input.tabId) origin = originOf(id);
        }
        if (origin === null)
          return yield* new AreaHandlerError({
            area: "siteTools",
            method: "teach",
            message: "That tab has no site to learn yet.",
          });
        yield* link.post(TEACH_ROUTE, { origin, enabled: input.enabled }).pipe(
          Effect.mapError(
            (cause) =>
              new AreaHandlerError({
                area: "siteTools",
                method: "teach",
                message: `The server did not answer: ${cause instanceof Error ? cause.message : String(cause)}`,
              }),
          ),
        );
        if (input.enabled) taught.add(origin);
        else taught.delete(origin);
        reconcile();
      }),
      overrideRisk: (input) =>
        link.post(RISK_ROUTE, { endpointId: input.endpointId, risk: input.risk }).pipe(
          Effect.mapError(
            (cause) =>
              new AreaHandlerError({
                area: "siteTools",
                method: "overrideRisk",
                message: `The server did not answer: ${cause instanceof Error ? cause.message : String(cause)}`,
              }),
          ),
          Effect.asVoid,
        ),
      status: (input) => Effect.succeed({ taught: taught.has(input.origin) }),
      review: (input) =>
        link.get(`${REVIEW_ROUTE}?origin=${encodeURIComponent(input.origin)}`).pipe(
          Effect.mapError(reviewFailure("review")),
          Effect.flatMap((body) =>
            Effect.try({
              try: () => decodeReviews((body as { endpoints?: unknown[] }).endpoints ?? []),
              catch: reviewFailure("review"),
            }),
          ),
        ),
      nameWord: Effect.fn("siteToolsArea.nameWord")(function* (input) {
        const body = yield* link
          .post(NAME_WORD_ROUTE, input)
          .pipe(Effect.mapError(reviewFailure("nameWord")));
        const outcome = yield* Effect.try({
          try: () => decodeOutcome(body),
          catch: reviewFailure("nameWord"),
        });
        if (outcome.ok) {
          yield* refresh;
          yield* changed(input.origin);
        }
        return outcome;
      }),
      markRead: (input) =>
        link.post(MARK_READ_ROUTE, input).pipe(
          Effect.mapError(reviewFailure("markRead")),
          Effect.flatMap((body) =>
            Effect.try({ try: () => decodeOutcome(body), catch: reviewFailure("markRead") }),
          ),
        ),
      setDisclosure: (input) =>
        link.post(DISCLOSURE_ROUTE, input).pipe(
          Effect.mapError(reviewFailure("setDisclosure")),
          Effect.flatMap((body) =>
            Effect.try({ try: () => decodeOutcome(body), catch: reviewFailure("setDisclosure") }),
          ),
        ),
    });

    const reviewFailure = (method: string) => (cause: unknown) =>
      new AreaHandlerError({
        area: "siteTools",
        method,
        message: `The server did not answer: ${cause instanceof Error ? cause.message : String(cause)}`,
      });

    const changed = (origin: string) =>
      bridge
        .emit(SITE_TOOLS_AREA, "endpointsChanged", { origin: origin as never })
        .pipe(Effect.ignore);
  }),
);
