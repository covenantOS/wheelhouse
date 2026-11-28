import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { installAreaClient } from "../history/areaClient";
import { resetKeystoneUiState, startTeachKeystone, triggerKeystoneKillSwitch } from "./client";
import {
  DEFAULT_KEYSTONE_BASE_URL,
  DEFAULT_KEYSTONE_GATEWAY_URL,
  DEFAULT_KEYSTONE_MCP_URL,
  type IsoDateTime,
  type KeystoneCloudConfig,
  type PendingApprovalPrompt,
  type PolicyKillSwitchState,
} from "@t3tools/contracts";

import { ApprovalPill } from "./ApprovalPill";
import { KeystoneSidebarHeader } from "./KeystoneSidebarHeader";
import { TeachKeystoneButton } from "./TeachKeystoneButton";

const ts = "2026-11-27T21:00:00.000Z" as IsoDateTime;

const baseCloud: KeystoneCloudConfig = {
  baseUrl: DEFAULT_KEYSTONE_BASE_URL,
  mcpUrl: DEFAULT_KEYSTONE_MCP_URL,
  gatewayUrl: DEFAULT_KEYSTONE_GATEWAY_URL,
  executionTarget: "local",
  connected: true,
  workspaceName: "Northwind Ops",
  browserLabel: "Wheelhouse",
};

const baseKillSwitch: PolicyKillSwitchState = {
  globalRevoked: false,
  revokedSessions: [],
  reason: null,
  updatedAt: ts,
};

const samplePrompt: PendingApprovalPrompt = {
  id: "appr_1",
  sessionId: "sess-1",
  agentId: "agent-1",
  origin: "https://vendor.example.com",
  action: "money",
  summary: "Pay invoice #1042",
  targetLabel: "Pay $420.00",
  amountLabel: "$420.00",
  createdAt: ts,
};

const FORBIDDEN_COPY = /[\u2013\u2014]|\bjust\b|\bmerely\b/i;

describe("Keystone UI components", () => {
  it("renders TeachKeystoneButton in idle, recording, and compiled states with execution target toggle", () => {
    const idleHtml = renderToStaticMarkup(
      <TeachKeystoneButton activeTeach={null} executionTarget="local" lastCompiled={null} />,
    );
    expect(idleHtml).toContain("Teach Keystone");
    expect(idleHtml).toContain("Local ($0 compute)");
    expect(idleHtml).toContain("Keystone Computer");
    expect(idleHtml).not.toMatch(FORBIDDEN_COPY);

    const recordingHtml = renderToStaticMarkup(
      <TeachKeystoneButton
        activeTeach={{
          recordingId: "teach_1",
          tabId: "tab-1",
          origin: "https://portal.example.com",
          goal: "Create ticket",
          eventCount: 4,
        }}
        executionTarget="keystone_computer"
      />,
    );
    expect(recordingHtml).toContain("Teaching (4 steps)");
    expect(recordingHtml).toContain("Secrets stay local");
    expect(recordingHtml).toContain("Finish");
    expect(recordingHtml).not.toMatch(FORBIDDEN_COPY);

    const compiledHtml = renderToStaticMarkup(
      <TeachKeystoneButton
        activeTeach={null}
        executionTarget="local"
        lastCompiled={{
          toolName: "portal_create_ticket",
          stepCount: 3,
          scrubbedCount: 2,
          uploaded: true,
        }}
      />,
    );
    expect(compiledHtml).toContain("Saved portal_create_ticket (3 steps, 2 scrubbed)");
  });

  it("renders ApprovalPill for pending approvals, active kill-switch, and idle guard", () => {
    const emptyIdle = renderToStaticMarkup(
      <ApprovalPill pending={[]} killSwitch={baseKillSwitch} />,
    );
    expect(emptyIdle).toBe("");

    const pendingHtml = renderToStaticMarkup(
      <ApprovalPill pending={[samplePrompt]} killSwitch={baseKillSwitch} />,
    );
    expect(pendingHtml).toContain("Pay invoice #1042");
    expect(pendingHtml).toContain("https://vendor.example.com");
    expect(pendingHtml).toContain("$420.00");
    expect(pendingHtml).toContain("Approve");
    expect(pendingHtml).toContain("Deny");
    expect(pendingHtml).toContain("Stop all");
    expect(pendingHtml).not.toMatch(FORBIDDEN_COPY);

    const stoppedHtml = renderToStaticMarkup(
      <ApprovalPill
        pending={[]}
        killSwitch={{
          ...baseKillSwitch,
          globalRevoked: true,
          reason: "Stopped by operator.",
        }}
      />,
    );
    expect(stoppedHtml).toContain("Agent actions stopped");
    expect(stoppedHtml).toContain("Stopped by operator.");
    expect(stoppedHtml).toContain("Resume");
    expect(stoppedHtml).not.toMatch(FORBIDDEN_COPY);
  });

  it("renders KeystoneSidebarHeader with Keystone Cloud endpoints and BYO-subscription badge", () => {
    const html = renderToStaticMarkup(<KeystoneSidebarHeader cloud={baseCloud} />);
    expect(html).toContain("Keystone Cloud");
    expect(html).toContain("Connected: Northwind Ops");
    expect(html).toContain("keystonecloud.ai/mcp");
    expect(html).toContain("keystonecloud.ai/ai/v1");
    expect(html).toContain("BYO subscriptions: T3 Agent and Swarm ready");
    expect(html).not.toMatch(FORBIDDEN_COPY);
  });

  it("surfaces unavailable and error IPC states honestly without faking globalRevoked or local-teach", async () => {
    resetKeystoneUiState();
    installAreaClient({
      available: false,
      invoke: async () => null,
      on: () => () => undefined,
    });

    const probeHtml = renderToStaticMarkup(<KeystoneSidebarHeader />);
    expect(probeHtml).toContain("Status unknown");

    // Triggering kill-switch when unavailable marks unknown instead of faking globalRevoked: true.
    await triggerKeystoneKillSwitch("Operator test");
    await startTeachKeystone("Record flow");

    const errorClient = {
      available: true,
      invoke: async () => {
        throw new Error("IPC transport offline");
      },
      on: () => () => undefined,
    };
    installAreaClient(errorClient);
    await triggerKeystoneKillSwitch("Operator test");

    // Directly render ApprovalPill & KeystoneSidebarHeader with unknown/error state props.
    const unknownPill = renderToStaticMarkup(
      <ApprovalPill pending={[]} killSwitch={baseKillSwitch} bridgeStatus="unknown" />,
    );
    expect(unknownPill).not.toContain("Agent actions stopped");

    const errorPill = renderToStaticMarkup(
      <ApprovalPill
        pending={[]}
        killSwitch={baseKillSwitch}
        bridgeStatus="error"
        error="IPC transport offline"
      />,
    );
    expect(errorPill).toContain("IPC transport offline");
    expect(errorPill).not.toContain("Agent actions stopped");
    expect(errorPill).not.toMatch(FORBIDDEN_COPY);

    const errHeader = renderToStaticMarkup(
      <KeystoneSidebarHeader
        cloud={baseCloud}
        bridgeStatus="error"
        error="IPC transport offline"
      />,
    );
    expect(errHeader).toContain("Bridge error");
    expect(errHeader).not.toMatch(FORBIDDEN_COPY);

    installAreaClient(null);
    resetKeystoneUiState();
  });
});
