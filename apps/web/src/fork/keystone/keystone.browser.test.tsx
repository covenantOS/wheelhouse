import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import {
  DEFAULT_KEYSTONE_BASE_URL,
  DEFAULT_KEYSTONE_GATEWAY_URL,
  DEFAULT_KEYSTONE_MCP_URL,
  type IsoDateTime,
  type PendingApprovalPrompt,
  type PolicyKillSwitchState,
} from "@t3tools/contracts";

import { render } from "../../../test/render";
import { ApprovalPill } from "./ApprovalPill";
import { KeystoneSidebarHeader } from "./KeystoneSidebarHeader";
import { TeachKeystoneButton } from "./TeachKeystoneButton";

const ts = "2026-11-27T21:00:00.000Z" as IsoDateTime;

const killSwitchOff: PolicyKillSwitchState = {
  globalRevoked: false,
  revokedSessions: [],
  reason: null,
  updatedAt: ts,
};

const prompt: PendingApprovalPrompt = {
  id: "appr_click",
  sessionId: "sess-1",
  agentId: "agent-1",
  origin: "https://vendor.example.com",
  action: "money",
  summary: "Pay invoice #88",
  targetLabel: "Pay $95.00",
  amountLabel: "$95.00",
  createdAt: ts,
};

it("drives Approve, Deny, and Stop all controls in ApprovalPill", async () => {
  const onApprove = vi.fn();
  const onDeny = vi.fn();
  const onStopAll = vi.fn();
  // Pure component test with no router navigation dependencies.
  await using screen = await render(
    <ApprovalPill
      pending={[prompt]}
      killSwitch={killSwitchOff}
      onApprove={onApprove}
      onDeny={onDeny}
      onStopAll={onStopAll}
    />,
    { router: false },
  );

  await userEvent.click(screen.getByRole("button", { name: "Approve" }));
  expect(onApprove).toHaveBeenCalledWith("appr_click");

  await userEvent.click(screen.getByRole("button", { name: "Deny" }));
  expect(onDeny).toHaveBeenCalledWith("appr_click");

  await userEvent.click(screen.getByRole("button", { name: "Stop all agents" }));
  expect(onStopAll).toHaveBeenCalledTimes(1);
});

it("toggles execution target and starts/finishes Teach Keystone", async () => {
  const onStartTeach = vi.fn();
  const onChangeTarget = vi.fn();
  // Pure component test with no router navigation dependencies.
  await using screen = await render(
    <TeachKeystoneButton
      activeTeach={null}
      executionTarget="local"
      onStartTeach={onStartTeach}
      onChangeTarget={onChangeTarget}
    />,
    { router: false },
  );

  await userEvent.click(screen.getByRole("button", { name: "Teach Keystone on this tab" }));
  expect(onStartTeach).toHaveBeenCalledTimes(1);

  await userEvent.click(screen.getByRole("button", { name: /Keystone Computer/ }));
  expect(onChangeTarget).toHaveBeenCalledWith("keystone_computer");
});

it("switches execution target from KeystoneSidebarHeader", async () => {
  const onChangeTarget = vi.fn();
  // Pure component test with no router navigation dependencies.
  await using screen = await render(
    <KeystoneSidebarHeader
      cloud={{
        baseUrl: DEFAULT_KEYSTONE_BASE_URL,
        mcpUrl: DEFAULT_KEYSTONE_MCP_URL,
        gatewayUrl: DEFAULT_KEYSTONE_GATEWAY_URL,
        executionTarget: "local",
        connected: false,
        workspaceName: null,
        browserLabel: "Wheelhouse",
      }}
      onChangeTarget={onChangeTarget}
    />,
    { router: false },
  );

  await userEvent.click(screen.getByRole("button", { name: "Cloud" }));
  expect(onChangeTarget).toHaveBeenCalledWith("keystone_computer");
});
