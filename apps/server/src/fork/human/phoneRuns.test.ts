import { expect, it } from "@effect/vitest";

import { phoneRuns } from "./phoneRuns.ts";

const display = { label: "Claude on Lewis", providerKind: null, environmentInitial: "L" };

it("lists lent tabs and background tabs with the asks waiting on each thread", () => {
  const runs = phoneRuns(
    {
      leases: [
        {
          leaseId: "lease-1",
          itemId: "item-1",
          tabId: "tab-1",
          mode: "act",
          state: "human-control",
          principal: {
            _tag: "OutsideClient",
            clientId: "c1",
            clientName: "Claude",
            machine: null,
            mirrorThreadId: "mirror-1",
          },
          display,
          grantedAt: "2026-11-17T07:00:00.000Z",
          lastAgentInputAt: null,
          driving: true,
        },
      ],
      backgroundTabs: [
        {
          tabId: "tab-2",
          threadId: "thread-2",
          spaceId: null,
          profileId: "p1",
          title: "Reviews",
          origin: null,
          display,
          driving: false,
        },
      ],
    } as never,
    [{ threadId: "thread-2" }, { threadId: "thread-2" }, { threadId: "other" }] as never,
  );
  expect(runs.map((run) => [run.threadId, run.leaseId, run.waitingAsks, run.humanControl])).toEqual(
    [
      ["mirror-1", "lease-1", 0, true],
      ["thread-2", null, 2, false],
    ],
  );
});
