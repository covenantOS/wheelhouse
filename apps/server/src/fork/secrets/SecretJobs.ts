/**
 * The in-memory job queue between the server's secret tools and the desktop broker. Jobs live
 * only here and in the desktop's memory: they are never persisted, logged or returned to a tool.
 */
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { encodeFingerprintKey, makeFingerprintKey, type FingerprintKey } from "./fingerprint.ts";
import type { SecretJob, SecretJobResult } from "@t3tools/contracts";
import type { SecretJobInput } from "./jobs.ts";
import { makeSecretRegistry, sharedSecretRegistry, type SecretRegistry } from "./redact.ts";
import { makeSecretTabs, type SecretTabsService } from "./SecretTabs.ts";

export class SecretJobUnavailable extends Schema.TaggedError<SecretJobUnavailable>()(
  "SecretJobUnavailable",
  { reason: Schema.Literals(["desktop-offline", "cancelled"]) },
) {}

const DESKTOP_ONLINE_WINDOW_MS = 90_000;
const POLL_MS = 40;
const STATE_PROBE_TIMEOUT_MS = 2_500;
const CODE_FINGERPRINT_TTL_MS = 10 * 60_000;
const FILL_KINDS: ReadonlySet<string> = new Set(["fill", "fillLogin", "totp", "otpCode"]);

export interface SecretJobsService {
  readonly submit: (
    job: SecretJobInput,
    timeoutMs: number,
  ) => Effect.Effect<SecretJobResult, SecretJobUnavailable>;
  readonly claim: (waitMs: number) => Effect.Effect<ReadonlyArray<SecretJob>>;
  readonly complete: (result: SecretJobResult) => Effect.Effect<boolean>;
  readonly cancelAll: Effect.Effect<void>;
  readonly desktopOnline: Effect.Effect<boolean>;
  readonly tabs: SecretTabsService;
}

export interface SecretJobsDeps {
  readonly registry?: SecretRegistry;
  readonly fingerprintKey?: FingerprintKey;
  readonly now?: () => number;
  readonly probeTimeoutMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export class SecretJobs extends Context.Service<SecretJobs, SecretJobsService>()(
  "t3/fork/secrets/SecretJobs",
) {}

interface Pending {
  readonly job: SecretJob;
  readonly deferred: Deferred.Deferred<SecretJobResult, SecretJobUnavailable>;
  claimed: boolean;
}

const fingerprintsIn = (result: SecretJobResult): ReadonlyArray<string> => {
  const prints = result.detail?.["fingerprints"];
  return Array.isArray(prints) ? prints.filter((print) => typeof print === "string") : [];
};

export const make = (deps: SecretJobsDeps = {}): SecretJobsService => {
  const pending = new Map<string, Pending>();
  let sequence = 0;
  let lastClaimAt = Number.NEGATIVE_INFINITY;
  const registry = deps.registry ?? makeSecretRegistry();
  const fingerprintKey = deps.fingerprintKey ?? makeFingerprintKey();

  const enqueue = Effect.fn("SecretJobs.enqueue")(function* (
    input: SecretJobInput,
    timeoutMs: number,
  ) {
    sequence += 1;
    const id = `sj_${sequence}_${SecureRandom.uuidV4Unsafe().replaceAll("-", "").slice(0, 8)}`;
    const job = (
      FILL_KINDS.has(input._tag)
        ? { ...input, id, fingerprintKey: encodeFingerprintKey(fingerprintKey) }
        : { ...input, id }
    ) as SecretJob;
    const now = yield* Clock.currentTimeMillis;
    if (now - lastClaimAt > DESKTOP_ONLINE_WINDOW_MS && lastClaimAt !== Number.NEGATIVE_INFINITY) {
      return yield* new SecretJobUnavailable({ reason: "desktop-offline" });
    }
    const deferred = yield* Deferred.make<SecretJobResult, SecretJobUnavailable>();
    pending.set(id, { job, deferred, claimed: false });
    return yield* Deferred.await(deferred).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(timeoutMs),
        orElse: () => Effect.fail(new SecretJobUnavailable({ reason: "desktop-offline" })),
      }),
      Effect.ensuring(Effect.sync(() => pending.delete(id))),
    );
  });

  const tabs = makeSecretTabs(
    (tabId) =>
      Effect.runPromise(
        enqueue({ _tag: "secretState", tabId }, deps.probeTimeoutMs ?? STATE_PROBE_TIMEOUT_MS).pipe(
          Effect.map((result) =>
            result.ok && typeof result.detail?.["bearing"] === "boolean"
              ? result.detail["bearing"]
              : null,
          ),
          Effect.orElseSucceed(() => null),
        ),
      ),
    registry,
    deps.now,
    deps.sleep,
  );

  /**
   * A fill marks its tab secret-bearing before the job is queued, so no read can race it, and
   * registers the fingerprints the desktop reports. The tab stays marked unless the desktop
   * proves nothing was inserted; an unanswered job leaves it marked until a probe clears it.
   */
  const submit: SecretJobsService["submit"] = (input, timeoutMs) => {
    if (!FILL_KINDS.has(input._tag) || !("tabId" in input)) return enqueue(input, timeoutMs);
    return Effect.suspend(() => {
      const end = tabs.beginFill(input.tabId);
      const codeLike = input._tag === "totp" || input._tag === "otpCode";
      return enqueue(input, timeoutMs).pipe(
        Effect.tap((result) =>
          Effect.sync(() =>
            registry.addFingerprints(
              fingerprintsIn(result),
              fingerprintKey,
              codeLike ? CODE_FINGERPRINT_TTL_MS : undefined,
            ),
          ),
        ),
        Effect.onExit((exit) =>
          Effect.sync(() =>
            end(!(exit._tag === "Success" && exit.value.detail?.["secretBearing"] === false)),
          ),
        ),
      );
    });
  };

  const claim: SecretJobsService["claim"] = Effect.fn("SecretJobs.claim")(function* (
    waitMs: number,
  ) {
    const deadline = (yield* Clock.currentTimeMillis) + waitMs;
    for (;;) {
      lastClaimAt = yield* Clock.currentTimeMillis;
      const ready = [...pending.values()].filter((entry) => !entry.claimed);
      if (ready.length > 0) {
        for (const entry of ready) entry.claimed = true;
        return ready.map((entry) => entry.job);
      }
      if (lastClaimAt >= deadline) return [];
      yield* Effect.sleep(Duration.millis(POLL_MS));
    }
  });

  const complete: SecretJobsService["complete"] = (result) =>
    Effect.suspend(() => {
      const entry = pending.get(result.id);
      if (entry === undefined || !entry.claimed) return Effect.succeed(false);
      pending.delete(result.id);
      return Deferred.succeed(entry.deferred, result);
    });

  const cancelAll = Effect.suspend(() => {
    const entries = [...pending.values()];
    pending.clear();
    return Effect.forEach(
      entries,
      (entry) => Deferred.fail(entry.deferred, new SecretJobUnavailable({ reason: "cancelled" })),
      { discard: true },
    );
  });

  const desktopOnline = Clock.currentTimeMillis.pipe(
    Effect.map((now) => now - lastClaimAt <= DESKTOP_ONLINE_WINDOW_MS),
  );

  return { submit, claim, complete, cancelAll, desktopOnline, tabs };
};

const shared = make({ registry: sharedSecretRegistry });

/** The process's secret-bearing tab gate, for the page-operation seam in `preview/ServerBrowser.ts`. */
export const sharedSecretTabs: SecretTabsService = shared.tabs;

/** One queue per process: the tools, the desktop poll route and the OTP and form services share it. */
export const layer = Layer.succeed(SecretJobs, SecretJobs.of(shared));
