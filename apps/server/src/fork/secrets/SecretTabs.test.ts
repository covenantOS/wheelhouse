import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { PAGE_EXTRACT_SOURCE } from "../perception/pageScript.ts";
import { fingerprintsOf, type FingerprintKey } from "./fingerprint.ts";
import type { SecretJob } from "@t3tools/contracts";
import { REDACTED, makeSecretRegistry } from "./redact.ts";
import { make as makeJobs, type SecretJobsService } from "./SecretJobs.ts";
import { isSecretTabRefusal } from "./SecretTabs.ts";

const PASSWORD = "Tr0ub4dor&3-horse";
const TAB = "tab_secret";

const keyOf = (job: SecretJob): FingerprintKey => {
  const [a, b] = String((job as { fingerprintKey?: string }).fingerprintKey ?? "").split(".");
  return { a: Number(a), b: Number(b) };
};

interface Desktop {
  bearing: boolean | "silent";
  readonly seen: SecretJob[];
}

const desktopFor = (jobs: SecretJobsService, desktop: Desktop) =>
  Effect.forkChild(
    Effect.forever(
      Effect.gen(function* () {
        for (const job of yield* jobs.claim(20)) {
          desktop.seen.push(job);
          if (job._tag === "secretState") {
            if (desktop.bearing === "silent") continue;
            yield* jobs.complete({
              id: job.id,
              ok: true,
              reason: "done",
              detail: { bearing: desktop.bearing },
            });
          } else {
            yield* jobs.complete({
              id: job.id,
              ok: true,
              reason: "filled",
              detail: {
                fingerprints: [...fingerprintsOf(PASSWORD, keyOf(job))],
                secretBearing: true,
              },
            });
          }
        }
      }),
    ),
  );

const fill = (jobs: SecretJobsService) =>
  jobs.submit({ _tag: "fill", tabId: TAB, secretRef: "cred:https://acme.test#will" }, 5_000);

const attempt = (
  jobs: SecretJobsService,
  operation: string,
  input: unknown,
  result: unknown = { value: "ok" },
) =>
  Effect.promise(() => {
    let ran = false;
    return jobs.tabs
      .run(TAB, operation, input, async () => {
        ran = true;
        return result;
      })
      .then(
        (value) => ({ refused: null as string | null, ran, value }),
        (cause: unknown) => ({
          refused: isSecretTabRefusal(cause) ? cause.message : `other: ${String(cause)}`,
          ran,
          value: null as unknown,
        }),
      );
  });

it.live("refuses direct, encoded and split value reads after a fill, whatever the script", () =>
  Effect.gen(function* () {
    const jobs = makeJobs({ registry: makeSecretRegistry() });
    const desktop: Desktop = { bearing: true, seen: [] };
    const fiber = yield* desktopFor(jobs, desktop);
    yield* fill(jobs);
    for (const expression of [
      `document.querySelector('input[type=password]').value`,
      `btoa(document.querySelector('input[type=password]').value)`,
      `[...document.querySelector('input[type=password]').value].map((c) => c.charCodeAt(0))`,
      `document.querySelector('input[type=password]').value.slice(0, 3)`,
      `document.querySelector('input[type=password]').value.slice(3)`,
      `navigator.clipboard.readText()`,
      `document.querySelector('[autocomplete=one-time-code]').value`,
    ]) {
      const outcome = yield* attempt(jobs, "evaluate", { expression });
      expect(outcome.refused).toMatch(/Page scripts and raw reads are off/);
      expect(outcome.ran).toBe(false);
    }
    yield* Fiber.interrupt(fiber);
  }),
);

it.live("refuses clipboard chords, drags and value-testing selectors; allows plain driving", () =>
  Effect.gen(function* () {
    const jobs = makeJobs({ registry: makeSecretRegistry() });
    const fiber = yield* desktopFor(jobs, { bearing: true, seen: [] });
    yield* fill(jobs);
    for (const [operation, input] of [
      ["press", { key: "Control+c" }],
      ["press", { key: "a", modifiers: ["Meta"] }],
      ["press", { key: "Copy" }],
      ["drag", { from: "aria-ref=e3", to: "aria-ref=e9" }],
      ["waitFor", { selector: 'input[value^="T"]' }],
      ["click", { locator: 'internal:attr=[value="Tr0"]' }],
      ["recordingStart", {}],
    ] as const) {
      const outcome = yield* attempt(jobs, operation, input);
      expect({ operation, refused: outcome.refused !== null, ran: outcome.ran }).toEqual({
        operation,
        refused: true,
        ran: false,
      });
    }
    for (const [operation, input] of [
      ["press", { key: "Enter" }],
      ["click", { locator: "aria-ref=e14" }],
      ["status", {}],
      ["navigate", { url: "https://acme.test/home" }],
    ] as const) {
      const outcome = yield* attempt(jobs, operation, input);
      expect({ operation, refused: outcome.refused }).toEqual({ operation, refused: null });
    }
    yield* Fiber.interrupt(fiber);
  }),
);

it.live(
  "page_map's own reads after a fill: its extract script is refused and its snapshot is scrubbed",
  () =>
    Effect.gen(function* () {
      const jobs = makeJobs({ registry: makeSecretRegistry() });
      const fiber = yield* desktopFor(jobs, { bearing: true, seen: [] });
      yield* fill(jobs);
      const extract = yield* attempt(jobs, "evaluate", {
        expression: `(${PAGE_EXTRACT_SOURCE})()`,
        returnByValue: true,
      });
      expect(extract.ran).toBe(false);
      const encoded = Buffer.from(PASSWORD).toString("base64");
      const snapshot = yield* attempt(
        jobs,
        "snapshot",
        { pixelsRequired: false },
        {
          accessibilityTree: `- textbox "Password": ${PASSWORD}\n- text: ${encoded}`,
          visibleText: `shown ${PASSWORD}`,
          interactiveElements: [{ role: "textbox", name: "Password", value: PASSWORD }],
          screenshot: { data: "iVBORw0KGgo=", width: 1, height: 1 },
        },
      );
      const text = JSON.stringify(snapshot.value);
      expect(text).not.toContain(PASSWORD);
      expect(text).not.toContain(encoded);
      expect(text).toContain(REDACTED);
      expect(text).toContain("iVBORw0KGgo=");
      yield* Fiber.interrupt(fiber);
    }),
);

it.live("a read racing a fill is refused before the desktop answers the fill", () =>
  Effect.gen(function* () {
    const jobs = makeJobs({ registry: makeSecretRegistry() });
    const fillFiber = yield* fill(jobs).pipe(Effect.forkChild({ startImmediately: true }));
    expect(jobs.tabs.isMarked(TAB)).toBe(true);
    const outcome = yield* attempt(jobs, "evaluate", { expression: "document.body.innerHTML" });
    expect(outcome.ran).toBe(false);
    yield* Fiber.interrupt(fillFiber);
  }),
);

it.live(
  "fails closed when the desktop does not answer, and opens once it reports the document gone",
  () =>
    Effect.gen(function* () {
      let clock = 0;
      const jobs = makeJobs({
        registry: makeSecretRegistry(),
        now: () => clock,
        probeTimeoutMs: 40,
        sleep: async () => {},
      });
      const desktop: Desktop = { bearing: true, seen: [] };
      const fiber = yield* desktopFor(jobs, desktop);
      yield* fill(jobs);
      clock += 1_100;
      desktop.bearing = "silent";
      const silent = yield* attempt(jobs, "evaluate", { expression: "1" });
      expect(silent.ran).toBe(false);
      desktop.bearing = false;
      const open = yield* attempt(jobs, "evaluate", { expression: "1" });
      expect(open).toEqual({ refused: null, ran: true, value: { value: "ok" } });
      expect(jobs.tabs.isMarked(TAB)).toBe(false);
      yield* Fiber.interrupt(fiber);
    }),
);

it.live(
  "withholds an error and an evaluate result that carry a registered secret, on any tab",
  () =>
    Effect.gen(function* () {
      const jobs = makeJobs({ registry: makeSecretRegistry() });
      const fiber = yield* desktopFor(jobs, { bearing: false, seen: [] });
      yield* fill(jobs);
      const thrown = yield* Effect.promise(() =>
        jobs.tabs
          .run("tab_other", "evaluate", {}, async () => {
            throw new Error(`boom ${PASSWORD}`);
          })
          .catch((cause: unknown) => String(cause)),
      );
      expect(thrown).not.toContain(PASSWORD);
      const echoed = yield* Effect.promise(() =>
        jobs.tabs.run("tab_other", "evaluate", {}, async () => ({ deep: [[{ v: PASSWORD }]] })),
      );
      expect(JSON.stringify(echoed)).not.toContain(PASSWORD);
      yield* Fiber.interrupt(fiber);
    }),
);

it.live("fix3 R1 (review 3 finding 6): a filled saved login can be signed in with activate", () =>
  Effect.gen(function* () {
    const jobs = makeJobs({ registry: makeSecretRegistry() });
    const fiber = yield* desktopFor(jobs, { bearing: true, seen: [] });
    yield* fill(jobs);
    for (const input of [
      { action: "click", input: { locator: "#signin" } },
      { action: "press", input: { key: "Enter" } },
    ]) {
      const outcome = yield* attempt(jobs, "activate", input);
      expect({ input, refused: outcome.refused, ran: outcome.ran }).toEqual({
        input,
        refused: null,
        ran: true,
      });
    }
    for (const input of [
      { action: "press", input: { key: "Control+c" } },
      { action: "press", input: { key: "a", modifiers: ["Meta"] } },
      { action: "click", input: { locator: 'internal:attr=[value="Tr0"]' } },
    ]) {
      const outcome = yield* attempt(jobs, "activate", input);
      expect({ input, refused: outcome.refused !== null, ran: outcome.ran }).toEqual({
        input,
        refused: true,
        ran: false,
      });
    }
    yield* Fiber.interrupt(fiber);
  }),
);
