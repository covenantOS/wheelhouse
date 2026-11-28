/* oxlint-disable shadcn/no-unknown-classes -- Agent indicator classes are defined in the Carbon Copy design stylesheets. */
import type {
  AgentHandoff,
  AgentLease,
  AgentLendRequest,
  BrowserItemId,
  SlpBrowserBridge,
} from "@t3tools/contracts";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { AgentRing } from "../../design/primitives/AgentGlow";

import { chipCopy, leaseForItem, lendRequestCopy } from "./agentActivity.logic";
import { defaultAgentBridge, useAgentActivity, useAgentRequests } from "./agentActivityStore";
import { AgentAvatar } from "./TabAgentBadge";

const run = (work: Promise<unknown>, onError?: (error: unknown) => void) => {
  void work.catch((error: unknown) => onError?.(error));
};

/** The carbon ring around a page an agent holds; its trace travels only while the agent acts. */
export function PageAgentRing(props: {
  readonly itemId: BrowserItemId | null;
  readonly bridge?: SlpBrowserBridge | undefined;
}) {
  const bridge = props.bridge ?? defaultAgentBridge();
  const lease = leaseForItem(useAgentActivity(bridge), props.itemId);
  if (lease === undefined) return null;
  const glow =
    lease.state === "human-control"
      ? "idle"
      : lease.driving && lease.state === "active"
        ? "acting"
        : "thinking";
  return (
    <div data-agent-state={lease.state} className="contents">
      <AgentRing state={glow} />
    </div>
  );
}

/** "Claude on Lewis is working · Take over · Stop", for the tab the window shows. */
function AgentWorkingChip(props: {
  readonly lease: AgentLease;
  readonly bridge: SlpBrowserBridge;
  readonly onError?: (error: unknown) => void;
}) {
  const { lease, bridge } = props;
  const copy = chipCopy(lease);
  return (
    <div role="status" className="slp-agent-row is-working">
      <AgentAvatar display={lease.display} driving={lease.driving && lease.state === "active"} />
      <div className="slp-agent-row-text">
        <strong>{copy.status}</strong>
      </div>
      <div className="slp-agent-row-actions">
        {copy.primary === null ? null : (
          <Button
            size="xs"
            variant="ghost"
            onClick={() =>
              run(
                copy.primary?.action === "handBack"
                  ? bridge.handBack({ leaseId: lease.leaseId })
                  : copy.primary?.action === "reloadForAgent"
                    ? bridge.reloadForAgent({ leaseId: lease.leaseId })
                    : bridge.takeOver({ leaseId: lease.leaseId }),
                props.onError,
              )
            }
          >
            {copy.primary.label}
          </Button>
        )}
        <button
          type="button"
          className="slp-agent-stop"
          onClick={() => run(bridge.stopLease({ leaseId: lease.leaseId }), props.onError)}
        >
          Stop
        </button>
      </div>
    </div>
  );
}

function HandoffBanner(props: {
  readonly handoff: AgentHandoff;
  readonly bridge: SlpBrowserBridge;
  readonly onError?: (error: unknown) => void;
}) {
  const { handoff, bridge } = props;
  const resolve = (outcome: "done" | "cancelled") =>
    run(bridge.resolveHandoff({ handoffId: handoff.handoffId, outcome }), props.onError);
  return (
    <div role="alert" className="slp-agent-row is-handoff">
      <AgentAvatar display={handoff.display} driving={false} />
      <p className="slp-agent-row-text">
        <strong>{handoff.display.label}</strong>
        <span>{handoff.message}</span>
      </p>
      <div className="slp-agent-row-actions">
        <Button size="xs" onClick={() => resolve("done")}>
          Done
        </Button>
        <Button size="xs" variant="ghost" onClick={() => resolve("cancelled")}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function LendRequestPrompt(props: {
  readonly request: AgentLendRequest;
  readonly title: string;
  readonly bridge: SlpBrowserBridge;
  readonly onError?: (error: unknown) => void;
}) {
  const { request, bridge } = props;
  const [answering, setAnswering] = useState(false);
  const respond = (approve: boolean, remember: boolean) => {
    setAnswering(true);
    run(
      bridge
        .respondToLendRequest({ requestId: request.requestId, approve, remember })
        .finally(() => setAnswering(false)),
      props.onError,
    );
  };
  return (
    <div
      role="alertdialog"
      aria-label={lendRequestCopy(request, props.title)}
      className="slp-agent-row is-request"
    >
      <AgentAvatar display={request.display} driving={false} />
      <div className="slp-agent-row-text">
        <strong>{lendRequestCopy(request, props.title)}</strong>
        {request.reason === null ? null : <span>{request.reason}</span>}
      </div>
      <div className="slp-agent-row-actions">
        <Button
          size="xs"
          variant="ghost"
          disabled={answering}
          onClick={() => respond(false, false)}
        >
          Deny
        </Button>
        {request.replacesLeaseId === null ? (
          <Button
            size="xs"
            variant="outline"
            disabled={answering}
            onClick={() => respond(true, true)}
          >
            Always allow
          </Button>
        ) : null}
        <Button size="xs" disabled={answering} onClick={() => respond(true, false)}>
          Allow
        </Button>
      </div>
    </div>
  );
}

/**
 * Everything an agent shows over the page in one browser window: the chip for the tab on
 * screen, handoffs for it, and lend requests. Mount in the shell's `agentIndicators` slot.
 */
export function AgentIndicators(props: {
  readonly activeItemId: BrowserItemId | null;
  readonly titleFor: (itemId: BrowserItemId) => string;
  readonly bridge?: SlpBrowserBridge | undefined;
  readonly onError?: (error: unknown) => void;
}) {
  const bridge = props.bridge ?? defaultAgentBridge();
  const activity = useAgentActivity(bridge);
  const requests = useAgentRequests(bridge);
  if (bridge === undefined) return null;
  const lease = leaseForItem(activity, props.activeItemId);
  const handoffs = requests.handoffs.filter(
    (handoff) => handoff.itemId === null || handoff.itemId === props.activeItemId,
  );
  if (lease === undefined && handoffs.length === 0 && requests.lendRequests.length === 0)
    return null;
  return (
    <div className="wh slp-agent-strip">
      {lease === undefined ? null : (
        <AgentWorkingChip
          lease={lease}
          bridge={bridge}
          {...(props.onError ? { onError: props.onError } : {})}
        />
      )}
      {handoffs.map((handoff) => (
        <HandoffBanner
          key={handoff.handoffId}
          handoff={handoff}
          bridge={bridge}
          {...(props.onError ? { onError: props.onError } : {})}
        />
      ))}
      {requests.lendRequests.map((request) => (
        <LendRequestPrompt
          key={request.requestId}
          request={request}
          title={props.titleFor(request.itemId)}
          bridge={bridge}
          {...(props.onError ? { onError: props.onError } : {})}
        />
      ))}
    </div>
  );
}
