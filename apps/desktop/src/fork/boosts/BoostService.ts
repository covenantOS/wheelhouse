// @effect-diagnostics globalDate:off - a boost records when it was written.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { Boost, BoostId, BrowserOrigin as BrowserOriginSchema } from "@t3tools/contracts";

type BrowserOrigin = typeof BrowserOriginSchema.Type;

import {
  applyInjection,
  planForAllOrigins,
  planInjection,
  type BoostSend,
} from "./BoostInjector.ts";
import type { BoostStore } from "./BoostStore.ts";

export class BoostError extends Schema.TaggedError<BoostError>()("BoostError", {
  operation: Schema.String,
  message: Schema.String,
}) {}

export interface BoostWriteRequest {
  readonly id: BoostId;
  readonly origin: BrowserOrigin;
  readonly name: string;
  readonly css: string | null;
  readonly js: string | null;
  readonly author: Boost["author"];
}

const MAX_SOURCE_CHARS = 200_000;

const validate = (request: BoostWriteRequest): void => {
  if (request.css === null && request.js === null) {
    throw new BoostError({ operation: "write", message: "A boost needs CSS or JS." });
  }
  for (const source of [request.css, request.js]) {
    if (source !== null && source.length > MAX_SOURCE_CHARS) {
      throw new BoostError({
        operation: "write",
        message: "A boost is limited to 200k characters.",
      });
    }
  }
  if (!/^https?:\/\/[^/]+$/.test(request.origin)) {
    throw new BoostError({
      operation: "write",
      message: "A boost is scoped to one origin, such as https://example.com.",
    });
  }
};

/**
 * Agent-written Boosts. A boost is stored per origin, injected into
 * every tab of that origin, and toggled from the site menu. Writing one from an agent goes through
 * the same store as Will's own, so it survives a restart and syncs like any other record.
 */
export class BoostService {
  private readonly sends = new Map<number, BoostSend>();
  private readonly origins = new Map<number, string>();
  private readonly store: BoostStore;
  private readonly now: () => string;

  constructor(store: BoostStore, now: () => string = () => new Date().toISOString()) {
    this.store = store;
    this.now = now;
  }

  list(origin: BrowserOrigin): ReadonlyArray<Boost> {
    return this.store.list(origin);
  }

  listAll(): ReadonlyArray<Boost> {
    return this.store.list();
  }

  write(request: BoostWriteRequest): Effect.Effect<Boost, BoostError> {
    const self = this;
    return Effect.gen(function* () {
      yield* Effect.try({ try: () => validate(request), catch: (cause) => cause as BoostError });
      const boost = yield* Effect.try({
        try: () =>
          self.store.write({
            id: request.id,
            origin: request.origin,
            name: request.name,
            css: request.css,
            js: request.js,
            author: request.author,
            updatedAt: self.now(),
          }),
        catch: (cause) => new BoostError({ operation: "write", message: String(cause) }),
      });
      yield* self.reinject(request.origin);
      return boost;
    }).pipe(Effect.withSpan("BoostService.write"));
  }

  setEnabled(id: BoostId, enabled: boolean): Effect.Effect<void, BoostError> {
    const self = this;
    return Effect.gen(function* () {
      const boost = self.store.get(id);
      if (boost === null) {
        return yield* new BoostError({ operation: "setEnabled", message: "No such boost." });
      }
      yield* Effect.try({
        try: () => self.store.setEnabled(id, enabled, self.now()),
        catch: (cause) => new BoostError({ operation: "setEnabled", message: String(cause) }),
      });
      yield* self.reinject(boost.origin);
    }).pipe(Effect.withSpan("BoostService.setEnabled"));
  }

  remove(id: BoostId): Effect.Effect<void, BoostError> {
    const self = this;
    return Effect.gen(function* () {
      const boost = self.store.get(id);
      if (boost === null) return;
      yield* Effect.try({
        try: () => self.store.remove(id),
        catch: (cause) => new BoostError({ operation: "remove", message: String(cause) }),
      });
      yield* self.reinject(boost.origin);
    }).pipe(Effect.withSpan("BoostService.remove"));
  }

  /** A tab attached: register every origin's boosts for its future documents. */
  attach(webContentsId: number, send: BoostSend): Effect.Effect<void> {
    const self = this;
    return Effect.gen(function* () {
      self.sends.set(webContentsId, send);
      const scripts = planForAllOrigins(self.store.list());
      for (const script of scripts) {
        yield* Effect.promise(() =>
          send("Page.addScriptToEvaluateOnNewDocument", {
            source: script.source,
            ...(script.worldName === undefined ? {} : { worldName: script.worldName }),
          }).catch(() => undefined),
        );
      }
    }).pipe(Effect.withSpan("BoostService.attach"));
  }

  detach(webContentsId: number): void {
    this.sends.delete(webContentsId);
    this.origins.delete(webContentsId);
  }

  /** A main-frame navigation: remember the origin and apply the boosts to the loaded document. */
  navigated(webContentsId: number, url: string): Effect.Effect<void> {
    const self = this;
    return Effect.gen(function* () {
      const origin = originOf(url);
      if (origin === null) return;
      self.origins.set(webContentsId, origin);
      yield* self.applyTo(webContentsId, origin);
    }).pipe(Effect.withSpan("BoostService.navigated"));
  }

  /** Re-applies one origin's boosts to every live tab of that origin (after a write or a toggle). */
  reinject(origin: BrowserOrigin): Effect.Effect<void> {
    const self = this;
    return Effect.gen(function* () {
      for (const [webContentsId, current] of self.origins) {
        if (current !== origin) continue;
        yield* self.applyTo(webContentsId, origin);
      }
    }).pipe(Effect.withSpan("BoostService.reinject"));
  }

  private applyTo(webContentsId: number, origin: BrowserOrigin): Effect.Effect<void> {
    const self = this;
    return Effect.gen(function* () {
      const send = self.sends.get(webContentsId);
      if (send === undefined) return;
      const plan = planInjection(self.store.enabledFor(origin));
      yield* Effect.promise(() => applyInjection(send, plan).catch(() => undefined));
    }).pipe(Effect.withSpan("BoostService.applyTo"));
  }
}

export const originOf = (url: string): BrowserOrigin | null => {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.origin as BrowserOrigin;
  } catch {
    return null;
  }
};
