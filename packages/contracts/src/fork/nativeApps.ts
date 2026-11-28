/**
 * Native Windows apps and vision fallback. A desktop worker
 * drives UI Automation through xa11y; pattern actions never steal focus, input actions take the
 * global input mutex and pause while Will types.
 */
import * as Schema from "effect/Schema";

import { NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { NativeWindowRef } from "./agentIds.ts";
import { defineArea } from "./areas.ts";

export const NativeBounds = Schema.Struct({
  x: Schema.Int,
  y: Schema.Int,
  width: NonNegativeInt,
  height: NonNegativeInt,
});
export type NativeBounds = typeof NativeBounds.Type;

export const NativeWindow = Schema.Struct({
  ref: NativeWindowRef,
  app: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  title: Schema.String.check(Schema.isMaxLength(512)),
  pid: PositiveInt,
  bounds: NativeBounds,
  elevated: Schema.Boolean,
});
export type NativeWindow = typeof NativeWindow.Type;

/** One node of a compacted UIA tree, flattened with a parent link. */
export const NativeNode = Schema.Struct({
  ref: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  parentRef: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  role: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  name: Schema.String.check(Schema.isMaxLength(512)),
  value: Schema.NullOr(Schema.String.check(Schema.isMaxLength(4_096))),
  states: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(32))),
  bounds: Schema.NullOr(NativeBounds),
});
export type NativeNode = typeof NativeNode.Type;

export const NativeSnapshot = Schema.Struct({
  window: NativeWindow,
  nodes: Schema.Array(NativeNode),
  truncated: Schema.Boolean,
});
export type NativeSnapshot = typeof NativeSnapshot.Type;

/** @public */
export const NATIVE_PATTERN_ACTIONS = [
  "press",
  "setValue",
  "toggle",
  "expand",
  "select",
  "focus",
] as const;
/** @public */
export const NATIVE_INPUT_ACTIONS = ["typeText", "click"] as const;
export const NativeActionKind = Schema.Literals([
  ...NATIVE_PATTERN_ACTIONS,
  ...NATIVE_INPUT_ACTIONS,
]);
export type NativeActionKind = typeof NativeActionKind.Type;

export function nativeActionNeedsInputMutex(action: NativeActionKind): boolean {
  return (NATIVE_INPUT_ACTIONS as ReadonlyArray<string>).includes(action);
}

export const NativeActInput = Schema.Struct({
  window: NativeWindowRef,
  ref: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  action: NativeActionKind,
  value: Schema.NullOr(Schema.String.check(Schema.isMaxLength(20_000))),
});
export type NativeActInput = typeof NativeActInput.Type;

export const NativeErrorCode = Schema.Literals([
  "elevated-app",
  "window-gone",
  "node-gone",
  "input-busy",
  "human-active",
  "not-allowed",
  "unsupported-platform",
  "stopped",
]);
export type NativeErrorCode = typeof NativeErrorCode.Type;

export const NativeActResult = Schema.Union([
  Schema.TaggedStruct("Done", {
    value: Schema.NullOr(Schema.String.check(Schema.isMaxLength(4_096))),
  }),
  Schema.TaggedStruct("Refused", {
    code: NativeErrorCode,
    message: Schema.String.check(Schema.isMaxLength(512)),
  }),
]);
export type NativeActResult = typeof NativeActResult.Type;

/** Apps Will lets agents launch (Settings > Agents > Native apps). */
export const NativeLaunchEntry = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  path: TrimmedNonEmptyString.check(Schema.isMaxLength(4_096)),
});
export type NativeLaunchEntry = typeof NativeLaunchEntry.Type;

export const VisionMark = Schema.Struct({
  id: PositiveInt,
  box: NativeBounds,
  source: Schema.Literals(["dom", "ax", "grid"]),
  label: Schema.String.check(Schema.isMaxLength(256)),
});
export type VisionMark = typeof VisionMark.Type;

export const VisionScope = Schema.Union([
  Schema.TaggedStruct("Tab", { tabId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)) }),
  Schema.TaggedStruct("Window", { window: NativeWindowRef }),
  Schema.TaggedStruct("Region", { window: NativeWindowRef, box: NativeBounds }),
]);
export type VisionScope = typeof VisionScope.Type;

export const VisionMarksResult = Schema.Struct({
  scope: VisionScope,
  /** Marks are numbered 1..n per capture; an act names the capture so an old mark never lands. */
  capture: PositiveInt,
  imagePath: TrimmedNonEmptyString.check(Schema.isMaxLength(4_096)),
  marks: Schema.Array(VisionMark),
});
export type VisionMarksResult = typeof VisionMarksResult.Type;

export const VisionActInput = Schema.Struct({
  scope: VisionScope,
  capture: PositiveInt,
  mark: PositiveInt,
  action: Schema.Literals(["click", "doubleClick", "type"]),
  text: Schema.NullOr(Schema.String.check(Schema.isMaxLength(20_000))),
});
export type VisionActInput = typeof VisionActInput.Type;

/** @public */
export const NATIVE_HTTP_PREFIX = "/api/slp-browser/native";

/** @public */
export const NATIVE_AREA = defineArea({
  area: "native",
  methods: {
    windows: { input: Schema.Void, output: Schema.Array(NativeWindow) },
    launchList: { input: Schema.Void, output: Schema.Array(NativeLaunchEntry) },
    updateLaunchList: { input: Schema.Array(NativeLaunchEntry), output: Schema.Void },
    /** Will takes one window back, the same as Take over on its ring chip. */
    release: { input: Schema.Struct({ window: NativeWindowRef }), output: Schema.Void },
    /** Ends every native lease and stops the worker, the same as Stop on a ring chip. */
    stop: { input: Schema.Void, output: Schema.Void },
  },
  events: {
    windowLeaseChanged: Schema.Struct({ window: NativeWindowRef, leased: Schema.Boolean }),
    /** The last native action the host refused, and why. */
    refusal: Schema.Struct({ window: Schema.NullOr(NativeWindowRef), code: NativeErrorCode }),
  },
});
