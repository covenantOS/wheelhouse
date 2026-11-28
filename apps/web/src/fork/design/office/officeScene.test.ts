import { describe, expect, it } from "vite-plus/test";

import {
  YOUR_INBOX,
  seatPosition,
  stateLabel,
  waitingCount,
  workerPosition,
  type OfficeWorker,
} from "./officeScene";

const worker = (overrides: Partial<OfficeWorker>): OfficeWorker => ({
  id: "w",
  name: "Claude Code",
  model: "Opus 5.5",
  room: "pc",
  seat: 1,
  state: "working",
  color: "#4152d6",
  screen: "#e0a400",
  task: "Quote form",
  ...overrides,
});

describe("office scene", () => {
  it("seats a working agent at its desk", () => {
    const agent = worker({});
    const seat = seatPosition(agent);
    expect(workerPosition(agent, 3)).toEqual({ x: seat.x, y: seat.y + 28, walking: false });
  });

  it("walks an agent that waits on you to your inbox and stops there", () => {
    const agent = worker({ state: "waiting", walkStart: 1 });
    expect(workerPosition(agent, 0.5).walking).toBe(false);
    expect(workerPosition(agent, 2).walking).toBe(true);
    const arrived = workerPosition(agent, 10);
    expect(arrived.walking).toBe(false);
    expect(arrived.x).toBeCloseTo(YOUR_INBOX.x - 44, 5);
    expect(arrived.y).toBeCloseTo(YOUR_INBOX.y + 40, 5);
  });

  it("counts down a rate limit in minutes and seconds and never goes negative", () => {
    const agent = worker({ state: "rateLimited", backInSeconds: 75 });
    expect(stateLabel(agent, 0)).toBe("Rate limited, back in 1:15");
    expect(stateLabel(agent, 70)).toBe("Rate limited, back in 0:05");
    expect(stateLabel(agent, 500)).toBe("Rate limited, back in 0:00");
  });

  it("puts the wake time on snoozed agents", () => {
    expect(stateLabel(worker({ state: "snoozed", wakeLabel: "2:30 PM" }))).toBe(
      "Snoozed until 2:30 PM",
    );
  });

  it("fills your inbox with every agent waiting on you", () => {
    expect(
      waitingCount([
        worker({ state: "waiting" }),
        worker({ state: "working" }),
        worker({ state: "waiting" }),
      ]),
    ).toBe(2);
  });
});
