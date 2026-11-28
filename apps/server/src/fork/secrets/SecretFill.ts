/**
 * The tool-side logic of a fill by reference, free of MCP and pipeline plumbing so it can be
 * driven by fakes in tests. The phishing guard runs here and again, authoritatively, in the
 * desktop broker that holds the value.
 */
import { BrowserSecretRef, parseSecretRef, type SecretFillResult } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { originsMatchExactly } from "./originGuard.ts";
import type { SecretJobsService } from "./SecretJobs.ts";

const FILL_TIMEOUT_MS = 20_000;

const decodeSecretRef = Schema.decodeUnknownOption(BrowserSecretRef);

const REASONS: ReadonlySet<string> = new Set([
  "filled",
  "origin-mismatch",
  "not-a-secret-field",
  "not-found",
  "stopped",
  "page-moved",
  "denied",
]);

const PAGE_MOVED: ReadonlySet<string> = new Set(["navigated", "focus-changed"]);

export const normalizeFillReason = (reason: string): SecretFillResult["reason"] =>
  (REASONS.has(reason)
    ? reason
    : PAGE_MOVED.has(reason)
      ? "page-moved"
      : "denied") as SecretFillResult["reason"];

export interface FillPorts {
  readonly tabOrigin: Effect.Effect<string | null>;
  readonly focus: (fieldRef: string) => Effect.Effect<boolean>;
  readonly jobs: SecretJobsService;
}

const refused = (reason: SecretFillResult["reason"]): SecretFillResult => ({
  filled: false,
  reason,
});

const guard = Effect.fn("secrets.guard")(function* (ports: FillPorts, secretRef: string) {
  const ref = decodeSecretRef(secretRef);
  if (Option.isNone(ref)) return refused("denied");
  const parsed = parseSecretRef(ref.value);
  if (parsed.kind !== "cred") return refused("denied");
  const origin = yield* ports.tabOrigin;
  if (origin === null) return refused("not-found");
  if (!originsMatchExactly(origin, parsed.origin)) return refused("origin-mismatch");
  return null;
});

export const secretFill = Effect.fn("secrets.secretFill")(function* (
  ports: FillPorts,
  input: { readonly tabId: string; readonly fieldRef: string; readonly secretRef: string },
) {
  const stopped = yield* guard(ports, input.secretRef);
  if (stopped !== null) return stopped;
  const focused = yield* ports.focus(input.fieldRef);
  if (!focused) return refused("not-found");
  const result = yield* ports.jobs
    .submit({ _tag: "fill", tabId: input.tabId, secretRef: input.secretRef }, FILL_TIMEOUT_MS)
    .pipe(Effect.orElseSucceed(() => null));
  if (result === null) return refused("stopped");
  return {
    filled: result.ok,
    reason: result.ok ? "filled" : normalizeFillReason(result.reason),
  } satisfies SecretFillResult;
});

export const fillLogin = Effect.fn("secrets.fillLogin")(function* (
  ports: FillPorts,
  input: { readonly tabId: string; readonly secretRef: string },
) {
  const stopped = yield* guard(ports, input.secretRef);
  if (stopped !== null) return stopped;
  const result = yield* ports.jobs
    .submit({ _tag: "fillLogin", tabId: input.tabId, secretRef: input.secretRef }, FILL_TIMEOUT_MS)
    .pipe(Effect.orElseSucceed(() => null));
  if (result === null) return refused("stopped");
  return {
    filled: result.ok,
    reason: result.ok ? "filled" : normalizeFillReason(result.reason),
  } satisfies SecretFillResult;
});

export const listRefs = Effect.fn("secrets.listRefs")(function* (
  jobs: SecretJobsService,
  origin: string,
) {
  const result = yield* jobs
    .submit({ _tag: "refs", origin }, 10_000)
    .pipe(Effect.orElseSucceed(() => null));
  const detail = result?.detail ?? {};
  const refs = Array.isArray(detail["refs"]) ? (detail["refs"] as string[]) : [];
  return { origin, refs, hasTotp: detail["hasTotp"] === true };
});

/** What the audit row and the ghost preview may carry of a fill: ids and origins, never refs' usernames or values. */
export const secretFillAuditArgs = (
  input: { readonly tabId: string; readonly fieldRef?: string | undefined },
  secretOrigin: string | null,
) => ({
  tabId: input.tabId,
  ...(input.fieldRef === undefined ? {} : { fieldRef: input.fieldRef }),
  secretOrigin,
});
