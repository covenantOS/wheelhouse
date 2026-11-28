import { NativeWindow, VisionMark, VisionScope } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { RefusedResult } from "../native/results.ts";

export const VisionMarksOutput = Schema.Struct({
  scope: VisionScope,
  imagePath: Schema.String,
  marks: Schema.Array(VisionMark),
  capture: Schema.Int.annotate({
    description: "Pass this to vision_act with the mark id; marks from older captures are refused.",
  }),
  imageBase64: Schema.optional(Schema.String),
});
export type VisionMarksOutput = typeof VisionMarksOutput.Type;

export const VisionMarksResult = Schema.Union([VisionMarksOutput, RefusedResult]);

export const ScreenshotOutput = Schema.Struct({
  imagePath: Schema.String,
  window: NativeWindow,
  imageBase64: Schema.optional(Schema.String),
});
export type ScreenshotOutput = typeof ScreenshotOutput.Type;

export const ScreenshotResult = Schema.Union([ScreenshotOutput, RefusedResult]);
