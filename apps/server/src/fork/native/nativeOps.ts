/**
 * What a native call does once approved: dispatch to the desktop, decode what came back, keep the
 * snapshot refs the stale-ref check needs, and claim the window lease. Shared by the direct tools
 * and the plan executor so both refuse the same way.
 */
import {
  NativeActResult,
  NativeActionKind,
  NativeWindow,
  type NativeWindowRef,
  nativeActionNeedsInputMutex,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  NativeCommandFailed,
  NativeHost,
  type NativeClaimant,
  type NativeHostUnavailable,
} from "./NativeHost.ts";
import { type RefusedResult, SnapshotOutput, refused } from "./results.ts";
import type { NativeTransactionTerms } from "./classify.ts";

const unreadable = () =>
  new NativeCommandFailed({
    message: "The Windows host sent an answer Wheelhouse could not read.",
  });

const windowsSchema = Schema.decodeUnknownEffect(Schema.Array(NativeWindow));
const snapshotSchema = Schema.decodeUnknownEffect(Schema.Union([SnapshotOutput, NativeActResult]));
const actSchema = Schema.decodeUnknownEffect(NativeActResult);
const launchSchema = Schema.decodeUnknownEffect(
  Schema.Union([Schema.Struct({ window: NativeWindow }), NativeActResult]),
);

const decodeWindows = (input: unknown) => windowsSchema(input).pipe(Effect.mapError(unreadable));
const decodeSnapshot = (input: unknown) => snapshotSchema(input).pipe(Effect.mapError(unreadable));
const decodeAct = (input: unknown) => actSchema(input).pipe(Effect.mapError(unreadable));
const decodeLaunch = (input: unknown) => launchSchema(input).pipe(Effect.mapError(unreadable));

export type NativeOpError = NativeHostUnavailable | NativeCommandFailed;

const toRefused = (result: NativeActResult): RefusedResult | null =>
  result._tag === "Refused" ? refused(result.code, result.message) : null;

export const listWindows = Effect.fn("nativeOps.listWindows")(function* () {
  const host = yield* NativeHost;
  return yield* host.dispatch({ op: "windows" }).pipe(Effect.flatMap(decodeWindows));
});

export const snapshotWindow = Effect.fn("nativeOps.snapshotWindow")(function* (
  window: NativeWindowRef,
) {
  const host = yield* NativeHost;
  const result = yield* host
    .dispatch({ op: "snapshot", window })
    .pipe(Effect.flatMap(decodeSnapshot));
  if ("nodes" in result) {
    yield* host.noteSnapshot(
      window,
      result.generation,
      result.nodes.map((node) => ({
        ref: node.ref,
        parentRef: node.parentRef,
        role: node.role,
        name: node.name,
        value: node.value,
        bounds: node.bounds,
      })),
      {
        app: result.window.app,
        title: result.window.title,
        ...(result.locale === undefined ? {} : { locale: result.locale }),
        ...(result.textByRef === undefined ? {} : { textByRef: result.textByRef }),
      },
    );
    const { textByRef: _dialogText, ...visible } = result;
    return visible;
  }
  return toRefused(result) ?? refused("window-gone", "The window did not answer.");
});

export interface NativeActRequest {
  readonly window: NativeWindowRef;
  readonly ref: string;
  readonly action: NativeActionKind;
  readonly value: string | null;
  readonly moneyApproval?: {
    readonly actionId: string;
    readonly terms: NativeTransactionTerms;
  };
}

const RELEASE_ON: ReadonlySet<string> = new Set(["elevated-app", "window-gone", "not-allowed"]);

export const actOnNode = Effect.fn("nativeOps.actOnNode")(function* (
  claimant: NativeClaimant,
  request: NativeActRequest,
) {
  const host = yield* NativeHost;
  const known = yield* host.nodeOf(request.window, request.ref);
  if (known === null)
    return {
      _tag: "Refused",
      code: "node-gone",
      message: `${request.ref} is not from the latest snapshot of that window. Call native_snapshot again.`,
    } satisfies NativeActResult;
  const app =
    (yield* host.leases).find((lease) => lease.window === request.window)?.app ?? "window";
  const claimed = yield* host
    .claimWindow(request.window, claimant, app, nativeActionNeedsInputMutex(request.action))
    .pipe(Effect.result);
  if (claimed._tag === "Failure")
    return {
      _tag: "Refused",
      code: claimed.failure.code,
      message: claimed.failure.message,
    } satisfies NativeActResult;
  const result = yield* host
    .dispatch({
      op: "act",
      input: {
        window: request.window,
        ref: request.ref,
        action: request.action,
        value: request.value,
      },
      generation: known.gen,
      ...(request.moneyApproval === undefined
        ? {}
        : {
            moneyApproval: {
              actionId: request.moneyApproval.actionId,
              window: request.window,
              ref: request.ref,
              action: request.action,
              terms: request.moneyApproval.terms,
            },
          }),
    })
    .pipe(Effect.flatMap(decodeAct));
  if (result._tag === "Refused" && RELEASE_ON.has(result.code))
    yield* host.releaseWindow(request.window);
  return result;
});

export const readNodeValue = Effect.fn("nativeOps.readNodeValue")(function* (
  window: NativeWindowRef,
  ref: string,
) {
  const host = yield* NativeHost;
  const known = yield* host.nodeOf(window, ref);
  if (known === null) return null;
  const result = yield* host
    .dispatch({ op: "read", window, ref, generation: known.gen })
    .pipe(Effect.flatMap(decodeAct));
  return result._tag === "Done" ? result.value : null;
});

export const launchApp = Effect.fn("nativeOps.launchApp")(function* (query: string) {
  const host = yield* NativeHost;
  const result = yield* host
    .dispatch({ op: "launch", query }, { timeoutMs: 30_000 })
    .pipe(Effect.flatMap(decodeLaunch));
  if ("window" in result) return { window: result.window };
  return toRefused(result) ?? refused("window-gone", "The app did not open a window.");
});
