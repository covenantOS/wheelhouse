import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { WHEELHOUSE_AREAS } from "../areas.ts";
import {
  ActionReceipt,
  BrowserHostActionEvent,
  BrowserHostDomSnapshot,
  BrowserHostGhostOptions,
  BrowserHostNetworkEvent,
  BrowserHostSpace,
  BrowserHostTab,
  ConsumedApprovalGrant,
  DEFAULT_KEYSTONE_BASE_URL,
  DEFAULT_KEYSTONE_GATEWAY_URL,
  DEFAULT_KEYSTONE_MCP_URL,
  KEYSTONE_AREA,
  KeystoneCloudConfig,
  KeystoneRemoteEnforcementBinding,
  PolicyEvaluationRequest,
  PolicyEvaluationResult,
  PolicyKillSwitchState,
  PolicyRule,
  ReceiptChainVerification,
  TeachKeystoneCaptureBundle,
  TeachKeystoneRunRequest,
  TeachKeystoneRunResult,
  TeachKeystoneScript,
} from "./index.ts";

const roundTrip = <S extends Schema.ConstraintCodec<unknown, unknown>>(
  schema: S,
  value: unknown,
) => {
  const decoded = Schema.decodeUnknownSync(schema)(value);
  expect(Schema.encodeSync(schema)(decoded)).toEqual(value);
  return decoded;
};

describe("keystone contracts", () => {
  it("registers keystone in WHEELHOUSE_AREAS and declares KEYSTONE_AREA methods/events", () => {
    expect(WHEELHOUSE_AREAS).toContain("keystone");
    expect(KEYSTONE_AREA.area).toBe("keystone");
    expect(Object.keys(KEYSTONE_AREA.methods)).toEqual(
      expect.arrayContaining([
        "getStatus",
        "setExecutionTarget",
        "setCloudConfig",
        "evaluatePolicy",
        "setOriginRule",
        "triggerKillSwitch",
        "resetKillSwitch",
        "resolveApproval",
        "listReceipts",
        "startTeach",
        "finishTeach",
        "runTaughtTool",
      ]),
    );
    expect(Object.keys(KEYSTONE_AREA.events)).toEqual(
      expect.arrayContaining([
        "statusChanged",
        "approvalRequested",
        "receiptAppended",
        "teachUpdated",
      ]),
    );
  });

  it("round-trips BrowserHostPort contract schemas", () => {
    roundTrip(BrowserHostSpace, {
      id: "space-1",
      name: "Operations",
      profileId: "default",
      partition: "persist:wheelhouse-default",
      activeItemId: "item-1",
      color: "#2b2f3a",
    });
    roundTrip(BrowserHostTab, {
      itemId: "item-1",
      tabId: "slp-item-item-1",
      spaceId: "space-1",
      profileId: "default",
      partition: "persist:wheelhouse-default",
      url: "https://app.example.com/jobs",
      title: "Jobs",
      live: true,
      ghost: false,
      webContentsId: 42,
    });
    roundTrip(BrowserHostGhostOptions, {
      spaceId: "space-1",
      profileId: "default",
      url: "https://app.example.com/reports",
      title: "Background report",
      ephemeral: true,
    });
    roundTrip(BrowserHostDomSnapshot, {
      tabId: "slp-item-item-1",
      url: "https://app.example.com/jobs",
      title: "Jobs",
      capturedAt: "2026-11-27T21:00:00.000Z",
      text: "Jobs list",
      ariaTree: '[e1] button "Create job"',
      elements: [
        {
          ref: "e1",
          role: "button",
          name: "Create job",
          tag: "button",
          selector: "#create-job",
        },
      ],
    });
    roundTrip(BrowserHostNetworkEvent, {
      id: "net-1",
      tabId: "slp-item-item-1",
      url: "https://app.example.com/api/jobs/123",
      method: "GET",
      status: 200,
      contentType: "application/json",
      requestHeaders: { accept: "application/json" },
      responseHeaders: { "content-type": "application/json" },
      bodyKeys: ["customer_name"],
      capturedAt: "2026-11-27T21:00:00.000Z",
    });
    roundTrip(BrowserHostActionEvent, {
      kind: "fill",
      url: "https://app.example.com/jobs/new",
      selector: "#customer",
      altSelectors: ['input[name="customer"]'],
      label: "Customer",
      tag: "input",
      role: "textbox",
      inputType: "text",
      value: "Acme Co",
      commitLike: false,
      searchLike: false,
      capturedAt: "2026-11-27T21:00:00.000Z",
    });
  });

  it("round-trips Policy Firewall and Action Receipt schemas", () => {
    roundTrip(PolicyRule, {
      id: "rule-1",
      originPattern: "app.example.com",
      action: "click",
      mode: "allow",
      reason: "Trusted portal.",
      builtIn: false,
      updatedAt: "2026-11-27T21:00:00.000Z",
    });
    roundTrip(PolicyEvaluationRequest, {
      sessionId: "sess-1",
      agentId: "agent-1",
      origin: "https://app.example.com",
      action: "money",
      targetLabel: "Pay $42.00",
      target: "#pay",
      operationHash: "sha256:abc",
      toolName: "teach_runner",
      approvalToken: "aprt_1",
    });
    roundTrip(PolicyEvaluationResult, {
      decision: "approve",
      reason: "Spending money requires explicit approval.",
      matchedRuleId: "builtin:money",
      hardBlocked: false,
      killSwitchActive: false,
      consumedGrant: null,
      policyRevision: "pol_0123456789abcdef",
    });
    const grant = roundTrip(ConsumedApprovalGrant, {
      grantId: "grant_0123456789abcdef01234567",
      origin: "https://app.example.com",
      action: "money",
      operationHash: "sha256:op-1",
      sessionId: "sess-1",
    });
    roundTrip(PolicyEvaluationResult, {
      decision: "allow",
      reason: "Verified one-use approval token for money action.",
      matchedRuleId: "builtin:money",
      hardBlocked: false,
      killSwitchActive: false,
      consumedGrant: grant,
      policyRevision: "pol_0123456789abcdef",
    });
    roundTrip(KeystoneRemoteEnforcementBinding, {
      sessionId: "sess-1",
      policyRevision: "pol_0123456789abcdef",
      allowedOrigins: ["https://app.example.com"],
      operationHash: "sha256:op-1",
      consumedGrantId: grant.grantId,
    });
    roundTrip(PolicyKillSwitchState, {
      globalRevoked: false,
      revokedSessions: ["sess-9"],
      reason: "Paused by user.",
      updatedAt: "2026-11-27T21:00:00.000Z",
    });
    roundTrip(ActionReceipt, {
      sequence: 1,
      id: "rcpt_abc",
      timestamp: "2026-11-27T21:00:00.000Z",
      sessionId: "sess-1",
      agentId: "agent-1",
      origin: "https://app.example.com",
      action: "read",
      toolName: "list_jobs",
      decision: "allow",
      reason: "Permitted.",
      argsRedacted: { token: "[REDACTED]" },
      ok: true,
      error: null,
      prevHash: "GENESIS",
      hash: "deadbeef",
    });
    roundTrip(ReceiptChainVerification, {
      valid: true,
      count: 1,
      brokenAtSequence: null,
      headHash: "deadbeef",
    });
  });

  it("round-trips Teach Keystone and Keystone Cloud config schemas", () => {
    const script = roundTrip(TeachKeystoneScript, {
      version: 1,
      name: "portal_create_ticket",
      description: "Create a ticket in Portal.",
      risk: "write",
      startUrl: "https://portal.example.com/tickets",
      domains: ["portal.example.com"],
      params: [
        {
          name: "title",
          type: "string",
          required: true,
          description: "Ticket title.",
          example: "Leak in lobby",
        },
      ],
      steps: [
        {
          op: "fill",
          selector: "#title",
          value: "{{param.title}}",
          alts: ['input[name="title"]'],
          target: { tag: "input", name: "Title", type: "text" },
        },
        {
          op: "click",
          selector: "#save",
          commit: true,
          target: { tag: "button", role: "button", name: "Save ticket" },
        },
      ],
      doc: "Taught in Wheelhouse.",
      source: "shown",
    });

    roundTrip(TeachKeystoneCaptureBundle, {
      recordingId: "teach_1",
      tabId: "tab-1",
      appName: "portal",
      goal: "Create ticket",
      startUrl: "https://portal.example.com/tickets",
      origin: "https://portal.example.com",
      pageTitle: "Tickets",
      events: [],
      networkShapes: [
        {
          method: "POST",
          pathTemplate: "/api/tickets",
          status: 201,
          requestHeaderNames: ["content-type"],
          responseContentType: "application/json",
          queryKeys: [],
          bodyKeys: ["title"],
        },
      ],
      scrubbedCount: 2,
      capturedAt: "2026-11-27T21:00:00.000Z",
    });

    roundTrip(TeachKeystoneRunRequest, {
      script,
      params: { title: "Check compressor" },
      target: "local",
      allowComputerUseFallback: true,
      approvalToken: "tok_test_1",
    });

    roundTrip(TeachKeystoneRunResult, {
      ok: true,
      target: "local",
      modeUsed: "script",
      data: { ticketId: "T-10" },
      stepsCompleted: 2,
      healed: [],
      selfHealProposed: false,
      fallbackReason: null,
      error: null,
    });

    roundTrip(KeystoneCloudConfig, {
      baseUrl: DEFAULT_KEYSTONE_BASE_URL,
      mcpUrl: DEFAULT_KEYSTONE_MCP_URL,
      gatewayUrl: DEFAULT_KEYSTONE_GATEWAY_URL,
      executionTarget: "local",
      connected: false,
      workspaceName: null,
      browserLabel: "Wheelhouse",
    });
  });
});
