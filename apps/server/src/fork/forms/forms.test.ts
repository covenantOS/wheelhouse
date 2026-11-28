import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import type { KeystoneGatewayService } from "../secrets/keystone.ts";
import { make as makeJobs } from "../secrets/SecretJobs.ts";
import type { SecretJob } from "@t3tools/contracts";
import type { SitePrefsService } from "../prefs/SitePrefs.ts";
import { classifyField, type ScannedField } from "./fieldMap.ts";
import { factsFromJson, factsFromNote, mergeFacts } from "./facts.ts";
import { makeFormAutopilot } from "./FormAutopilot.ts";
import { humanFormFor, planFill } from "./plan.ts";

const field = (marker: string, overrides: Partial<ScannedField>): ScannedField => ({
  marker,
  tag: "input",
  type: "text",
  name: "",
  id: "",
  label: "",
  placeholder: "",
  autocomplete: "",
  required: false,
  filled: false,
  maxLength: null,
  options: [],
  ...overrides,
});

const PROFILE = {
  name: "Kincaid Electric",
  updatedAt: "2026-11-15T12:00:00Z",
  profile: {
    phone: "813-555-0142",
    email: "office@example.com",
    website: "example.com",
  },
  contacts: [{ name: "Ray Kincaid", email: "ray@example.com", phone: "813-555-0199" }],
  address: { address1: "12 Bay St", city: "Tampa", state: "FL", zip: "33602" },
};

it("classifies by autocomplete, type and labels and refuses sensitive fields", () => {
  expect(classifyField(field("a", { autocomplete: "given-name" }))).toMatchObject({
    key: "firstName",
  });
  expect(classifyField(field("b", { type: "email" }))).toMatchObject({ key: "email" });
  expect(classifyField(field("c", { label: "Business phone" }))).toMatchObject({ key: "phone" });
  expect(classifyField(field("d", { name: "zip_code" }))).toMatchObject({ key: "zip" });
  expect(classifyField(field("e", { type: "password" }))).toEqual({
    kind: "refused",
    why: "password",
  });
  expect(classifyField(field("f", { autocomplete: "one-time-code" }))).toEqual({
    kind: "refused",
    why: "otp",
  });
  expect(classifyField(field("g", { label: "Card number" }))).toEqual({
    kind: "refused",
    why: "payment",
  });
  expect(classifyField(field("h", { label: "SSN" }))).toEqual({ kind: "refused", why: "ssn" });
  expect(classifyField(field("i", { label: "Date of birth" }))).toEqual({
    kind: "refused",
    why: "birthdate",
  });
  expect(classifyField(field("j", { label: "Favorite color" }))).toEqual({ kind: "unknown" });
});

it("extracts facts with their path and update time, shallowest first", () => {
  const facts = factsFromJson(PROFILE, "keystone", "client_profile", PROFILE.updatedAt);
  expect(facts.phone).toMatchObject({
    value: "813-555-0142",
    detail: "client_profile.profile.phone",
  });
  expect(facts.fullName).toMatchObject({ value: "Ray Kincaid" });
  expect(facts.company).toMatchObject({ value: "Kincaid Electric", detail: "client_profile.name" });
  expect(facts.city).toMatchObject({ value: "Tampa", updatedAt: PROFILE.updatedAt });
  const note = factsFromNote(
    "---\nEmail: ray@k.test\n- **Phone**: [[813-555-0000]]\n",
    "Ray Kincaid",
    null,
  );
  expect(note.email).toMatchObject({ source: "vault", detail: "Ray Kincaid: Email" });
  expect(note.phone?.value).toBe("813-555-0000");
});

it("prefers Will's defaults over Keystone over the vault and splits a full name", () => {
  const merged = mergeFacts({
    prefs: {
      phone: {
        key: "phone",
        value: "+1 813 555 7777",
        source: "prefs",
        detail: "phone",
        updatedAt: null,
        confidence: 0.98,
      },
    },
    keystone: factsFromJson(PROFILE, "keystone", "client_profile"),
    vault: factsFromNote("Phone: 000", "Ray", null),
  });
  expect(merged.phone?.source).toBe("prefs");
  expect(merged.email?.source).toBe("keystone");
  expect(merged.firstName?.value).toBe("Ray");
  expect(merged.lastName?.value).toBe("Kincaid");
});

it("plans a fill with chips and leaves unknowns, sensitive and filled fields alone", () => {
  const facts = mergeFacts({ keystone: factsFromJson(PROFILE, "keystone", "client_profile") });
  const plan = planFill(
    [
      field("f1", { type: "email", label: "Email" }),
      field("f2", { label: "Phone" }),
      field("f3", { type: "password", label: "Password" }),
      field("f4", { label: "Favorite color", required: true }),
      field("f5", { label: "City", filled: true }),
      field("f6", { tag: "select", label: "State", options: ["Choose", "Florida", "FL"] }),
      field("f7", { label: "Fax number", name: "fax" }),
      field("f8", { label: "Job title" }),
    ],
    facts,
  );
  expect(plan.fields.map((entry) => entry.marker)).toEqual(["f1", "f2", "f6"]);
  expect(plan.fields.find((entry) => entry.marker === "f6")?.value).toBe("FL");
  expect(plan.chips.find((chip) => chip.marker === "f2")).toMatchObject({
    source: "keystone",
    detail: "client_profile.profile.phone",
  });
  expect(plan.skipped.map((entry) => [entry.marker, entry.reason])).toEqual([
    ["f3", "password"],
    ["f5", "already-filled"],
    ["f7", "unknown-field"],
  ]);
  expect(plan.needs.map((entry) => [entry.marker, entry.reason])).toEqual([
    ["f4", "no-value"],
    ["f8", "no-value"],
  ]);
  expect(humanFormFor(plan.needs)).toMatchObject({ required: ["f4"] });
});

const prefsOf = (): SitePrefsService => ({
  read: () => Effect.succeed([]),
  set: () => Effect.void,
  remove: () => Effect.void,
  learn: () => Effect.succeed({ count: 1, promoted: false }),
  origins: Effect.succeed([]),
});

it.live("runs a form end to end: scan, plan, type, and returns no values", () =>
  Effect.gen(function* () {
    const jobs = makeJobs();
    const seen: SecretJob[] = [];
    const desktop = yield* Effect.forkChild(
      Effect.forever(
        Effect.gen(function* () {
          for (const job of yield* jobs.claim(20)) {
            seen.push(job);
            if (job._tag === "formRead") {
              yield* jobs.complete({
                id: job.id,
                ok: true,
                reason: "done",
                data: {
                  origin: "https://crm.example.test",
                  fields: [
                    field("f1", { type: "email", label: "Email" }),
                    field("f2", { label: "Phone" }),
                    field("f3", { type: "password", label: "Password" }),
                    field("f4", { label: "Referral code", required: true }),
                  ],
                },
              });
            } else if (job._tag === "formFill") {
              yield* jobs.complete({
                id: job.id,
                ok: true,
                reason: "done",
                data: { applied: job.fields.length },
              });
            }
          }
        }),
      ),
    );
    const keystone: KeystoneGatewayService = {
      configured: true,
      call: (name) =>
        Effect.succeed(name === "client_profile" ? PROFILE : name === "flow_get_project" ? {} : []),
    };
    const autopilot = makeFormAutopilot(jobs, keystone, prefsOf());
    const output = yield* autopilot.fillForm({
      tabId: "tab_1",
      client: "kincaid-electric",
      values: { company: "Override Co" },
    });
    yield* Fiber.interrupt(desktop);

    expect(output.applied).toBe(2);
    expect(output.filled.map((entry) => entry.marker)).toEqual(["f1", "f2"]);
    expect(output.sourcesUsed).toEqual(["keystone"]);
    expect(output.needs.map((entry) => entry.marker)).toEqual(["f4"]);
    expect(output.hint).toContain("fill_credential");
    expect(output.submitted).toBe(false);
    const text = JSON.stringify(output);
    for (const leaked of ["office@example.com", "813-555-0142", "Override Co"]) {
      expect(text).not.toContain(leaked);
    }
    const fillJob = seen.find((job) => job._tag === "formFill");
    expect(fillJob).toMatchObject({ _tag: "formFill", origin: "https://crm.example.test" });
    expect(fillJob?._tag === "formFill" && fillJob.fields.map((entry) => entry.value)).toEqual([
      "office@example.com",
      "813-555-0142",
    ]);
  }),
);
