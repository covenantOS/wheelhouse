/**
 * The wave 2 area bridge: one IPC invoke channel and one event channel shared by every wave 2
 * lane, so a lane adds renderer to main calls by declaring an `AreaSpec` in its own contract file
 * instead of editing `browserChannels.ts` or the preload. Main decodes `input` with the method's
 * schema and encodes the output; the preload forwards opaque payloads.
 */
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "../baseSchemas.ts";

export const WHEELHOUSE_AREA_CONTRACT_VERSION = 1;
export const WHEELHOUSE_AREA_INVOKE_CHANNEL = "slp-browser:area-invoke";
export const WHEELHOUSE_AREA_EVENT_CHANNEL = "slp-browser:area-event";

/** @public */
export const WHEELHOUSE_AREAS = [
  "approvals",
  "human",
  "runs",
  "secrets",
  "files",
  "siteTools",
  "perception",
  "native",
  "mission",
  "fabric",
  "sync",
  "history",
  "boosts",
  "tidy",
  "warmup",
  "ghost",
  "recorder",
  "prefs",
  "forms",
  "keystone",
] as const;
export const WheelhouseArea = Schema.Literals(WHEELHOUSE_AREAS);
export type WheelhouseArea = typeof WheelhouseArea.Type;

const AreaMemberName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z][A-Za-z0-9]*$/),
);

export const AreaInvokeRequest = Schema.Struct({
  area: WheelhouseArea,
  method: AreaMemberName,
  input: Schema.Unknown,
});
export type AreaInvokeRequest = typeof AreaInvokeRequest.Type;

export const AreaEventMessage = Schema.Struct({
  area: WheelhouseArea,
  event: AreaMemberName,
  payload: Schema.Unknown,
});
export type AreaEventMessage = typeof AreaEventMessage.Type;

export interface AreaMethodSpec<I extends Schema.Top, O extends Schema.Top> {
  readonly input: I;
  readonly output: O;
}

export interface AreaSpec<
  A extends WheelhouseArea,
  M extends Record<string, AreaMethodSpec<Schema.Top, Schema.Top>>,
  E extends Record<string, Schema.Top>,
> {
  readonly area: A;
  readonly methods: M;
  readonly events: E;
}

export const defineArea = <
  const A extends WheelhouseArea,
  M extends Record<string, AreaMethodSpec<Schema.Top, Schema.Top>>,
  E extends Record<string, Schema.Top>,
>(
  spec: AreaSpec<A, M, E>,
): AreaSpec<A, M, E> => spec;

/** Renderer view of the area bridge; `invoke` resolves with the encoded output. */
export interface WheelhouseAreaBridge {
  readonly contractVersion: typeof WHEELHOUSE_AREA_CONTRACT_VERSION;
  readonly invoke: (area: WheelhouseArea, method: string, input?: unknown) => Promise<unknown>;
  readonly on: (
    area: WheelhouseArea,
    event: string,
    listener: (payload: unknown) => void,
  ) => () => void;
}

declare module "../ipc.ts" {
  interface DesktopBridge {
    readonly wheelhouseAreas?: WheelhouseAreaBridge;
  }
}
