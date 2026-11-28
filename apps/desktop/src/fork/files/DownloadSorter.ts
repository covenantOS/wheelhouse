/**
 * Smart downloads: every finished tab download is filed under
 * `<SLP Files>/<Client|Personal>/<Project|General>/<Kind>/<yyyy-mm-dd> <name>`. `files.moveDownload`
 * re-files it and can teach a rule; `files_save` registers an intent for its URL first.
 */
import * as NodeOS from "node:os";

import { app, shell, webContents, type DownloadItem, type Session } from "electron";

import {
  FILES_AREA,
  type DownloadIntent,
  type DownloadPlacement,
  type DownloadRule,
} from "@t3tools/contracts";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as DesktopAppIdentity from "../../app/DesktopAppIdentity.ts";
import { AreaHandlerError, WheelhouseAreaBridge } from "../areas/areaRegistry.ts";
import { AgentLink, layerAgentLink } from "../browser/agents/AgentLeaseRegistry.ts";
import { onAgentDownloadPlaced } from "../downloadHooks.ts";
import { registerBrokerHandler, type BrokerJob } from "../secrets/jobRegistry.ts";
import { tabWebContentsIds } from "../secrets/SecretBrokerLive.ts";
import { currentFlowContext } from "./flowContext.ts";
import { decidePlacement, ruleFromMove, safeFileName, uniquePath } from "./placement.ts";
import { makeRulesStore, type RulesStore } from "./RulesStore.ts";

const CLIENT_ROUTE = "/api/slp-browser/files/client";
const CLIENTS_ROUTE = "/api/slp-browser/files/clients";
const SAVE_TIMEOUT_MS = 90_000;
const RECENT_LIMIT = 60;
const CLIENT_CACHE_MS = 5 * 60_000;

interface Recent {
  readonly name: string;
  readonly mime: string | null;
  readonly origin: string | null;
  readonly placement: DownloadPlacement;
}

interface Waiter {
  readonly intent: DownloadIntent;
  readonly settle: (result: { ok: boolean; placement: DownloadPlacement | null }) => void;
}

const originOf = (url: string): string | null => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.origin : null;
  } catch {
    return null;
  }
};

const nowMs = (): number => DateTime.toEpochMillis(DateTime.nowUnsafe());
const nowIso = (): string => DateTime.formatIso(DateTime.nowUnsafe());

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const link = yield* AgentLink;
    const bridge = yield* WheelhouseAreaBridge;
    const identity = yield* DesktopAppIdentity.DesktopAppIdentity;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const context = yield* Effect.context<never>();
    const runPromise = Effect.runPromiseWith(context);

    const userData = yield* identity.resolveUserDataPath;
    const rulesFile = path.join(userData, "slp-browser", "download-rules.json");
    const rules: RulesStore = makeRulesStore({
      read: () =>
        runPromise(
          fileSystem
            .readFileString(rulesFile)
            .pipe(Effect.orElseSucceed((): string | null => null)),
        ),
      write: (text) =>
        runPromise(
          fileSystem
            .makeDirectory(path.dirname(rulesFile), { recursive: true })
            .pipe(Effect.andThen(fileSystem.writeFileString(rulesFile, text))),
        ),
    });
    const configuredRoot = yield* Config.option(Config.String("SLP_FILES_ROOT"));
    const root = Option.getOrElse(configuredRoot, () =>
      path.join(app.getPath("home"), "SLP Files"),
    );
    const runFork = Effect.runForkWith(context);

    const exists = (candidate: string) =>
      runPromise(fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false)));

    const moveFile = (from: string, to: string) =>
      runPromise(
        Effect.gen(function* () {
          yield* fileSystem.makeDirectory(path.dirname(to), { recursive: true });
          yield* fileSystem
            .rename(from, to)
            .pipe(
              Effect.catch(() =>
                fileSystem.copyFile(from, to).pipe(Effect.andThen(fileSystem.remove(from))),
              ),
            );
        }),
      );

    const clientCache = new Map<string, { at: number; client: string | null }>();
    const clientForOrigin = async (origin: string | null): Promise<string | null> => {
      if (origin === null) return null;
      const cached = clientCache.get(origin);
      if (cached !== undefined && nowMs() - cached.at < CLIENT_CACHE_MS) return cached.client;
      const client = await runPromise(
        link.get(`${CLIENT_ROUTE}?origin=${encodeURIComponent(origin)}`).pipe(
          Effect.map((body) => (body as { client?: string | null }).client ?? null),
          Effect.timeout("2 seconds"),
          Effect.orElseSucceed((): string | null => null),
        ),
      );
      clientCache.set(origin, { at: nowMs(), client });
      return client;
    };

    const waiters = new Map<string, Waiter>();
    const recent = new Map<string, Recent>();
    const handled = new WeakSet<DownloadItem>();

    const remember = (entry: Recent) => {
      recent.set(entry.placement.path, entry);
      while (recent.size > RECENT_LIMIT) {
        const oldest = recent.keys().next().value;
        if (oldest === undefined) break;
        recent.delete(oldest);
      }
    };

    const place = async (
      item: DownloadItem,
      sourceUrl: string,
    ): Promise<DownloadPlacement | null> => {
      const from = item.getSavePath();
      if (from === "" || !(await exists(from))) return null;
      const name = safeFileName(item.getFilename());
      const origin = originOf(sourceUrl) ?? originOf(item.getURL());
      const waiter = waiters.get(item.getURL());
      const decision = decidePlacement({
        name,
        mime: item.getMimeType() || null,
        origin,
        intent: waiter?.intent ?? null,
        rules: await rules.list(),
        originClient: await clientForOrigin(origin),
        flow: currentFlowContext(),
        root,
        date: nowIso().slice(0, 10),
        join: path.join,
      });
      const target = await uniquePath(decision.path, exists);
      await moveFile(from, target);
      const placement: DownloadPlacement = {
        path: target,
        client: decision.client as DownloadPlacement["client"],
        project: decision.project as DownloadPlacement["project"],
        kind: decision.kind,
        reason: decision.reason,
        origin: origin as DownloadPlacement["origin"],
        placedAt: nowIso() as DownloadPlacement["placedAt"],
      };
      remember({ name, mime: item.getMimeType() || null, origin, placement });
      return placement;
    };

    const watch = (item: DownloadItem, sourceUrl: string) => {
      if (handled.has(item)) return;
      handled.add(item);
      item.once("done", (_event, state) => {
        const url = item.getURL();
        const waiter = waiters.get(url);
        if (state !== "completed") {
          waiter?.settle({ ok: false, placement: null });
          waiters.delete(url);
          return;
        }
        void place(item, sourceUrl)
          .then((placement) => {
            if (placement !== null) {
              void runPromise(bridge.emit(FILES_AREA, "downloadPlaced", placement)).catch(
                () => undefined,
              );
            }
            waiter?.settle({ ok: placement !== null, placement });
          })
          .catch(() => waiter?.settle({ ok: false, placement: null }))
          .finally(() => waiters.delete(url));
      });
    };

    const sessions = new Set<Session>();
    const attachSession = (session: Session) => {
      if (sessions.has(session)) return;
      sessions.add(session);
      session.on("will-download", (_event, item, source) => {
        if (source.getType() !== "webview") return;
        if (item.getSavePath() === "") {
          item.setSavePath(path.join(NodeOS.tmpdir(), `slp-dl-${SecureRandom.uuidV4Unsafe()}`));
        }
        watch(item, source.getURL());
      });
    };
    const onSession = (session: Session) => attachSession(session);
    app.on("session-created", onSession);
    yield* Effect.addFinalizer(() => Effect.sync(() => app.off("session-created", onSession)));

    const offAgent = onAgentDownloadPlaced(({ item, webContentsId }) => {
      watch(item, webContents.fromId(webContentsId)?.getURL() ?? "");
    });
    yield* Effect.addFinalizer(() => Effect.sync(offAgent));

    const offSave = registerBrokerHandler("saveUrl", async (job: BrokerJob) => {
      const url = typeof job["url"] === "string" ? job["url"] : "";
      const tabId = typeof job["tabId"] === "string" ? job["tabId"] : "";
      const id = tabWebContentsIds.get(tabId);
      const guest = id === undefined ? undefined : webContents.fromId(id);
      if (guest === undefined || originOf(url) === null)
        return { id: job.id, ok: false, reason: "not-found" };
      const intent: DownloadIntent = {
        client: (job["client"] as DownloadIntent["client"]) ?? null,
        project: (job["project"] as DownloadIntent["project"]) ?? null,
        kind: (job["kind"] as DownloadIntent["kind"]) ?? null,
      };
      let timeout: Fiber.Fiber<unknown> | null = null;
      const settled = new Promise<{ ok: boolean; placement: DownloadPlacement | null }>(
        (resolve) => {
          waiters.set(url, { intent, settle: resolve });
          timeout = runFork(
            Effect.sleep(SAVE_TIMEOUT_MS).pipe(
              Effect.andThen(Effect.sync(() => resolve({ ok: false, placement: null }))),
            ),
          );
        },
      );
      guest.downloadURL(url);
      const result = await settled;
      if (timeout !== null) await runPromise(Fiber.interrupt(timeout));
      waiters.delete(url);
      return result.ok
        ? { id: job.id, ok: true, reason: "placed", data: result.placement }
        : { id: job.id, ok: false, reason: "download-failed" };
    });
    yield* Effect.addFinalizer(() => Effect.sync(offSave));

    yield* bridge.register(FILES_AREA, {
      rules: () => Effect.promise(() => rules.list()) as never,
      clients: () =>
        link.get(CLIENTS_ROUTE).pipe(
          Effect.map((body) => {
            const list = (body as { clients?: ReadonlyArray<{ slug?: unknown; name?: unknown }> })
              .clients;
            return (list ?? []).flatMap((entry) =>
              typeof entry.slug === "string"
                ? [
                    {
                      slug: entry.slug,
                      name: typeof entry.name === "string" ? entry.name : entry.slug,
                    },
                  ]
                : [],
            );
          }),
          Effect.mapError(
            () =>
              new AreaHandlerError({
                area: "files",
                method: "clients",
                message: "The server did not answer.",
              }),
          ),
        ) as never,
      reveal: (input) =>
        Effect.try({
          try: () => {
            const within = input.path.startsWith(`${root}${path.sep}`);
            if (!recent.has(input.path) && !within)
              throw new Error("That file is not one Wheelhouse filed.");
            shell.showItemInFolder(input.path);
          },
          catch: (cause) =>
            new AreaHandlerError({
              area: "files",
              method: "reveal",
              message: cause instanceof Error ? cause.message : "Could not show that file.",
            }),
        }),
      moveDownload: (input) =>
        Effect.tryPromise({
          try: async () => {
            const entry = recent.get(input.path);
            if (entry === undefined) throw new Error("That file is no longer in the recent list.");
            const decision = decidePlacement({
              name: entry.name,
              mime: entry.mime,
              origin: entry.origin,
              intent: {
                client: input.intent.client,
                project: input.intent.project,
                kind: input.intent.kind ?? entry.placement.kind,
              },
              rules: [],
              originClient: null,
              flow: null,
              root,
              date: nowIso().slice(0, 10),
              join: path.join,
            });
            const target = await uniquePath(decision.path, exists);
            await moveFile(entry.placement.path, target);
            const placement: DownloadPlacement = {
              ...entry.placement,
              path: target,
              client: decision.client as DownloadPlacement["client"],
              project: decision.project as DownloadPlacement["project"],
              kind: decision.kind,
              reason: "intent",
            };
            recent.delete(input.path);
            remember({ ...entry, placement });
            if (input.teach) {
              const taught = ruleFromMove(
                {
                  file: { name: entry.name, mime: entry.mime, origin: entry.origin },
                  from: {
                    client: entry.placement.client,
                    project: entry.placement.project,
                    kind: entry.placement.kind,
                  },
                  to: input.intent,
                },
                `rule_${SecureRandom.uuidV4Unsafe().replaceAll("-", "").slice(0, 16)}` as DownloadRule["id"],
                nowIso(),
              );
              if (taught !== null) await rules.add(taught);
            }
            return placement;
          },
          catch: (cause) =>
            new AreaHandlerError({
              area: "files",
              method: "moveDownload",
              message: cause instanceof Error ? cause.message : "Could not move that file.",
            }),
        }),
    });
  }),
).pipe(Layer.provideMerge(layerAgentLink));
