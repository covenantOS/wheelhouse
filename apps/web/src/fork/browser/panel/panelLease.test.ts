import {
  AgentLeaseId,
  BrowserItemId,
  EnvironmentId,
  ThreadId,
  type LendTabInput,
} from "@t3tools/contracts";
import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { planPanelLeases, type HeldPanelLease } from "./panelLease.ts";

const thread = {
  environmentId: Schema.decodeSync(EnvironmentId)("env-browser"),
  threadId: Schema.decodeSync(ThreadId)("thread-panel-1"),
};
const itemA = Schema.decodeSync(BrowserItemId)("item-a");
const itemB = Schema.decodeSync(BrowserItemId)("item-b");

const want = (itemId: typeof itemA, mode: "read" | "act"): LendTabInput => ({
  itemId,
  thread,
  mode,
  fromPanel: true,
});
const decodeLeaseId = Schema.decodeSync(AgentLeaseId);
const held = (itemId: typeof itemA, mode: "read" | "act", id = "lease-1"): HeldPanelLease => ({
  leaseId: decodeLeaseId(id),
  itemId,
  thread,
  mode,
});

describe("panel leases", () => {
  it("lends as soon as the draft points at the tab", () => {
    const plan = planPanelLeases({
      held: [],
      want: want(itemA, "read"),
      threadActive: false,
      graceElapsed: false,
    });
    expect(plan.lend).toEqual(want(itemA, "read"));
    expect(plan.returns).toEqual([]);
  });

  it("keeps the lease while the agent works, after the draft is cleared by the send", () => {
    const plan = planPanelLeases({
      held: [held(itemA, "read")],
      want: null,
      threadActive: true,
      graceElapsed: true,
    });
    expect(plan).toEqual({ lend: null, returns: [] });
  });

  it("returns the lease once the thread is idle and the grace period has passed", () => {
    const lease = held(itemA, "read");
    const early = planPanelLeases({
      held: [lease],
      want: null,
      threadActive: false,
      graceElapsed: false,
    });
    const late = planPanelLeases({
      held: [lease],
      want: null,
      threadActive: false,
      graceElapsed: true,
    });
    expect(early.returns).toEqual([]);
    expect(late.returns).toEqual([lease]);
  });

  it("upgrades a read lease to act and does not downgrade an act lease", () => {
    const upgrade = planPanelLeases({
      held: [held(itemA, "read")],
      want: want(itemA, "act"),
      threadActive: false,
      graceElapsed: false,
    });
    const keep = planPanelLeases({
      held: [held(itemA, "act")],
      want: want(itemA, "read"),
      threadActive: false,
      graceElapsed: true,
    });
    expect(upgrade.lend?.mode).toBe("act");
    expect(keep).toEqual({ lend: null, returns: [] });
  });

  it("lends a second tab during a turn without touching the first", () => {
    const first = held(itemA, "read");
    const plan = planPanelLeases({
      held: [first],
      want: want(itemB, "read"),
      threadActive: true,
      graceElapsed: false,
    });
    expect(plan.lend?.itemId).toBe(itemB);
    expect(plan.returns).toEqual([]);
  });

  it("returns the old tab and keeps the wanted one when idle", () => {
    const old = held(itemA, "read", "lease-old");
    const current = held(itemB, "read", "lease-new");
    const plan = planPanelLeases({
      held: [old, current],
      want: want(itemB, "read"),
      threadActive: false,
      graceElapsed: true,
    });
    expect(plan.returns).toEqual([old]);
    expect(plan.lend).toBeNull();
  });
});
