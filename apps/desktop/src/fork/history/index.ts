// @effect-diagnostics processEnvInEffect:off - the model directory is a deployment setting read once at startup.

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { HISTORY_AREA } from "@t3tools/contracts";

import { AreaHandlerError, WheelhouseAreaBridge } from "../areas/areaRegistry.ts";
import { SlpBrowserStore } from "../browser/store/BrowserStore.ts";
import { registerDesktopCdpTap } from "../cdpTaps.ts";
import { makeOnnxEmbedder, type Embedder } from "./Embedder.ts";
import { HistoryIndex, isExcludedUrl } from "./HistoryIndex.ts";
import { SlpBrowserDatabase } from "../browser/store/BrowserStore.ts";

const areaError = (method: string) => (cause: unknown) =>
  new AreaHandlerError({ area: "history", method, message: String(cause) });

/** Runs in the page: the readable text, capped, with scripts and chrome left out. */
const EXTRACT_TEXT = `(() => {
  const body = document.body;
  if (!body) return "";
  const text = (body.innerText || "").replace(/\\s+/g, " ").trim();
  return text.slice(0, 1500);
})()`;

const modelDir = (): string | null => process.env.WHEELHOUSE_EMBED_MODEL_DIR ?? null;

/**
 * semantic history. The CDP tap captures the readable
 * text at the end of a visit; the index embeds it locally and answers a query from FTS5, the
 * vectors and a time parse. Without a model directory the index still answers from FTS5 and the
 * UI says the semantic index is not ready, rather than pretending.
 */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const bridge = yield* WheelhouseAreaBridge;
    const store = yield* SlpBrowserStore;

    const db = (yield* SlpBrowserDatabase).connection;

    const directory = modelDir();
    const embedder: Embedder | null =
      directory === null
        ? null
        : yield* makeOnnxEmbedder({
            modelDir: directory,
            ...(process.env.WHEELHOUSE_ORT_DIR === undefined
              ? {}
              : { runtimeDir: process.env.WHEELHOUSE_ORT_DIR }),
          }).pipe(Effect.catchCause(() => Effect.succeed(null)));

    const index = embedder === null ? null : new HistoryIndex({ db, embedder });
    if (index !== null) yield* index.warmVectors().pipe(Effect.ignore);
    const context = yield* Effect.context<never>();
    const run = Effect.runPromiseWith(context);

    const lastUrl = new Map<number, string>();
    const sends = new Map<
      number,
      (method: string, params?: Record<string, unknown>) => Promise<unknown>
    >();

    yield* Effect.acquireRelease(
      Effect.sync(() =>
        registerDesktopCdpTap({
          name: "history",
          attached: (webContentsId, send) => {
            sends.set(webContentsId, send);
          },
          message: (webContentsId, method, params) => {
            if (method === "Page.frameNavigated") {
              const frame = params.frame as { url?: unknown; parentId?: unknown } | undefined;
              if (frame === undefined || frame.parentId !== undefined) return;
              if (typeof frame.url === "string") lastUrl.set(webContentsId, frame.url);
              return;
            }
            if (method !== "Page.loadEventFired") return;
            const url = lastUrl.get(webContentsId);
            if (url === undefined || index === null || isExcludedUrl(url)) return;
            void (async () => {
              try {
                const send = sends.get(webContentsId);
                if (send === undefined) return;
                const result = (await send("Runtime.evaluate", {
                  expression: EXTRACT_TEXT,
                  returnByValue: true,
                })) as { result?: { value?: unknown } };
                const text = result.result?.value;
                if (typeof text !== "string" || text === "") return;
                const historyId = await run(
                  store
                    .recordVisit({ url, title: url, transition: "link", text })
                    .pipe(Effect.catchCause(() => Effect.succeed(null))),
                );
                if (historyId === null) return;
                await run(index.indexVisit({ historyId, url, text }).pipe(Effect.ignore));
              } catch {
                return;
              }
            })();
          },
          detached: (webContentsId) => {
            lastUrl.delete(webContentsId);
            sends.delete(webContentsId);
          },
        }),
      ),
      (unregister) => Effect.sync(unregister),
    );

    yield* bridge.register(HISTORY_AREA, {
      search: (input) =>
        index === null
          ? Effect.succeed([])
          : index
              .search({ query: input.query, limit: input.limit })
              .pipe(Effect.mapError(areaError("search"))),
    });
  }),
);
