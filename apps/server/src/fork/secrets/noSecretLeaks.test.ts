/**
 * The grep test: a login fill, a form run and a document read against a fake desktop that holds
 * the real values; no model, audit, log or frame output may carry them, while the desktop's own
 * jobs must, so a green run proves the channel clean and the test not blind.
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { vi } from "vite-plus/test";

import type { SecretJob } from "@t3tools/contracts";

import { readDocumentBuffer } from "../files/documents.ts";
import { makeFormAutopilot, formFillAuditArgs } from "../forms/FormAutopilot.ts";
import type { SitePrefsService } from "../prefs/SitePrefs.ts";
import type { KeystoneGatewayService } from "./keystone.ts";
import {
  redactPageSnapshot,
  redactSensitiveJson,
  makeSecretRegistry,
  sharedSecretRegistry,
} from "./redact.ts";
import { fillLogin, listRefs, secretFill, secretFillAuditArgs } from "./SecretFill.ts";
import { make as makeJobs } from "./SecretJobs.ts";

const ORIGIN = "https://app.acme.test";
const REF = `cred:${ORIGIN}#will@acme.test`;
const PASSWORD = "Tr0ub4dor&3-horse-staple";
const CARD = "4242 4242 4242 4242";
const SSN = "123-45-6789";
const PHONE = "813-555-0142";
const EMAIL = "office@example.com";
const BEARER = "Bearer abcdefghijklmnopqrstuvwxyz0123456789";

const FORBIDDEN = [
  PASSWORD,
  CARD,
  "4242424242424242",
  SSN,
  PHONE,
  EMAIL,
  BEARER,
  "abcdefghijklmnopqrstuvwxyz0123456789",
];

it.live("no password, code, card, SSN or profile value reaches any model-visible output", () =>
  Effect.gen(function* () {
    const consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const outputs: string[] = [];
    const record = (label: string, value: unknown) =>
      outputs.push(`${label}: ${JSON.stringify(value)}`);

    const jobs = makeJobs();
    const desktopSaw: SecretJob[] = [];
    const desktop = yield* Effect.forkChild(
      Effect.forever(
        Effect.gen(function* () {
          for (const job of yield* jobs.claim(20)) {
            desktopSaw.push(job);
            switch (job._tag) {
              case "refs":
                yield* jobs.complete({
                  id: job.id,
                  ok: true,
                  reason: "done",
                  detail: { refs: [REF], hasTotp: true },
                });
                break;
              case "formRead":
                yield* jobs.complete({
                  id: job.id,
                  ok: true,
                  reason: "done",
                  data: {
                    origin: ORIGIN,
                    fields: [
                      {
                        marker: "f1",
                        tag: "input",
                        type: "email",
                        name: "email",
                        id: "",
                        label: "Email",
                        placeholder: "",
                        autocomplete: "",
                        required: true,
                        filled: false,
                        maxLength: null,
                        options: [],
                      },
                      {
                        marker: "f2",
                        tag: "input",
                        type: "tel",
                        name: "phone",
                        id: "",
                        label: "Phone",
                        placeholder: "",
                        autocomplete: "",
                        required: false,
                        filled: false,
                        maxLength: null,
                        options: [],
                      },
                      {
                        marker: "f3",
                        tag: "input",
                        type: "text",
                        name: "cc",
                        id: "",
                        label: "Card number",
                        placeholder: "",
                        autocomplete: "cc-number",
                        required: false,
                        filled: false,
                        maxLength: null,
                        options: [],
                      },
                      {
                        marker: "f4",
                        tag: "input",
                        type: "text",
                        name: "ssn",
                        id: "",
                        label: "SSN",
                        placeholder: "",
                        autocomplete: "",
                        required: false,
                        filled: false,
                        maxLength: null,
                        options: [],
                      },
                    ],
                  },
                });
                break;
              case "formFill":
                yield* jobs.complete({
                  id: job.id,
                  ok: true,
                  reason: "done",
                  data: { applied: job.fields.length },
                });
                break;
              default:
                yield* jobs.complete({ id: job.id, ok: true, reason: "filled" });
            }
          }
        }),
      ),
    );

    const ports = { tabOrigin: Effect.succeed(ORIGIN), focus: () => Effect.succeed(true), jobs };

    record("listRefs", yield* listRefs(jobs, ORIGIN));
    record(
      "secretFill",
      yield* secretFill(ports, { tabId: "t1", fieldRef: "e12", secretRef: REF }),
    );
    record("fillLogin", yield* fillLogin(ports, { tabId: "t1", secretRef: REF }));
    record(
      "fillLogin(evil)",
      yield* fillLogin(
        { ...ports, tabOrigin: Effect.succeed("https://evil.test") },
        { tabId: "t1", secretRef: REF },
      ),
    );
    record("audit(secretFill)", secretFillAuditArgs({ tabId: "t1", fieldRef: "e12" }, ORIGIN));

    const profileKeystone: KeystoneGatewayService = {
      configured: true,
      call: (name) =>
        Effect.map(Clock.currentTimeMillis, () =>
          name === "client_profile"
            ? { name: "Kincaid Electric", profile: { phone: PHONE, email: EMAIL } }
            : {},
        ),
    };
    const registry = sharedSecretRegistry;
    registry.add(PHONE);

    const prefs: SitePrefsService = {
      read: () => Effect.succeed([]),
      set: () => Effect.void,
      remove: () => Effect.void,
      learn: () => Effect.succeed({ count: 1, promoted: false }),
      origins: Effect.succeed([]),
    };
    const autopilot = makeFormAutopilot(jobs, profileKeystone, prefs);
    const formInput = {
      tabId: "t1",
      client: "kincaid-electric",
      values: { company: "Kincaid Electric" },
    };
    record("form_fill", yield* autopilot.fillForm(formInput));
    record("audit(form_fill)", formFillAuditArgs(formInput));

    const csv = yield* Effect.promise(() =>
      readDocumentBuffer(
        "billing.csv",
        Buffer.from(`name,card,ssn,token\nKincaid,${CARD},${SSN},${BEARER}\n`),
      ),
    );
    record("read(csv)", csv);
    const snapshot = {
      visibleText: `Card on file ${CARD}. Call ${SSN}`,
      interactiveElements: [
        { tag: "input", type: "password", name: "pw", value: PASSWORD },
        { tag: "input", role: "textbox", name: "Card number", value: CARD },
      ],
    };
    record("page snapshot", redactPageSnapshot(snapshot, registry));
    record(
      "json result",
      redactSensitiveJson({ password: PASSWORD, note: `token ${BEARER}` }, registry),
    );

    yield* Fiber.interrupt(desktop);

    const haystack = outputs.join("\n");
    for (const secret of FORBIDDEN) {
      expect(haystack, `leaked ${secret.slice(0, 4)}…`).not.toContain(secret);
    }
    for (const spy of consoleSpies) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }

    const desktopSide = JSON.stringify(desktopSaw);
    expect(desktopSide).toContain(EMAIL);
    expect(desktopSide).toContain(PHONE);
    expect(desktopSide).not.toContain(PASSWORD);
    expect(registry.scrub(`typed ${PHONE}`)).toBe("typed [redacted]");
    expect(makeSecretRegistry().scrub(PASSWORD)).toBe(PASSWORD);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
