import type { PendingApprovalPrompt, PolicyKillSwitchState } from "@t3tools/contracts";
import { OctagonXIcon, PlayIcon, ShieldAlertIcon, ShieldCheckIcon } from "lucide-react";

import { Button } from "~/components/ui/button";

import {
  resetKeystoneKillSwitch,
  resolveKeystoneApproval,
  triggerKeystoneKillSwitch,
  useKeystoneUiState,
  type KeystoneBridgeStatus,
} from "./client";

export interface ApprovalPillProps {
  readonly pending?: ReadonlyArray<PendingApprovalPrompt> | undefined;
  readonly killSwitch?: PolicyKillSwitchState | undefined;
  readonly receiptChainValid?: boolean | undefined;
  readonly bridgeStatus?: KeystoneBridgeStatus | undefined;
  readonly error?: string | null | undefined;
  readonly showIdleGuard?: boolean | undefined;
  readonly onApprove?: ((id: string) => void) | undefined;
  readonly onDeny?: ((id: string) => void) | undefined;
  readonly onStopAll?: (() => void) | undefined;
  readonly onResume?: (() => void) | undefined;
}

/**
 * KeystoneOS-style inline Policy Firewall approval pill with an instant global kill-switch.
 * Collapses when idle unless `showIdleGuard` is set or bridge errors must surface.
 */
export function ApprovalPill(props: ApprovalPillProps) {
  const ui = useKeystoneUiState();
  const pending = props.pending ?? ui.status.policy.pendingApprovals;
  const killSwitch = props.killSwitch ?? ui.status.policy.killSwitch;
  const receiptChainValid = props.receiptChainValid ?? ui.status.policy.receiptChainValid;
  const explicitData = props.killSwitch !== undefined || props.pending !== undefined;
  const bridgeStatus = props.bridgeStatus ?? (explicitData ? "ready" : ui.bridgeStatus);
  const errorMessage = props.error !== undefined ? props.error : explicitData ? null : ui.error;

  const approve = (id: string) => {
    if (props.onApprove !== undefined) {
      props.onApprove(id);
      return;
    }
    void resolveKeystoneApproval(id, true);
  };

  const deny = (id: string) => {
    if (props.onDeny !== undefined) {
      props.onDeny(id);
      return;
    }
    void resolveKeystoneApproval(id, false);
  };

  const stopAll = () => {
    if (props.onStopAll !== undefined) {
      props.onStopAll();
      return;
    }
    void triggerKeystoneKillSwitch();
  };

  const resume = () => {
    if (props.onResume !== undefined) {
      props.onResume();
      return;
    }
    void resetKeystoneKillSwitch();
  };

  if (bridgeStatus === "error" || errorMessage !== null) {
    return (
      <div
        role="alert"
        data-keystone-approval-pill="error"
        className="flex items-center gap-2 rounded-full border border-destructive/40 bg-destructive/10 px-3 py-1 text-xs text-foreground"
      >
        <ShieldAlertIcon className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />
        <span className="font-medium">Policy status error</span>
        {errorMessage ? (
          <span className="truncate text-muted-foreground">{errorMessage}</span>
        ) : null}
        <Button size="xs" variant="destructive" aria-label="Stop all agents" onClick={stopAll}>
          <OctagonXIcon className="size-3" aria-hidden="true" />
          Stop all
        </Button>
      </div>
    );
  }

  if (killSwitch.globalRevoked) {
    return (
      <div
        role="alert"
        data-keystone-approval-pill="stopped"
        className="flex items-center gap-2 rounded-full border border-destructive/40 bg-destructive/10 px-3 py-1 text-xs text-foreground"
      >
        <OctagonXIcon className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />
        <span className="font-medium">Agent actions stopped</span>
        {killSwitch.reason ? (
          <span className="truncate text-muted-foreground">{killSwitch.reason}</span>
        ) : null}
        <Button size="xs" variant="outline" onClick={resume}>
          <PlayIcon className="size-3" aria-hidden="true" />
          Resume
        </Button>
      </div>
    );
  }

  const activePrompt = pending[0];
  if (activePrompt !== undefined) {
    const extraCount = pending.length - 1;
    return (
      <div
        role="region"
        aria-label="Keystone policy approval"
        data-keystone-approval-pill="pending"
        className="flex flex-wrap items-center gap-2 rounded-full border border-border bg-card px-3 py-1 text-xs shadow-sm"
      >
        <ShieldAlertIcon className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
        <span className="font-medium text-foreground">{activePrompt.summary}</span>
        <span className="text-muted-foreground">{activePrompt.origin}</span>
        {activePrompt.amountLabel ? (
          <span className="rounded bg-warning-surface px-1.5 py-0.5 font-medium text-warning-foreground">
            {activePrompt.amountLabel}
          </span>
        ) : null}
        {extraCount > 0 ? (
          <span className="text-muted-foreground">+{extraCount} waiting</span>
        ) : null}
        <div className="ml-auto flex items-center gap-1.5">
          <Button size="xs" variant="default" onClick={() => approve(activePrompt.id)}>
            Approve
          </Button>
          <Button size="xs" variant="outline" onClick={() => deny(activePrompt.id)}>
            Deny
          </Button>
          <Button size="xs" variant="destructive" aria-label="Stop all agents" onClick={stopAll}>
            <OctagonXIcon className="size-3" aria-hidden="true" />
            Stop all
          </Button>
        </div>
      </div>
    );
  }

  if (props.showIdleGuard !== true) return null;

  if (bridgeStatus === "unknown") {
    return (
      <div
        role="status"
        data-keystone-approval-pill="unknown"
        className="flex items-center gap-2 rounded-full border border-warning/40 bg-warning-surface px-2.5 py-1 text-xs text-warning-foreground"
      >
        <ShieldAlertIcon className="size-3.5 shrink-0" aria-hidden="true" />
        <span>Policy status unknown</span>
      </div>
    );
  }

  return (
    <div
      role="status"
      data-keystone-approval-pill="idle"
      className="flex items-center gap-2 rounded-full border border-border bg-card/80 px-2.5 py-1 text-xs text-muted-foreground"
    >
      <ShieldCheckIcon className="size-3.5 shrink-0 text-success" aria-hidden="true" />
      <span>Policy firewall active</span>
      {!receiptChainValid ? (
        <span className="font-medium text-destructive">Receipt check failed</span>
      ) : null}
      <Button size="xs" variant="ghost" aria-label="Stop all agents" onClick={stopAll}>
        Stop all
      </Button>
    </div>
  );
}
