import type { AgentActivitySnapshot, HumanPhoneRun } from "@t3tools/contracts";

import type { PendingAsk } from "./HumanService.ts";

export const phoneRuns = (
  activity: AgentActivitySnapshot,
  waiting: ReadonlyArray<PendingAsk>,
): ReadonlyArray<HumanPhoneRun> => {
  const asksFor = (threadId: string | null) =>
    threadId === null ? 0 : waiting.filter((entry) => entry.threadId === threadId).length;
  const leases = activity.leases.map((lease): HumanPhoneRun => {
    const threadId = String(
      lease.principal._tag === "Thread" ? lease.principal.threadId : lease.principal.mirrorThreadId,
    );
    return {
      key: lease.leaseId,
      label: lease.display.label,
      threadId,
      leaseId: lease.leaseId,
      tabId: lease.tabId,
      driving: lease.driving,
      humanControl: lease.state === "human-control",
      waitingAsks: asksFor(threadId),
    };
  });
  const background = activity.backgroundTabs.map((tab): HumanPhoneRun => ({
    key: `${tab.threadId}:${tab.tabId}`,
    label: tab.display.label,
    threadId: tab.threadId,
    leaseId: null,
    tabId: tab.tabId,
    driving: tab.driving,
    humanControl: false,
    waitingAsks: asksFor(tab.threadId),
  }));
  return [...leases, ...background];
};
