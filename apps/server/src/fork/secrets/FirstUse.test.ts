import { expect, it } from "@effect/vitest";
import {
  ALLOW_EVERYTHING_CLASSES,
  decideApproval,
  DEFAULT_APPROVAL_SETTINGS,
  type AgentAction,
  type ApprovalGrant,
} from "@t3tools/contracts";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { ApprovalLedger, layerMemory } from "../actions/ApprovalLedger.ts";
import { fileActionRisk } from "../files/risk.ts";
import { makeFirstUse, maskedLogin } from "./FirstUse.ts";

const SITE = "https://app.acme.test";
const REF = `cred:${SITE}#will@acme.test`;

const fill = {
  stepId: "step_fill",
  runId: null,
  agent: "thread:agent",
  toolName: "fill_credential",
  operation: "fill_credential",
  target: { _tag: "Tab", tabId: "tab_1", origin: SITE },
  risk: "input",
  reversibility: "reversible",
  argsRedacted: {},
  preview: null,
  declaredOrigins: [SITE],
  requestedAt: "2026-11-17T12:00:00.000Z",
} as unknown as AgentAction;

const memoryStore = () => {
  const approved = new Set<string>();
  return {
    approved: (origin: string, key: string) => Effect.succeed(approved.has(`${origin}|${key}`)),
    remember: (origin: string, key: string) =>
      Effect.sync(() => void approved.add(`${origin}|${key}`)),
  };
};

const startYolo = (ledger: ApprovalLedger["Service"]) =>
  ledger.startMode({
    mode: "yolo",
    agent: { _tag: "AllAgents" },
    site: { _tag: "AllSites" },
    window: { _tag: "Always" },
  } as never);

const nextFirstUseRequest = (ledger: ApprovalLedger["Service"]) =>
  ledger.events.pipe(
    Stream.filter(
      (event) =>
        event._tag === "Requested" && event.request.action.operation === "credential_first_use",
    ),
    Stream.runHead,
    Effect.map((event) => Option.getOrThrow(event)),
    Effect.map((event) => (event as Extract<typeof event, { _tag: "Requested" }>).request),
    Effect.forkChild({ startImmediately: true }),
  );

const answer = (
  ledger: ApprovalLedger["Service"],
  requestId: string,
  verdict: "approve" | "deny",
) =>
  ledger.answer({
    requestId: requestId as never,
    verdict,
    window: "once",
    agentScope: "this-agent",
    siteScope: "this-site",
    answeredOn: "browser",
  });

it.effect(
  "a credential's first use on a site waits for Will even under YOLO, once per site and login",
  () =>
    Effect.gen(function* () {
      const ledger = yield* ApprovalLedger;
      yield* startYolo(ledger);
      const context = {
        nowMs: Date.parse("2026-11-17T12:00:00.000Z"),
        personaId: null,
        recipient: null,
      };
      expect(ledger.decide(fill, context).verdict).toBe("allow");
      expect(ledger.decide({ ...fill, risk: "account" }, context).verdict).toBe("allow");

      const gate = makeFirstUse(memoryStore(), yield* Digest.Digest);
      const requested = yield* nextFirstUseRequest(ledger);
      const first = yield* gate
        .require(ledger, fill, REF)
        .pipe(Effect.forkChild({ startImmediately: true }));
      const request = yield* Fiber.join(requested);
      expect(request?.action.argsRedacted).toEqual({ site: SITE, login: "w***@acme.test" });
      expect(JSON.stringify(request)).not.toContain("will@acme.test");
      yield* answer(ledger, request!.id, "approve");
      expect(yield* Fiber.join(first)).toBe(true);

      expect(yield* gate.require(ledger, fill, REF)).toBe(true);
      expect((yield* ledger.list).pending).toEqual([]);

      const requestedAgain = yield* nextFirstUseRequest(ledger);
      const elsewhere = yield* gate
        .require(ledger, fill, `cred:https://billing.acme.test#will@acme.test`)
        .pipe(Effect.forkChild({ startImmediately: true }));
      const second = yield* Fiber.join(requestedAgain);
      yield* answer(ledger, second!.id, "deny");
      expect(yield* Fiber.join(elsewhere)).toBe(false);
    }).pipe(Effect.provide(Layer.merge(layerMemory, Digest.layerWebCrypto))),
);

it.effect("a first-use request a new mode releases is asked again, not taken as approval", () =>
  Effect.gen(function* () {
    const ledger = yield* ApprovalLedger;
    const gate = makeFirstUse(memoryStore(), yield* Digest.Digest);
    const requested = yield* nextFirstUseRequest(ledger);
    const waiting = yield* gate
      .require(ledger, fill, REF)
      .pipe(Effect.forkChild({ startImmediately: true }));
    const before = yield* Fiber.join(requested);
    const reasked = yield* nextFirstUseRequest(ledger);
    yield* startYolo(ledger);
    const after = [yield* Fiber.join(reasked)];
    expect(after[0]?.id).not.toBe(before.id);
    yield* answer(ledger, after[0]!.id, "approve");
    expect(yield* Fiber.join(waiting)).toBe(true);
  }).pipe(Effect.provide(Layer.merge(layerMemory, Digest.layerWebCrypto))),
);

it("classes uploads by what leaves the machine, so Allow everything does not cover them", () => {
  const allowEverything = {
    id: "g",
    effect: "allow",
    agent: { _tag: "AllAgents" },
    site: { _tag: "AllSites" },
    coverage: { _tag: "Mode", mode: "allow-everything" },
    window: { _tag: "Always" },
    createdAt: "2026-11-17T12:00:00.000Z",
    createdOn: "browser",
    revokedAt: null,
  } as unknown as ApprovalGrant;
  const verdict = (risk: AgentAction["risk"]) =>
    decideApproval(
      { ...fill, risk },
      {
        nowMs: Date.parse("2026-11-17T12:00:00.000Z"),
        personaId: null,
        recipient: null,
        grants: [allowEverything],
        settings: DEFAULT_APPROVAL_SETTINGS,
      },
    ).verdict;
  expect(ALLOW_EVERYTHING_CLASSES).not.toContain("publish");
  expect(verdict(fileActionRisk({ _tag: "upload" }).risk)).toBe("ask");
  expect(verdict(fileActionRisk({ _tag: "toDrive", client: "kincaid", folderId: null }).risk)).toBe(
    "ask",
  );
  expect(verdict(fileActionRisk({ _tag: "toDrive", client: null, folderId: "f1" }).risk)).toBe(
    "ask",
  );
  expect(verdict(fileActionRisk({ _tag: "toDrive", client: null, folderId: null }).risk)).toBe(
    "allow",
  );
  expect(verdict(fileActionRisk({ _tag: "save" }).risk)).toBe("allow");
  expect(maskedLogin("ray")).toBe("r***");
});
