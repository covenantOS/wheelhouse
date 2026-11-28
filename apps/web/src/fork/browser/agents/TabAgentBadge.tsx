/* oxlint-disable shadcn/no-unknown-classes -- Agent indicator classes are defined in the Carbon Copy design stylesheets. */
import type { AgentPrincipalDisplay, BrowserItemId, SlpBrowserBridge } from "@t3tools/contracts";

import { cn } from "~/lib/utils";

import { badgeInitial, leaseForItem } from "./agentActivity.logic";
import { defaultAgentBridge, useAgentActivity } from "./agentActivityStore";

export function AgentAvatar(props: {
  readonly display: AgentPrincipalDisplay;
  readonly driving: boolean;
  readonly className?: string;
}) {
  return (
    <span
      role="img"
      aria-label={props.display.label}
      className={cn("wh-agent-avatar", props.driving && "is-driving", props.className)}
    >
      {badgeInitial(props.display)}
    </span>
  );
}

/** The agent's avatar on a sidebar tab row while that tab is lent. */
export function TabAgentBadge(props: {
  readonly itemId: BrowserItemId;
  readonly bridge?: SlpBrowserBridge | undefined;
}) {
  const bridge = props.bridge ?? defaultAgentBridge();
  const lease = leaseForItem(useAgentActivity(bridge), props.itemId);
  if (lease === undefined) return null;
  return (
    <AgentAvatar
      display={lease.display}
      driving={lease.driving && lease.state === "active"}
      className="is-small"
    />
  );
}
