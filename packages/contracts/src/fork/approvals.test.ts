import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

const roundTrip = <S extends Schema.ConstraintCodec<unknown, unknown>>(
  schema: S,
  value: unknown,
) => {
  const decoded = Schema.decodeUnknownSync(schema)(value);
  expect(Schema.encodeSync(schema)(decoded)).toEqual(value);
  return decoded;
};

import { RISK_CLASSES, type AgentAction, type RiskClass } from "./actions.ts";
import {
  ALLOW_EVERYTHING_CLASSES,
  ApprovalAnswer,
  ApprovalGrant,
  ApprovalRequest,
  decideApproval,
  DEFAULT_APPROVAL_SETTINGS,
  isAnswerPermitted,
  migrateApprovalSettings,
  ApprovalSettings,
  offeredWindowsFor,
  scriptsAllowedOn,
  type ApprovalContext,
  YOLO_CLASSES,
} from "./approvals.ts";

const decodeGrant = Schema.decodeSync(ApprovalGrant);
const decodeAnswer = Schema.decodeSync(ApprovalAnswer);
const decodeSettings = Schema.decodeUnknownSync(ApprovalSettings);
const NOW_ISO = "2026-11-17T12:00:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);

const action = (risk: RiskClass, overrides: Record<string, unknown> = {}): AgentAction =>
  ({
    stepId: "step-1",
    runId: "run-1",
    agent: "thread:t1",
    toolName: "browser_act",
    operation: "click",
    target: { _tag: "Tab", tabId: "tab-1", origin: "https://app.towbook.com" },
    risk,
    reversibility: "reversible",
    argsRedacted: {},
    preview: null,
    declaredOrigins: [],
    requestedAt: NOW_ISO,
    ...overrides,
  }) as unknown as AgentAction;

const grant = (overrides: Record<string, unknown> = {}) =>
  decodeGrant({
    id: "grant-1",
    effect: "allow",
    agent: { _tag: "AllAgents" },
    site: { _tag: "AllSites" },
    coverage: { _tag: "Mode", mode: "allow-everything" },
    window: { _tag: "Day", until: "2026-11-18T05:00:00.000Z" },
    createdAt: NOW_ISO,
    createdOn: "browser",
    revokedAt: null,
    ...overrides,
  });

const context = (
  grants: ReadonlyArray<ApprovalGrant>,
  settings: ApprovalSettings = DEFAULT_APPROVAL_SETTINGS,
  recipient: ApprovalContext["recipient"] = null,
): ApprovalContext => ({ grants, settings, nowMs: NOW_MS, personaId: null, recipient });

describe("approvals", () => {
  it("round-trips grants, requests and answers", () => {
    roundTrip(ApprovalGrant, {
      id: "grant-2",
      effect: "allow",
      agent: { _tag: "Agent", agent: "client:lewis-claude" },
      site: { _tag: "Sites", origins: ["https://*.towbook.com"] },
      coverage: { _tag: "Action", toolName: "site_call", operation: null },
      window: { _tag: "Run", runId: "run-9" },
      createdAt: NOW_ISO,
      createdOn: "phone",
      revokedAt: null,
    });
    roundTrip(ApprovalRequest, {
      id: "req-1",
      action: action("money"),
      recipient: null,
      offeredWindows: [],
      requestedAt: NOW_ISO,
      expiresAt: "2026-11-17T12:10:00.000Z",
    });
    roundTrip(ApprovalAnswer, {
      requestId: "req-1",
      verdict: "approve",
      window: "hour",
      agentScope: "this-agent",
      siteScope: "all-sites",
      answeredOn: "browser",
    });
  });

  it("money asks in every mode and under every grant", () => {
    const everything = [
      grant({ coverage: { _tag: "Mode", mode: "allow-everything" } }),
      grant({ id: "g-yolo", coverage: { _tag: "Mode", mode: "yolo" } }),
      grant({ id: "g-classes", coverage: { _tag: "Classes", classes: [...RISK_CLASSES] } }),
      grant({
        id: "g-action",
        coverage: { _tag: "Action", toolName: "browser_act", operation: null },
      }),
      grant({
        id: "g-always",
        window: { _tag: "Always" },
        coverage: { _tag: "Classes", classes: ["money"] },
      }),
    ];
    const decision = decideApproval(
      action("money"),
      context(everything, { ...DEFAULT_APPROVAL_SETTINGS, yoloPeople: "ask-customers" }),
    );
    expect(decision).toEqual({ verdict: "ask", reason: "money-always-asks", grantId: null });
    expect(offeredWindowsFor("money")).toEqual([]);
  });

  it("a money approval is good for that one action only", () => {
    const answer = (window: ApprovalAnswer["window"]) =>
      decodeAnswer({
        requestId: "req-1",
        verdict: "approve",
        window,
        agentScope: "this-agent",
        siteScope: "this-site",
        answeredOn: "phone",
      });
    expect(isAnswerPermitted("money", answer("once"))).toBe(true);
    for (const window of ["hour", "day", "run", "always"] as const) {
      expect(isAnswerPermitted("money", answer(window))).toBe(false);
      expect(isAnswerPermitted("submit", answer(window))).toBe(true);
    }
  });

  it("Allow everything covers changes but never people, money, publish, deletes or accounts", () => {
    const grants = [grant()];
    expect(ALLOW_EVERYTHING_CLASSES).toEqual(["read", "navigate", "input", "submit"]);
    expect(decideApproval(action("submit"), context(grants)).verdict).toBe("allow");
    for (const risk of ["people", "money", "publish", "account", "destructive"] as const) {
      expect(decideApproval(action(risk), context(grants)).verdict).toBe("ask");
    }
  });

  it("YOLO adds publishing, deletes and account changes; people follow the setting", () => {
    const grants = [grant({ coverage: { _tag: "Mode", mode: "yolo" } })];
    expect(YOLO_CLASSES).not.toContain("money");
    for (const risk of ["submit", "publish", "account", "destructive"] as const) {
      expect(decideApproval(action(risk), context(grants)).verdict).toBe("allow");
    }
    expect(
      decideApproval(action("people"), context(grants, DEFAULT_APPROVAL_SETTINGS, "team")).verdict,
    ).toBe("allow");
    expect(
      decideApproval(action("people"), context(grants, DEFAULT_APPROVAL_SETTINGS, "customer")),
    ).toEqual({ verdict: "ask", reason: "confirm-customer-message", grantId: grants[0]!.id });
    expect(
      decideApproval(action("people"), context(grants, DEFAULT_APPROVAL_SETTINGS, null)).reason,
    ).toBe("confirm-customer-message");
    const askCustomers = { ...DEFAULT_APPROVAL_SETTINGS, yoloPeople: "ask-customers" as const };
    expect(decideApproval(action("people"), context(grants, askCustomers, "customer")).reason).toBe(
      "always-ask",
    );
    const askAll = { ...DEFAULT_APPROVAL_SETTINGS, yoloPeople: "ask" as const };
    expect(decideApproval(action("people"), context(grants, askAll, "self")).verdict).toBe("ask");
  });

  it("Will 2026-11-17: YOLO confirms customer messages once; Allow everything asks; money always asks", () => {
    const yolo = [grant({ coverage: { _tag: "Mode", mode: "yolo" } })];
    const everything = [grant({ coverage: { _tag: "Mode", mode: "allow-everything" } })];
    expect(DEFAULT_APPROVAL_SETTINGS.yoloPeople).toBe("confirm-customers");
    expect(
      decideApproval(action("people"), context(everything, DEFAULT_APPROVAL_SETTINGS, "customer"))
        .reason,
    ).toBe("always-ask");
    expect(decideApproval(action("money"), context(yolo)).reason).toBe("money-always-asks");
    expect(
      decideApproval(action("people"), context([], DEFAULT_APPROVAL_SETTINGS, "customer")).reason,
    ).toBe("always-ask");
    const confirmAnswer = {
      requestId: "r" as never,
      verdict: "approve" as const,
      window: "hour" as const,
      agentScope: "this-agent" as const,
      siteScope: "this-site" as const,
      answeredOn: "browser" as const,
    };
    expect(isAnswerPermitted("people", confirmAnswer, true)).toBe(false);
    expect(isAnswerPermitted("people", { ...confirmAnswer, window: "once" }, true)).toBe(true);
  });

  it("fix1 F1: a reusable allow never skips the YOLO customer confirm (whole-fork review 3)", () => {
    const yolo = grant({ coverage: { _tag: "Mode", mode: "yolo" } });
    const actionGrant = grant({
      id: "grant-action",
      coverage: { _tag: "Action", toolName: "browser_act", operation: "click" },
      window: { _tag: "Hour", until: "2026-11-17T13:00:00.000Z" },
    });
    const classGrant = grant({
      id: "grant-class",
      coverage: { _tag: "Classes", classes: ["people"] },
    });
    expect(
      decideApproval(action("people"), context([yolo], DEFAULT_APPROVAL_SETTINGS, "customer")),
    ).toEqual({ verdict: "ask", reason: "confirm-customer-message", grantId: yolo.id });
    for (const reusable of [actionGrant, classGrant]) {
      for (const order of [
        [reusable, yolo],
        [yolo, reusable],
      ]) {
        expect(
          decideApproval(action("people"), context(order, DEFAULT_APPROVAL_SETTINGS, "customer")),
        ).toEqual({ verdict: "ask", reason: "confirm-customer-message", grantId: yolo.id });
        expect(
          decideApproval(action("people"), context(order, DEFAULT_APPROVAL_SETTINGS, null)).reason,
        ).toBe("confirm-customer-message");
      }
      expect(
        decideApproval(
          action("people"),
          context([reusable], DEFAULT_APPROVAL_SETTINGS, "customer"),
        ),
      ).toEqual({ verdict: "ask", reason: "always-ask", grantId: null });
      expect(
        decideApproval(action("people"), context([reusable], DEFAULT_APPROVAL_SETTINGS, "team"))
          .verdict,
      ).toBe("allow");
    }
  });

  it("fix4 R1 (guarantee 6): no setting sends YOLO customer messages without the one confirm", () => {
    expect(() =>
      decodeSettings({
        ...DEFAULT_APPROVAL_SETTINGS,
        yoloPeople: "allow",
      }),
    ).toThrow();
    expect(migrateApprovalSettings({ yoloPeople: "allow", modeDefaultWindow: "hour" })).toEqual({
      yoloPeople: DEFAULT_APPROVAL_SETTINGS.yoloPeople,
      modeDefaultWindow: "hour",
    });
    const yolo = grant({ coverage: { _tag: "Mode", mode: "yolo" } });
    for (const yoloPeople of ["confirm-customers", "ask-customers", "ask"] as const) {
      const decision = decideApproval(
        action("people"),
        context([yolo], { ...DEFAULT_APPROVAL_SETTINGS, yoloPeople }, "customer"),
      );
      expect(decision.verdict, yoloPeople).toBe("ask");
    }
  });

  it("fix4 R1 (guarantee 2): an action marked ask-each-time asks in every mode with no window", () => {
    const script = action("destructive", {
      toolName: "browser_script_write",
      operation: "evaluate",
      askEachTime: true,
    });
    for (const coverage of [
      { _tag: "Mode", mode: "yolo" },
      { _tag: "Mode", mode: "allow-everything" },
      { _tag: "Classes", classes: ["destructive"] },
      { _tag: "Action", toolName: "browser_script_write", operation: null },
    ]) {
      expect(
        decideApproval(script, context([grant({ coverage })])),
        JSON.stringify(coverage),
      ).toEqual({ verdict: "ask", reason: "always-ask", grantId: null });
    }
    const answer = {
      requestId: "r" as never,
      verdict: "approve" as const,
      window: "hour" as const,
      agentScope: "this-agent" as const,
      siteScope: "this-site" as const,
      answeredOn: "browser" as const,
    };
    expect(isAnswerPermitted("destructive", answer, false, "team", true)).toBe(false);
    expect(
      isAnswerPermitted("destructive", { ...answer, window: "once" }, false, "team", true),
    ).toBe(true);
  });

  it("fix1 F1: a customer message offers no window and takes only a once answer", () => {
    expect(offeredWindowsFor("people", "customer")).toEqual([]);
    expect(offeredWindowsFor("people", null)).toEqual([]);
    expect(offeredWindowsFor("people", "team")).toEqual(["hour", "day", "run", "always"]);
    const answer = {
      requestId: "r" as never,
      verdict: "approve" as const,
      window: "hour" as const,
      agentScope: "this-agent" as const,
      siteScope: "this-site" as const,
      answeredOn: "browser" as const,
    };
    expect(isAnswerPermitted("people", answer, false, "customer")).toBe(false);
    expect(isAnswerPermitted("people", answer, false, "team")).toBe(true);
    expect(isAnswerPermitted("people", { ...answer, window: "once" }, false, "customer")).toBe(
      true,
    );
  });

  it("scopes grants per agent, per site and per window", () => {
    const perAgent = grant({
      agent: { _tag: "Agent", agent: "thread:other" },
      coverage: { _tag: "Classes", classes: ["submit"] },
    });
    expect(decideApproval(action("submit"), context([perAgent])).reason).toBe("no-grant");
    const perSite = grant({
      site: { _tag: "Sites", origins: ["https://*.towbook.com"] },
      coverage: { _tag: "Classes", classes: ["submit"] },
    });
    expect(decideApproval(action("submit"), context([perSite])).verdict).toBe("allow");
    const otherSite = grant({
      site: { _tag: "Sites", origins: ["https://mail.google.com"] },
      coverage: { _tag: "Classes", classes: ["submit"] },
    });
    expect(decideApproval(action("submit"), context([otherSite])).verdict).toBe("ask");
    const expiredHour = grant({ window: { _tag: "Hour", until: "2026-11-17T11:59:59.000Z" } });
    expect(decideApproval(action("submit"), context([expiredHour])).verdict).toBe("ask");
    const otherRun = grant({ window: { _tag: "Run", runId: "run-2" } });
    expect(decideApproval(action("submit"), context([otherRun])).verdict).toBe("ask");
    const thisRun = grant({ window: { _tag: "Run", runId: "run-1" } });
    expect(decideApproval(action("submit"), context([thisRun])).verdict).toBe("allow");
    const revoked = grant({ revokedAt: NOW_ISO });
    expect(decideApproval(action("submit"), context([revoked])).verdict).toBe("ask");
  });

  it("refuse rules win and writes outside declared origins ask", () => {
    const refuse = grant({
      id: "g-refuse",
      effect: "refuse",
      coverage: { _tag: "Action", toolName: "browser_act", operation: "click" },
    });
    expect(decideApproval(action("submit"), context([grant(), refuse])).verdict).toBe("refuse");
    const outside = action("submit", { declaredOrigins: ["https://mail.google.com"] });
    expect(
      decideApproval(outside, context([grant({ coverage: { _tag: "Mode", mode: "yolo" } })]))
        .reason,
    ).toBe("outside-declared-origins");
    expect(
      decideApproval(action("read", { declaredOrigins: ["https://mail.google.com"] }), context([]))
        .verdict,
    ).toBe("allow");
  });

  it("excludes private machine hostnames from default scriptsAllowed", () => {
    expect(DEFAULT_APPROVAL_SETTINGS.scriptsAllowed).toEqual([
      "localhost",
      "*.localhost",
      "127.0.0.1",
      "[::1]",
      "*.local",
      "*.test",
    ]);
    expect(scriptsAllowedOn(DEFAULT_APPROVAL_SETTINGS, "https://localhost:3000")).toBe(true);
    expect(scriptsAllowedOn(DEFAULT_APPROVAL_SETTINGS, "https://app.test")).toBe(true);
    expect(scriptsAllowedOn(DEFAULT_APPROVAL_SETTINGS, "https://devbox.corp:3000")).toBe(false);
    expect(
      (DEFAULT_APPROVAL_SETTINGS.scriptsAllowed ?? []).some((host) =>
        host.toLowerCase().includes("1033"),
      ),
    ).toBe(false);
  });
});
