import type { AgentGrant } from "@t3tools/contracts";

const GRANT_STATE_LABEL: Record<AgentGrant["state"], string> = {
  active: "Allowed",
  stopped: "Stopped",
  revoked: "Revoked",
};

function isWaitingForApproval(grant: AgentGrant): boolean {
  return grant.state === "stopped" && grant.awaitingApproval;
}

function isPausedAfterRestart(grant: AgentGrant): boolean {
  return grant.state === "stopped" && grant.pausedReason === "unexpected-restart";
}

export function grantStateLabel(grant: AgentGrant): string {
  if (isPausedAfterRestart(grant)) return "Waiting for you to resume after an unexpected restart";
  return isWaitingForApproval(grant) ? "Waiting for you to allow" : GRANT_STATE_LABEL[grant.state];
}

export function grantAllowLabel(grant: AgentGrant): string {
  if (isPausedAfterRestart(grant)) return "Resume";
  return isWaitingForApproval(grant) ? "Allow" : "Allow again";
}
