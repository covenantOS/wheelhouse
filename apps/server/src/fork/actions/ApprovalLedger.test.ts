import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  decideApproval,
  DEFAULT_APPROVAL_SETTINGS,
  RISK_CLASSES,
  type AgentAction,
  type ApprovalGrant,
  type ApprovalSettings,
} from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Path from "effect/Path";
import { TestClock } from "effect/testing";

import { openAreaSql } from "../areaDatabase.ts";
import { ACTIONS_MIGRATIONS, ApprovalLedger, layerMemory, make } from "./ApprovalLedger.ts";

const action = {
  stepId: "step",
  runId: "run",
  agent: "thread:agent",
  toolName: "tool",
  operation: "write",
  target: { _tag: "Tab", tabId: "tab", origin: "https://example.com" },
  risk: "submit",
  reversibility: "reversible",
  argsRedacted: {},
  preview: null,
  declaredOrigins: [],
  requestedAt: "2026-11-17T12:00:00.000Z",
} as unknown as AgentAction;
const grant = {
  id: "grant",
  effect: "allow",
  agent: { _tag: "AllAgents" },
  site: { _tag: "AllSites" },
  coverage: { _tag: "Mode", mode: "yolo" },
  window: { _tag: "Always" },
  createdAt: "2026-11-17T12:00:00.000Z",
  createdOn: "browser",
  revokedAt: null,
} as unknown as ApprovalGrant;
const context = {
  nowMs: Date.parse("2026-11-17T12:00:00.000Z"),
  personaId: null,
  recipient: null,
};

it.effect("matches the reference for every risk and window", () =>
  Effect.gen(function* () {
    const ledger = yield* ApprovalLedger;
    const windows = [
      grant.window,
      { _tag: "Hour", until: "2026-11-17T13:00:00.000Z" },
      { _tag: "Day", until: "2026-11-18T00:00:00.000Z" },
      { _tag: "Run", runId: "run" },
    ] as ApprovalGrant["window"][];
    for (const window of windows) {
      for (const risk of RISK_CLASSES) {
        const current = { ...grant, window };
        yield* ledger.put(current);
        const candidate = { ...action, risk };
        expect(ledger.decide(candidate, context)).toEqual(
          decideApproval(candidate, {
            ...context,
            grants: [current],
            settings: DEFAULT_APPROVAL_SETTINGS,
          }),
        );
        yield* ledger.revoke(current.id);
      }
    }
  }).pipe(Effect.provide(layerMemory)),
);

it.effect("keeps money and undeclared writes outside every grant and mode", () =>
  Effect.gen(function* () {
    const ledger = yield* ApprovalLedger;
    for (const mode of ["allow-everything", "yolo"] as const) {
      yield* ledger.put({
        ...grant,
        id: mode as ApprovalGrant["id"],
        coverage: { _tag: "Mode", mode },
      });
    }
    expect(ledger.decide({ ...action, risk: "money" }, context)).toEqual({
      verdict: "ask",
      reason: "money-always-asks",
      grantId: null,
    });
    expect(
      ledger.decide({ ...action, declaredOrigins: ["https://elsewhere.test"] }, context),
    ).toEqual({ verdict: "ask", reason: "outside-declared-origins", grantId: null });
    const people = { ...action, risk: "people" as const };
    expect(ledger.decide(people, { ...context, recipient: "customer" }).verdict).toBe("ask");
    expect(ledger.decide(people, { ...context, recipient: "team" }).verdict).toBe("allow");
  }).pipe(Effect.provide(layerMemory)),
);

it.effect("Stop all ends every window, including always", () =>
  Effect.gen(function* () {
    const ledger = yield* ApprovalLedger;
    yield* ledger.put(grant);
    yield* ledger.put({
      ...grant,
      id: "temporary" as ApprovalGrant["id"],
      window: { _tag: "Run", runId: action.runId! },
    });
    yield* ledger.stopAll;
    expect((yield* ledger.list).grants.every((item) => item.revokedAt !== null)).toBe(true);
    expect(ledger.decide(action, context)).toEqual({
      verdict: "ask",
      reason: "no-grant",
      grantId: null,
    });
  }).pipe(Effect.provide(layerMemory)),
);

it.effect("persists grants, settings and audits and denies interrupted requests", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped();
    const file = path.join(dir, "actions.sqlite");
    const first = yield* make(yield* openAreaSql(file, ACTIONS_MIGRATIONS));
    yield* first.put(grant);
    const settings: ApprovalSettings = { yoloPeople: "ask-customers", modeDefaultWindow: "hour" };
    yield* first.updateSettings(settings);
    yield* first.requestApproval(action, null, Duration.minutes(5));
    yield* first.recordDecision(action, {
      verdict: "ask",
      reason: "no-grant",
      grantId: null,
    });
    const reopened = yield* make(yield* openAreaSql(file, ACTIONS_MIGRATIONS));
    expect((yield* reopened.list).grants).toEqual([grant]);
    expect((yield* reopened.list).settings).toEqual(settings);
    expect((yield* reopened.list).pending).toEqual([]);
    expect((yield* reopened.decisionAudit()).map((row) => row.reason)).toEqual(["no-grant"]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("answers one request, writes its grant and records every decision", () =>
  Effect.gen(function* () {
    const ledger = yield* ApprovalLedger;
    const initial = { verdict: "ask", reason: "no-grant", grantId: null } as const;
    yield* ledger.recordDecision(action, initial);
    const waiting = yield* ledger.requestApproval(action, null, Duration.minutes(5));
    yield* ledger.answer({
      requestId: waiting.request.id,
      verdict: "approve",
      window: "hour",
      agentScope: "this-agent",
      siteScope: "this-site",
      answeredOn: "browser",
    });
    const decision = yield* waiting.decision;
    expect(decision).toMatchObject({ verdict: "allow", reason: "answered-by-human" });
    const result = yield* ledger.list;
    expect(result.pending).toEqual([]);
    expect(result.grants[0]?.window._tag).toBe("Hour");
    expect((yield* ledger.decisionAudit()).map((row) => row.verdict)).toEqual(["allow", "ask"]);
  }).pipe(Effect.provide(layerMemory)),
);

it.effect("Allow everything releases covered waiters but never money or customers", () =>
  Effect.gen(function* () {
    const ledger = yield* ApprovalLedger;
    const submit = yield* ledger.requestApproval(action, null, Duration.minutes(5));
    const payment = yield* ledger.requestApproval(
      { ...action, stepId: "money" as AgentAction["stepId"], risk: "money" },
      null,
      Duration.minutes(5),
    );
    const customer = yield* ledger.requestApproval(
      { ...action, stepId: "customer" as AgentAction["stepId"], risk: "people" },
      "customer",
      Duration.minutes(5),
    );
    yield* ledger.startMode({
      mode: "allow-everything",
      agent: { _tag: "AllAgents" },
      site: { _tag: "AllSites" },
      window: { _tag: "Hour", until: "1970-01-01T01:00:00.000Z" },
    });
    expect((yield* submit.decision).verdict).toBe("allow");
    expect((yield* ledger.list).pending.map((request) => request.id)).toEqual([
      payment.request.id,
      customer.request.id,
    ]);
    yield* ledger.stopAll;
    expect((yield* payment.decision).verdict).toBe("refuse");
    expect((yield* customer.decision).verdict).toBe("refuse");
  }).pipe(Effect.provide(layerMemory)),
);

it.effect("refuses a window on money and expires an unanswered action without hanging", () =>
  Effect.gen(function* () {
    const ledger = yield* ApprovalLedger;
    const money = { ...action, risk: "money" as const };
    const waiting = yield* ledger.requestApproval(money, null, Duration.minutes(5));
    expect(waiting.request.offeredWindows).toEqual([]);
    const denied = yield* Effect.exit(
      ledger.answer({
        requestId: waiting.request.id,
        verdict: "approve",
        window: "always",
        agentScope: "this-agent",
        siteScope: "this-site",
        answeredOn: "browser",
      }),
    );
    expect(Exit.isFailure(denied)).toBe(true);
    const fiber = yield* waiting.decision.pipe(Effect.forkChild({ startImmediately: true }));
    yield* TestClock.adjust(Duration.minutes(5));
    expect(yield* Fiber.join(fiber)).toMatchObject({ verdict: "refuse" });
    expect((yield* ledger.list).pending).toEqual([]);
  }).pipe(Effect.provide(layerMemory)),
);

it.effect("a persona narrows YOLO: unlisted tools refuse and guarded classes ask", () =>
  Effect.gen(function* () {
    const ledger = yield* ApprovalLedger;
    yield* ledger.put({ ...grant, id: "yolo" as ApprovalGrant["id"] });
    const researcher = { ...action, agent: "persona:researcher" } as AgentAction;
    expect(ledger.decide({ ...researcher, toolName: "browser_click" }, context)).toEqual({
      verdict: "refuse",
      reason: "narrowed-by-persona",
      grantId: null,
    });
    expect(
      ledger.decide({ ...researcher, toolName: "browser_status", risk: "input" }, context),
    ).toEqual({ verdict: "ask", reason: "narrowed-by-persona", grantId: null });
    expect(
      ledger.decide({ ...researcher, toolName: "browser_status", risk: "read" }, context).verdict,
    ).toBe("allow");
    expect(ledger.decide({ ...action, risk: "input" }, context).verdict).toBe("allow");
  }).pipe(Effect.provide(layerMemory)),
);

it.effect("an inferred persona matches persona-scoped rules and survives a grant change", () =>
  Effect.gen(function* () {
    const ledger = yield* ApprovalLedger;
    yield* ledger.put({
      ...grant,
      id: "no-bookkeeper-tool" as ApprovalGrant["id"],
      effect: "refuse",
      agent: { _tag: "Persona", personaId: "bookkeeper" },
      coverage: { _tag: "Classes", classes: ["submit"] },
    } as unknown as ApprovalGrant);
    const bookkeeper = {
      ...action,
      agent: "persona:bookkeeper",
      toolName: "browser_click",
    } as AgentAction;
    const inferred = ledger.decide(bookkeeper, context);
    const explicit = ledger.decide(bookkeeper, { ...context, personaId: "bookkeeper" as never });
    expect(inferred).toEqual(explicit);
    expect(inferred.verdict).toBe("refuse");
    yield* ledger.revoke("no-bookkeeper-tool" as ApprovalGrant["id"]);

    const guarded = {
      ...action,
      stepId: "guarded" as AgentAction["stepId"],
      risk: "people" as const,
    };
    const waiting = yield* ledger.requestApproval(
      guarded,
      "self",
      Duration.minutes(5),
      "bookkeeper" as never,
    );
    yield* ledger.startMode({
      mode: "yolo",
      agent: { _tag: "AllAgents" },
      site: { _tag: "AllSites" },
      window: { _tag: "Hour", until: "1970-01-01T01:00:00.000Z" },
    });
    expect((yield* ledger.list).pending.map((request) => request.id)).toEqual([waiting.request.id]);
  }).pipe(Effect.provide(layerMemory)),
);

it.effect("a YOLO customer message is one inline confirm: no windows, one click sends it", () =>
  Effect.gen(function* () {
    const ledger = yield* ApprovalLedger;
    yield* ledger.put({ ...grant, id: "yolo" as ApprovalGrant["id"] });
    const message = { ...action, stepId: "msg" as AgentAction["stepId"], risk: "people" as const };
    const decision = ledger.decide(message, { ...context, recipient: "customer" });
    expect(decision.reason).toBe("confirm-customer-message");
    const waiting = yield* ledger.requestApproval(
      message,
      "customer",
      Duration.minutes(5),
      null,
      true,
    );
    const once = {
      verdict: "approve",
      window: "once",
      agentScope: "this-agent",
      siteScope: "this-site",
      answeredOn: "browser",
    } as const;
    expect(waiting.request.confirm).toBe(true);
    expect(waiting.request.offeredWindows).toEqual([]);
    const refused = yield* Effect.exit(
      ledger.answer({ ...once, requestId: waiting.request.id, window: "day" }),
    );
    expect(Exit.isFailure(refused)).toBe(true);
    yield* ledger.answer({ ...once, requestId: waiting.request.id });
    expect((yield* waiting.decision).verdict).toBe("allow");
  }).pipe(Effect.provide(layerMemory)),
);

it.effect(
  "fix1 F1: an hour grant from a team message never releases a pending customer message",
  () =>
    Effect.gen(function* () {
      const ledger = yield* ApprovalLedger;
      const message = { ...action, risk: "people" as const };
      const toCustomer = yield* ledger.requestApproval(
        { ...message, stepId: "customer" as AgentAction["stepId"] },
        "customer",
        Duration.minutes(5),
      );
      expect(toCustomer.request.offeredWindows).toEqual([]);
      const toTeam = yield* ledger.requestApproval(
        { ...message, stepId: "team" as AgentAction["stepId"] },
        "team",
        Duration.minutes(5),
      );
      const answer = {
        verdict: "approve",
        window: "hour",
        agentScope: "all-agents",
        siteScope: "all-sites",
        answeredOn: "browser",
      } as const;
      const windowOnCustomer = yield* Effect.exit(
        ledger.answer({ ...answer, requestId: toCustomer.request.id }),
      );
      expect(Exit.isFailure(windowOnCustomer)).toBe(true);
      yield* ledger.answer({ ...answer, requestId: toTeam.request.id });
      expect((yield* toTeam.decision).verdict).toBe("allow");
      expect((yield* ledger.list).pending.map((request) => request.id)).toEqual([
        toCustomer.request.id,
      ]);
      yield* ledger.put({ ...grant, id: "yolo" as ApprovalGrant["id"] });
      expect(ledger.decide(message, { ...context, recipient: "customer" }).reason).toBe(
        "confirm-customer-message",
      );
      yield* ledger.startMode({
        mode: "yolo",
        agent: { _tag: "AllAgents" },
        site: { _tag: "AllSites" },
        window: { _tag: "Always" },
      });
      expect((yield* ledger.list).pending.map((request) => request.id)).toEqual([
        toCustomer.request.id,
      ]);
      yield* ledger.answer({ ...answer, window: "once", requestId: toCustomer.request.id });
      expect((yield* toCustomer.decision).verdict).toBe("allow");
    }).pipe(Effect.provide(layerMemory)),
);

it.effect("fix4 R1 (guarantee 6): a saved 'Send every message' setting loads as the default", () =>
  Effect.gen(function* () {
    const sql = yield* openAreaSql(":memory:", ACTIONS_MIGRATIONS);
    yield* sql`
      INSERT INTO approval_settings (key, payload)
      VALUES ('current', ${JSON.stringify({ yoloPeople: "allow", modeDefaultWindow: "hour" })})
    `;
    const ledger = yield* make(sql);
    expect((yield* ledger.list).settings).toEqual({
      ...DEFAULT_APPROVAL_SETTINGS,
      modeDefaultWindow: "hour",
      scriptsAllowed: (yield* ledger.list).settings.scriptsAllowed,
    });
    expect((yield* ledger.list).settings.yoloPeople).toBe("confirm-customers");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "fix4 R1 (guarantee 2): an ask-each-time request offers no window and takes only once",
  () =>
    Effect.gen(function* () {
      const ledger = yield* ApprovalLedger;
      const script = {
        ...action,
        stepId: "script" as AgentAction["stepId"],
        toolName: "browser_script_write",
        risk: "destructive" as const,
        askEachTime: true,
      } as AgentAction;
      yield* ledger.put({ ...grant, id: "yolo" as ApprovalGrant["id"] });
      expect(ledger.decide(script, context).reason).toBe("always-ask");
      const waiting = yield* ledger.requestApproval(script, null, Duration.minutes(5));
      expect(waiting.request.offeredWindows).toEqual([]);
      const windowed = yield* Effect.exit(
        ledger.answer({
          requestId: waiting.request.id,
          verdict: "approve",
          window: "hour",
          agentScope: "all-agents",
          siteScope: "all-sites",
          answeredOn: "browser",
        }),
      );
      expect(Exit.isFailure(windowed)).toBe(true);
    }).pipe(Effect.provide(layerMemory)),
);
