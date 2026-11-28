import {
  NativeErrorCode,
  NativeSnapshot,
  NativeWindow,
  OrchestratorMcpFailure,
  PreviewAutomationError,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { BrowserToolFailure } from "../browser/agents/errors.ts";

export const NativeFailure = Schema.Union([
  BrowserToolFailure,
  PreviewAutomationError,
  OrchestratorMcpFailure,
]);

export const RefusedResult = Schema.TaggedStruct("Refused", {
  code: NativeErrorCode,
  message: Schema.String.check(Schema.isMaxLength(512)),
});
export type RefusedResult = typeof RefusedResult.Type;

export const SnapshotOutput = Schema.Struct({
  ...NativeSnapshot.fields,
  generation: Schema.Int,
  locale: Schema.optional(Schema.String),
  textByRef: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
export type SnapshotOutput = typeof SnapshotOutput.Type;

export const SnapshotResult = Schema.Union([SnapshotOutput, RefusedResult]);
export const LaunchResult = Schema.Union([Schema.Struct({ window: NativeWindow }), RefusedResult]);
export const ReleaseResult = Schema.Struct({ released: Schema.Boolean });

export const refused = (code: RefusedResult["code"], message: string): RefusedResult => ({
  _tag: "Refused",
  code,
  message,
});
