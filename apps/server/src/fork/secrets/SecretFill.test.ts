import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import {
  fillLogin,
  listRefs,
  normalizeFillReason,
  secretFill,
  type FillPorts,
} from "./SecretFill.ts";
import { make as makeJobs, type SecretJobsService } from "./SecretJobs.ts";
import type { SecretJob } from "@t3tools/contracts";

const REF = "cred:https://app.acme.test#will@acme.test";

const answering = (
  jobs: SecretJobsService,
  reply: (job: SecretJob) => {
    ok: boolean;
    reason: string;
    detail?: Record<string, string | boolean | string[]>;
  },
) =>
  Effect.gen(function* () {
    const seen: SecretJob[] = [];
    const fiber = yield* Effect.forkChild(
      Effect.forever(
        Effect.gen(function* () {
          for (const job of yield* jobs.claim(20)) {
            seen.push(job);
            yield* jobs.complete({ id: job.id, ...reply(job) });
          }
        }),
      ),
    );
    return { seen, stop: Fiber.interrupt(fiber) };
  });

const ports = (jobs: SecretJobsService, tabOrigin: string | null, focus = true): FillPorts => ({
  tabOrigin: Effect.succeed(tabOrigin),
  focus: () => Effect.succeed(focus),
  jobs,
});

it.live("fills a focused field by reference and returns no value", () =>
  Effect.gen(function* () {
    const jobs = makeJobs();
    const desktop = yield* answering(jobs, () => ({ ok: true, reason: "filled" }));
    const result = yield* secretFill(ports(jobs, "https://app.acme.test"), {
      tabId: "tab_1",
      fieldRef: "e12",
      secretRef: REF,
    });
    yield* desktop.stop;
    expect(result).toEqual({ filled: true, reason: "filled" });
    expect(desktop.seen).toEqual([
      expect.objectContaining({ _tag: "fill", tabId: "tab_1", secretRef: REF }),
    ]);
  }),
);

it.live("refuses a cross-origin page before the desktop is asked", () =>
  Effect.gen(function* () {
    const jobs = makeJobs();
    const desktop = yield* answering(jobs, () => ({ ok: true, reason: "filled" }));
    for (const origin of [
      "https://evil.test",
      "https://app.acme.test.evil.test",
      "https://acme.test",
      "http://app.acme.test",
    ]) {
      const result = yield* secretFill(ports(jobs, origin), {
        tabId: "tab_1",
        fieldRef: "e12",
        secretRef: REF,
      });
      expect(result).toEqual({ filled: false, reason: "origin-mismatch" });
    }
    const login = yield* fillLogin(ports(jobs, "https://evil.test"), {
      tabId: "tab_1",
      secretRef: REF,
    });
    yield* desktop.stop;
    expect(login).toEqual({ filled: false, reason: "origin-mismatch" });
    expect(desktop.seen).toHaveLength(0);
  }),
);

it.live("refuses totp references and dead field refs", () =>
  Effect.gen(function* () {
    const jobs = makeJobs();
    const totp = yield* secretFill(ports(jobs, "https://app.acme.test"), {
      tabId: "tab_1",
      fieldRef: "e1",
      secretRef: "totp:https://app.acme.test#will",
    });
    expect(totp).toEqual({ filled: false, reason: "denied" });
    const dead = yield* secretFill(ports(jobs, "https://app.acme.test", false), {
      tabId: "tab_1",
      fieldRef: "e1",
      secretRef: REF,
    });
    expect(dead).toEqual({ filled: false, reason: "not-found" });
  }),
);

it.live("passes the desktop's refusal reason through and normalizes unknown ones", () =>
  Effect.gen(function* () {
    const jobs = makeJobs();
    const desktop = yield* answering(jobs, () => ({ ok: false, reason: "not-a-secret-field" }));
    const result = yield* fillLogin(ports(jobs, "https://app.acme.test"), {
      tabId: "tab_1",
      secretRef: REF,
    });
    yield* desktop.stop;
    expect(result).toEqual({ filled: false, reason: "not-a-secret-field" });
    expect(normalizeFillReason("weird")).toBe("denied");
  }),
);

it.live("lists references for an origin", () =>
  Effect.gen(function* () {
    const jobs = makeJobs();
    const desktop = yield* answering(jobs, () => ({
      ok: true,
      reason: "done",
      detail: { refs: [REF], hasTotp: true },
    }));
    const result = yield* listRefs(jobs, "https://app.acme.test");
    yield* desktop.stop;
    expect(result).toEqual({ origin: "https://app.acme.test", refs: [REF], hasTotp: true });
  }),
);

it.live("cancelAll fails pending jobs", () =>
  Effect.gen(function* () {
    const jobs = makeJobs();
    const pending = yield* Effect.forkChild(
      jobs.submit({ _tag: "refs", origin: "https://app.acme.test" }, 5_000).pipe(Effect.flip),
    );
    yield* jobs.claim(5_000);
    yield* jobs.cancelAll;
    const error = yield* Fiber.join(pending);
    expect(error.reason).toBe("cancelled");
  }),
);
