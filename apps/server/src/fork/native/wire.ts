/**
 * The native wire: the Windows desktop long-polls `/commands`, runs
 * each command in its UIA worker and posts the outcome to `/commands/result`; `/report` carries
 * its own pushes (human input, chip clicks, window closed).
 */
import * as Schema from "effect/Schema";

import {
  NATIVE_HTTP_PREFIX,
  NativeActInput,
  NativeActResult,
  NativeActionKind,
  NativeBounds,
  NativeWindowRef,
  VisionMark,
} from "@t3tools/contracts";

export const NATIVE_ROUTES = {
  commands: `${NATIVE_HTTP_PREFIX}/commands`,
  result: `${NATIVE_HTTP_PREFIX}/commands/result`,
  report: `${NATIVE_HTTP_PREFIX}/report`,
} as const;

export const NATIVE_COMMAND_WAIT_CAP_MS = 30_000;
export const NATIVE_COMMAND_TIMEOUT_MS = 45_000;

const NativeWindowScope = Schema.Struct({ window: NativeWindowRef });
const NativeRegionScope = Schema.Struct({
  window: NativeWindowRef,
  box: NativeBounds,
});
const NativeVisionScope = Schema.Union([NativeWindowScope, NativeRegionScope]);

const windowRef = Schema.Struct({ window: NativeWindowRef });
const tabRef = Schema.Struct({ tabId: Schema.String });
const moneyApproval = Schema.Struct({
  actionId: Schema.String,
  window: NativeWindowRef,
  ref: Schema.String,
  action: NativeActionKind,
  terms: Schema.Struct({
    hash: Schema.String,
    amounts: Schema.Array(Schema.String),
    payee: Schema.NullOr(Schema.String),
    orderId: Schema.NullOr(Schema.String),
    locale: Schema.String,
    raw: Schema.String,
  }),
});

export const NativeCommandPayload = Schema.Union([
  Schema.Struct({ op: Schema.Literal("windows") }),
  Schema.Struct({ op: Schema.Literal("snapshot"), ...windowRef.fields }),
  Schema.Struct({
    op: Schema.Literal("act"),
    input: NativeActInput,
    /**
     * The snapshot generation `ref` was minted in. The worker refuses with `node-gone` when the
     * window's tree has since been re-snapshotted.
     */
    generation: Schema.Int,
    moneyApproval: Schema.optional(moneyApproval),
  }),
  /**
   * `read` re-reads one node's value/states against the generation it came from, the
   * postcondition check for plan steps (`NativeValue`).
   */
  Schema.Struct({
    op: Schema.Literal("read"),
    ...windowRef.fields,
    ref: Schema.String,
    generation: Schema.Int,
  }),
  /**
   * `query` is an allowlist entry id, label or path; the desktop resolves it against its own
   * allowlist and refuses with `not-allowed` when nothing matches.
   */
  Schema.Struct({ op: Schema.Literal("launch"), query: Schema.String }),
  Schema.Struct({ op: Schema.Literal("screenshot"), ...windowRef.fields }),
  Schema.Struct({
    op: Schema.Literal("visionMarks"),
    scope: NativeVisionScope,
  }),
  Schema.Struct({
    op: Schema.Literal("visionAct"),
    scope: NativeVisionScope,
    capture: Schema.Int,
    mark: Schema.Int,
    action: Schema.Literals(["click", "doubleClick", "type"]),
    text: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({ op: Schema.Literal("tabMarks"), ...tabRef.fields }),
  Schema.Struct({
    op: Schema.Literal("tabAct"),
    ...tabRef.fields,
    capture: Schema.Int,
    mark: Schema.Int,
    action: Schema.Literals(["click", "doubleClick", "type"]),
    text: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({ op: Schema.Literal("release"), ...windowRef.fields }),
  Schema.Struct({ op: Schema.Literal("stop") }),
]);
export type NativeCommandPayload = typeof NativeCommandPayload.Type;

export const NativeCommand = Schema.Struct({
  id: Schema.String,
  payload: NativeCommandPayload,
});
export type NativeCommand = typeof NativeCommand.Type;

/** `windows`/`snapshot`/`screenshot`/`visionMarks` results ride inside `result` as decoded. */
export const NativeCommandResult = Schema.Struct({
  id: Schema.String,
  ok: Schema.Boolean,
  /** Decoded per op; `act` results are always a NativeActResult (refusals are values). */
  result: Schema.optional(Schema.Unknown),
  /** Wire-level failures: worker crash, timeout, host stopping. */
  error: Schema.optional(Schema.String),
  refused: Schema.optional(NativeActResult),
});
export type NativeCommandResult = typeof NativeCommandResult.Type;

export const NativeReport = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("input") }),
  Schema.Struct({ kind: Schema.Literal("resume") }),
  Schema.Struct({ kind: Schema.Literal("lease-takeover"), ...windowRef.fields }),
  Schema.Struct({ kind: Schema.Literal("lease-handback"), ...windowRef.fields }),
  Schema.Struct({ kind: Schema.Literal("lease-stop"), ...windowRef.fields }),
  Schema.Struct({ kind: Schema.Literal("window-closed"), ...windowRef.fields }),
  Schema.Struct({
    kind: Schema.Literal("hello"),
    host: Schema.String,
    platform: Schema.String,
  }),
]);
export type NativeReport = typeof NativeReport.Type;

export const VisionMarksWire = Schema.Struct({
  imagePath: Schema.String,
  marks: Schema.Array(VisionMark),
  /** Counts up per capture on the desktop; `vision_act` must name the capture its mark came from. */
  capture: Schema.Int,
  imageBase64: Schema.optional(Schema.String),
});
export type VisionMarksWire = typeof VisionMarksWire.Type;
