/**
 * `Vision` captures marks for a tab, a native window or a region and acts on them. It keeps the
 * latest capture per scope and refuses a mark from an older capture, a stale one or an unknown id;
 * the desktop checks again against the live window or page.
 */
import {
  NativeActResult,
  NativeWindow,
  type NativeWindowRef,
  type VisionMark,
  type VisionScope,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import {
  NativeCommandFailed,
  NativeHost,
  type NativeClaimant,
  type NativeHostUnavailable,
} from "../native/NativeHost.ts";
import { VisionMarksWire } from "../native/wire.ts";
import { refused, type RefusedResult } from "../native/results.ts";
import type { ScreenshotOutput, VisionMarksOutput } from "./results.ts";

export class VisionStale extends Schema.TaggedError<VisionStale>()("VisionStale", {
  message: Schema.String,
}) {}

export const CAPTURE_TTL_MS = 5 * 60_000;

const scopeKey = (scope: VisionScope): string => {
  switch (scope._tag) {
    case "Tab":
      return `tab:${scope.tabId}`;
    case "Window":
      return `win:${scope.window}`;
    case "Region":
      return `win:${scope.window}:${scope.box.x},${scope.box.y},${scope.box.width}x${scope.box.height}`;
  }
};

const wireScope = (scope: Exclude<VisionScope, { _tag: "Tab" }>) =>
  scope._tag === "Region" ? { window: scope.window, box: scope.box } : { window: scope.window };

const unreadable = () =>
  new NativeCommandFailed({
    message: "The Windows host sent an answer Wheelhouse could not read.",
  });

const marksSchema = Schema.decodeUnknownEffect(Schema.Union([VisionMarksWire, NativeActResult]));
const actSchema = Schema.decodeUnknownEffect(NativeActResult);
const shotSchema = Schema.decodeUnknownEffect(
  Schema.Union([
    Schema.Struct({
      imagePath: Schema.String,
      window: NativeWindow,
      imageBase64: Schema.optional(Schema.String),
    }),
    NativeActResult,
  ]),
);

const decodeMarks = (input: unknown) => marksSchema(input).pipe(Effect.mapError(unreadable));
const decodeAct = (input: unknown) => actSchema(input).pipe(Effect.mapError(unreadable));
const decodeShot = (input: unknown) => shotSchema(input).pipe(Effect.mapError(unreadable));

interface Capture {
  readonly capture: number;
  readonly marks: ReadonlyArray<VisionMark>;
  readonly at: number;
}

type VisionError = NativeHostUnavailable | NativeCommandFailed;

export class Vision extends Context.Service<
  Vision,
  {
    readonly marks: (
      scope: VisionScope,
    ) => Effect.Effect<VisionMarksOutput | RefusedResult, VisionError>;
    readonly requireMark: (
      scope: VisionScope,
      capture: number,
      id: number,
    ) => Effect.Effect<VisionMark, VisionStale>;
    readonly act: (
      claimant: NativeClaimant,
      input: {
        readonly scope: VisionScope;
        readonly capture: number;
        readonly mark: number;
        readonly action: "click" | "doubleClick" | "type";
        readonly text: string | null;
      },
    ) => Effect.Effect<NativeActResult, VisionError>;
    readonly screenshot: (
      window: NativeWindowRef,
    ) => Effect.Effect<ScreenshotOutput | RefusedResult, VisionError>;
  }
>()("t3/fork/vision/VisionService/Vision") {}

export const layer = Layer.effect(
  Vision,
  Effect.gen(function* () {
    const host = yield* NativeHost;
    const captures = yield* Ref.make(new Map<string, Capture>());

    const marks = Effect.fn("Vision.marks")(function* (scope: VisionScope) {
      const raw = yield* (
        scope._tag === "Tab"
          ? host.dispatch({ op: "tabMarks", tabId: scope.tabId }, { timeoutMs: 30_000 })
          : host.dispatch({ op: "visionMarks", scope: wireScope(scope) }, { timeoutMs: 30_000 })
      ).pipe(Effect.flatMap(decodeMarks));
      if ("_tag" in raw)
        return raw._tag === "Refused"
          ? refused(raw.code, raw.message)
          : refused("window-gone", "The desktop returned no marks.");
      const at = yield* Clock.currentTimeMillis;
      yield* Ref.update(captures, (map) =>
        new Map(map).set(scopeKey(scope), { capture: raw.capture, marks: raw.marks, at }),
      );
      return {
        scope,
        imagePath: raw.imagePath,
        marks: raw.marks,
        capture: raw.capture,
        ...(raw.imageBase64 === undefined ? {} : { imageBase64: raw.imageBase64 }),
      } satisfies VisionMarksOutput;
    });

    const requireMark = Effect.fn("Vision.requireMark")(function* (
      scope: VisionScope,
      capture: number,
      id: number,
    ) {
      const latest = (yield* Ref.get(captures)).get(scopeKey(scope));
      if (latest === undefined)
        return yield* new VisionStale({
          message: "No marks on this scope. Call vision_marks first.",
        });
      if (latest.capture !== capture)
        return yield* new VisionStale({
          message:
            "These marks come from an older capture. Call vision_marks again and use its capture number.",
        });
      const now = yield* Clock.currentTimeMillis;
      if (now - latest.at > CAPTURE_TTL_MS)
        return yield* new VisionStale({
          message: "These marks are stale; call vision_marks again.",
        });
      const mark = latest.marks.find((m) => m.id === id);
      if (mark === undefined)
        return yield* new VisionStale({
          message: `Mark ${id} is not in the latest capture of this scope. Call vision_marks again.`,
        });
      return mark;
    });

    const act = Effect.fn("Vision.act")(function* (
      claimant: NativeClaimant,
      input: {
        readonly scope: VisionScope;
        readonly capture: number;
        readonly mark: number;
        readonly action: "click" | "doubleClick" | "type";
        readonly text: string | null;
      },
    ) {
      const stale = yield* requireMark(input.scope, input.capture, input.mark).pipe(Effect.result);
      if (stale._tag === "Failure")
        return {
          _tag: "Refused",
          code: "node-gone",
          message: stale.failure.message,
        } satisfies NativeActResult;
      const { scope } = input;
      if (scope._tag !== "Tab") {
        const app =
          (yield* host.leases).find((lease) => lease.window === scope.window)?.app ?? "window";
        const claimed = yield* host
          .claimWindow(scope.window, claimant, app, true)
          .pipe(Effect.result);
        if (claimed._tag === "Failure")
          return {
            _tag: "Refused",
            code: claimed.failure.code,
            message: claimed.failure.message,
          } satisfies NativeActResult;
      }
      const raw = yield* (
        scope._tag === "Tab"
          ? host.dispatch(
              {
                op: "tabAct",
                tabId: scope.tabId,
                capture: input.capture,
                mark: input.mark,
                action: input.action,
                text: input.text,
              },
              { timeoutMs: 30_000 },
            )
          : host.dispatch(
              {
                op: "visionAct",
                scope: wireScope(scope),
                capture: input.capture,
                mark: input.mark,
                action: input.action,
                text: input.text,
              },
              { timeoutMs: 30_000 },
            )
      ).pipe(Effect.flatMap(decodeAct));
      if (
        raw._tag === "Refused" &&
        ["elevated-app", "window-gone", "not-allowed"].includes(raw.code) &&
        scope._tag !== "Tab"
      )
        yield* host.releaseWindow(scope.window);
      return raw;
    });

    const screenshot = Effect.fn("Vision.screenshot")(function* (window: NativeWindowRef) {
      const raw = yield* host
        .dispatch({ op: "screenshot", window }, { timeoutMs: 30_000 })
        .pipe(Effect.flatMap(decodeShot));
      if ("_tag" in raw)
        return raw._tag === "Refused"
          ? refused(raw.code, raw.message)
          : refused("window-gone", "The desktop returned no screenshot.");
      return raw;
    });

    return Vision.of({ marks, requireMark, act, screenshot });
  }),
);
