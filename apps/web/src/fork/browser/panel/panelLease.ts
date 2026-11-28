import type {
  AgentLeaseId,
  BrowserItemId,
  BrowserThreadRef,
  LendTabInput,
  TabLeaseMode,
} from "@t3tools/contracts";

export interface HeldPanelLease {
  readonly leaseId: AgentLeaseId;
  readonly itemId: BrowserItemId;
  readonly thread: BrowserThreadRef;
  readonly mode: TabLeaseMode;
}

export interface PanelLeasePlan {
  readonly lend: LendTabInput | null;
  readonly returns: ReadonlyArray<HeldPanelLease>;
}

const NO_ACTION: PanelLeasePlan = { lend: null, returns: [] };

function covers(held: HeldPanelLease, want: LendTabInput): boolean {
  if (held.itemId !== want.itemId) return false;
  if (held.thread.threadId !== want.thread.threadId) return false;
  if (held.thread.environmentId !== want.thread.environmentId) return false;
  return held.mode === "act" || want.mode === "read";
}

/**
 * A lease is taken as soon as the draft points at the tab, so it exists before the message is
 * sent. It stays through the agent's turn, because the draft empties on send and the agent still
 * needs the tab. Leases for tabs the draft no longer wants go back once the thread is idle and
 * the grace period has passed.
 */
export function planPanelLeases(input: {
  readonly held: ReadonlyArray<HeldPanelLease>;
  readonly want: LendTabInput | null;
  readonly threadActive: boolean;
  readonly graceElapsed: boolean;
}): PanelLeasePlan {
  const { held, want } = input;
  const lend = want !== null && !held.some((lease) => covers(lease, want)) ? want : null;
  if (input.threadActive || !input.graceElapsed) {
    return lend === null ? NO_ACTION : { lend, returns: [] };
  }
  const returns = held.filter(
    (lease) => !(want !== null && lease.itemId === want.itemId && covers(lease, want)),
  );
  return { lend, returns };
}
