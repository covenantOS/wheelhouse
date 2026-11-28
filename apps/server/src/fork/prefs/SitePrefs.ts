import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { JsonValue } from "@t3tools/contracts";

import { areaDatabasePath } from "../areaDatabase.ts";
import { openPrefsStore, type PrefSource, type PrefsStore, type SitePref } from "./PrefsStore.ts";

export interface SitePrefsService {
  readonly read: (origin: string) => Effect.Effect<ReadonlyArray<SitePref>>;
  readonly set: (
    origin: string,
    key: string,
    value: JsonValue,
    source?: PrefSource,
  ) => Effect.Effect<void>;
  readonly remove: (origin: string, key: string) => Effect.Effect<void>;
  readonly learn: (
    origin: string,
    key: string,
    value: JsonValue,
  ) => Effect.Effect<{ readonly count: number; readonly promoted: boolean }>;
  readonly origins: Effect.Effect<ReadonlyArray<string>>;
}

export class SitePrefs extends Context.Service<SitePrefs, SitePrefsService>()(
  "t3/fork/prefs/SitePrefs",
) {}

const nowIso = Effect.map(Clock.currentTimeMillis, (ms) =>
  DateTime.formatIso(DateTime.makeUnsafe(ms)),
);

const makeSitePrefs = (store: PrefsStore): SitePrefsService => ({
  read: (origin) => store.read(origin).pipe(Effect.orElseSucceed(() => [])),
  set: (origin, key, value, source = "will") =>
    Effect.flatMap(nowIso, (at) => store.set(origin, key, value, source, at)).pipe(Effect.orDie),
  remove: (origin, key) => store.remove(origin, key).pipe(Effect.orDie),
  learn: (origin, key, value) =>
    Effect.flatMap(nowIso, (at) => store.learn(origin, key, value, at)).pipe(Effect.orDie),
  origins: store.origins().pipe(Effect.orElseSucceed(() => [])),
});

export const layer = Layer.effect(
  SitePrefs,
  Effect.gen(function* () {
    return SitePrefs.of(makeSitePrefs(yield* openPrefsStore(yield* areaDatabasePath("prefs"))));
  }),
);
