import type { LendTabInput, SlpBrowserBridge } from "@t3tools/contracts";

import { requestPanelLend, returnPanelLend } from "./lendAdapter.ts";
import { planPanelLeases, type HeldPanelLease } from "./panelLease.ts";

const PANEL_RELEASE_GRACE_MS = 2_000;

export interface PanelLeaseUpdate {
  readonly bridge: SlpBrowserBridge | undefined;
  readonly want: LendTabInput | null;
  readonly threadActive: boolean;
  readonly revoked: boolean;
  readonly onLendFailed: (reason: string) => void;
}

export class PanelLeaseController {
  private held: HeldPanelLease[] = [];
  private readonly inflight = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private latest: PanelLeaseUpdate | null = null;
  private disposed = false;

  update(next: PanelLeaseUpdate): void {
    this.latest = next;
    this.clearTimer();
    this.run(next.revoked);
    this.scheduleRelease();
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimer();
    const latest = this.latest;
    if (latest === null || latest.threadActive) return;
    for (const lease of this.held) void returnPanelLend(latest.bridge, lease.leaseId);
    this.held = [];
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }

  private scheduleRelease(): void {
    const latest = this.latest;
    if (latest === null || this.disposed) return;
    if (latest.revoked || latest.want !== null || latest.threadActive) return;
    if (this.held.length === 0) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.run(true);
    }, PANEL_RELEASE_GRACE_MS);
  }

  private run(graceElapsed: boolean): void {
    const latest = this.latest;
    if (latest === null) return;
    const plan = planPanelLeases({
      held: this.held,
      want: latest.want,
      threadActive: latest.threadActive,
      graceElapsed,
    });
    for (const lease of plan.returns) {
      this.held = this.held.filter((candidate) => candidate.leaseId !== lease.leaseId);
      void returnPanelLend(latest.bridge, lease.leaseId);
    }
    const lend = plan.lend;
    if (lend === null) return;
    const key = `${lend.itemId}:${lend.mode}`;
    if (this.inflight.has(key)) return;
    this.inflight.add(key);
    void requestPanelLend(latest.bridge, lend).then((result) => {
      this.inflight.delete(key);
      if (result._tag === "failed") {
        latest.onLendFailed(result.reason);
        return;
      }
      if (result._tag !== "lent") return;
      this.takeLease(lend, result.lease.leaseId);
    });
  }

  private takeLease(lend: LendTabInput, leaseId: HeldPanelLease["leaseId"]): void {
    const latest = this.latest;
    if (latest === null) return;
    const replaced = this.held.find(
      (candidate) => candidate.itemId === lend.itemId && candidate.leaseId !== leaseId,
    );
    if (replaced !== undefined) void returnPanelLend(latest.bridge, replaced.leaseId);
    this.held = [
      ...this.held.filter((candidate) => candidate.itemId !== lend.itemId),
      { leaseId, itemId: lend.itemId, thread: lend.thread, mode: lend.mode },
    ];
    if (this.disposed) {
      if (!latest.threadActive) this.dispose();
      return;
    }
    this.scheduleRelease();
  }
}
