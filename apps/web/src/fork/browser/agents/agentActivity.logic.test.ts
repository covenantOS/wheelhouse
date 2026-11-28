import type {
  AgentActivitySnapshot,
  AgentAuditEntry,
  AgentHandoff,
  AgentLease,
  AgentLendRequest,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  agentCount,
  agentRows,
  applyRequestEvent,
  badgeInitial,
  chipCopy,
  EMPTY_REQUESTS,
  leaseForItem,
  stoppingCopy,
} from "./agentActivity.logic";
import {
  auditLine,
  corruptRecordsCopy,
  unknownOutcomesCopy,
  unsavedStopsCopy,
} from "./agentAudit.logic";

const display = { label: "Claude Code on Lewis", providerKind: null, environmentInitial: "L" };

const lease = (overrides: Partial<AgentLease> = {}): AgentLease =>
  ({
    leaseId: "lease-1",
    itemId: "item-1",
    tabId: "tab-1",
    mode: "act",
    state: "active",
    principal: {
      _tag: "OutsideClient",
      clientId: "client-1",
      clientName: "Claude Code",
      machine: "Lewis",
      mirrorThreadId: "mirror-1",
    },
    display,
    grantedAt: "2026-11-16T00:00:00.000Z",
    lastAgentInputAt: null,
    driving: false,
    ...overrides,
  }) as AgentLease;

describe("agent activity", () => {
  it("names the action the chip offers for each lease state", () => {
    expect(chipCopy(lease())).toEqual({
      status: "Claude Code on Lewis is working",
      primary: { label: "Take over", action: "takeOver" },
    });
    expect(chipCopy(lease({ state: "human-control" })).primary?.action).toBe("handBack");
    expect(chipCopy(lease({ mode: "read" }))).toEqual({
      status: "Claude Code on Lewis is reading",
      primary: null,
    });
  });

  it("fix5 R1: a lent page that predates its guard offers one click to let the agent use it", () => {
    expect(chipCopy(lease({ needsReload: true }))).toEqual({
      status: "Claude Code on Lewis can't click on this page until it reloads",
      primary: { label: "Let the agent use this tab", action: "reloadForAgent" },
    });
    expect(chipCopy(lease({ needsReload: true, state: "human-control" })).primary?.action).toBe(
      "handBack",
    );
  });

  it("puts driven tabs first and finds a lease by item", () => {
    const activity = {
      leases: [
        lease(),
        lease({ leaseId: "lease-2" as never, itemId: "item-2" as never, driving: true }),
      ],
      backgroundTabs: [],
    } as AgentActivitySnapshot;
    expect(agentRows(activity).map((row) => row.key)).toEqual(["lease:lease-2", "lease:lease-1"]);
    expect(leaseForItem(activity, "item-2" as never)?.leaseId).toBe("lease-2");
    expect(badgeInitial(display)).toBe("L");
  });

  it("keeps one entry per pending request and drops settled ones", () => {
    const request = { requestId: "request-1" } as AgentLendRequest;
    const handoff = { handoffId: "handoff-1" } as AgentHandoff;
    let state = applyRequestEvent(EMPTY_REQUESTS, { type: "lendRequest", request });
    state = applyRequestEvent(state, { type: "lendRequest", request });
    state = applyRequestEvent(state, { type: "handoff", handoff });
    expect(state.lendRequests).toHaveLength(1);
    state = applyRequestEvent(state, { type: "lendRequestSettled", requestId: "request-1" });
    state = applyRequestEvent(state, { type: "handoffSettled", handoffId: "handoff-1" });
    expect(state).toEqual(EMPTY_REQUESTS);
  });

  it("describes audit rows by operation and outcome", () => {
    const entry = {
      id: 1,
      at: "2026-11-16T12:30:00.000Z",
      operation: "tool-call",
      toolName: "browser_act",
      result: "denied",
      reason: "stopped_by_user",
      principalLabel: "Claude Code on Lewis",
      environmentId: null,
      threadId: null,
      clientId: null,
      itemId: null,
      origin: "https://mail.example.com",
    } as AgentAuditEntry;
    expect(auditLine(entry, "en-GB")).toMatchObject({
      action: "used browser_act",
      outcome: "denied: stopped_by_user",
      problem: true,
    });
    expect(
      auditLine({ ...entry, result: "unknown", reason: "outcome-unknown" }, "en-GB"),
    ).toMatchObject({ outcome: "outcome unknown, may have taken effect", problem: true });
    expect(unknownOutcomesCopy(undefined)).toBeNull();
    expect(unknownOutcomesCopy(2)).toBe(
      "2 agent actions ran when the app last closed and may have taken effect. Check the activity log.",
    );
    expect(unsavedStopsCopy(undefined)).toBeNull();
    expect(unsavedStopsCopy(1)).toBe(
      "A stop took effect now but could not be saved. Wheelhouse keeps retrying. If the app quits first, that agent stays paused until you resume it.",
    );
    expect(corruptRecordsCopy(0)).toBeNull();
    expect(corruptRecordsCopy(2)).toBe(
      "2 saved audit records were damaged and set aside. Clear the activity log to dismiss this.",
    );
  });
});

describe("a Stop the browser has not proven", () => {
  const stopping = (reason: "running-action" | "lend-in-progress" | "host-unresponsive") => ({
    threadId: "mirror-1",
    tabId: "tab-1",
    display,
    reason,
    since: "2026-11-16T00:00:00.000Z",
  });

  it("keeps the pill up while an agent's last action may still be running", () => {
    const activity = {
      leases: [],
      backgroundTabs: [],
      stopping: [stopping("running-action")],
    } as unknown as AgentActivitySnapshot;
    expect(agentCount(activity)).toBe(1);
  });

  it("says why, per reason, and that closing the tab ends it", () => {
    expect(stoppingCopy(stopping("running-action") as never)).toBe(
      "Its last action hasn't ended. You have the tab; closing it ends the action.",
    );
    expect(stoppingCopy(stopping("lend-in-progress") as never)).toBe(
      "The tab is still being handed over. Closing it ends that.",
    );
    expect(stoppingCopy(stopping("host-unresponsive") as never)).toBe(
      "The browser hasn't confirmed it stopped, so it may still be acting. Close the tab to end it.",
    );
  });

  it("never offers closing a tab for work that has no tab", () => {
    expect(stoppingCopy({ ...stopping("running-action"), tabId: null } as never)).toBe(
      "Its last request hasn't ended yet.",
    );
  });
});
