import { describe, expect, it } from "vite-plus/test";

import {
  defaultFor,
  escalationAtMs,
  escalationDelayMs,
  freshestDevice,
  PRESENCE_FRESHNESS_MS,
  routeAsk,
} from "./routing.ts";

const NOW = 1_800_000_000_000;

describe("human routing", () => {
  it("sends the ask to the device Will touched last", () => {
    const decision = routeAsk({
      presence: [
        { device: "browser", lastInputAt: NOW - 60_000 },
        { device: "phone", lastInputAt: NOW - 5_000 },
      ],
      askedAtMs: NOW,
      nowMs: NOW,
      urgency: "normal",
    });
    expect(decision.device).toBe("phone");
    expect(decision.escalated).toBe(false);
    expect(decision.reason).toBe("presence");
  });

  it("falls back to the browser when no device has fresh presence", () => {
    const decision = routeAsk({
      presence: [{ device: "phone", lastInputAt: NOW - PRESENCE_FRESHNESS_MS - 1 }],
      askedAtMs: NOW,
      nowMs: NOW,
      urgency: "normal",
    });
    expect(decision.device).toBe("browser");
    expect(decision.reason).toBe("default-device");
  });

  it("escalates to the phone after 60 seconds", () => {
    const decision = routeAsk({
      presence: [{ device: "browser", lastInputAt: NOW }],
      askedAtMs: NOW - 60_000,
      nowMs: NOW,
      urgency: "normal",
    });
    expect(decision.device).toBe("phone");
    expect(decision.escalated).toBe(true);
    expect(decision.reason).toBe("phone-escalation");
  });

  it("keeps a high-urgency ask on the phone from the start", () => {
    expect(escalationDelayMs("high")).toBe(0);
    const decision = routeAsk({
      presence: [{ device: "browser", lastInputAt: NOW }],
      askedAtMs: NOW,
      nowMs: NOW,
      urgency: "high",
    });
    expect(decision.device).toBe("phone");
    expect(decision.escalated).toBe(true);
  });

  it("waits longer for a low-urgency ask", () => {
    expect(escalationDelayMs("low")).toBeGreaterThan(escalationDelayMs("normal"));
    expect(escalationAtMs(NOW, "normal")).toBe(NOW + 60_000);
  });

  it("ignores presence older than the freshness window", () => {
    const freshest = freshestDevice(
      [
        { device: "browser", lastInputAt: NOW - PRESENCE_FRESHNESS_MS - 1 },
        { device: "t3", lastInputAt: NOW - 1_000 },
      ],
      NOW,
    );
    expect(freshest?.device).toBe("t3");
  });

  it("gives every kind a default so a timeout is an answer", () => {
    expect(defaultFor({ _tag: "Confirm" })).toBe(false);
    expect(defaultFor({ _tag: "Text", multiline: false })).toBe("");
    expect(defaultFor({ _tag: "Number", min: 3, max: null })).toBe(3);
    expect(defaultFor({ _tag: "Number", min: null, max: null })).toBe(0);
    expect(defaultFor({ _tag: "Form", schema: {} })).toEqual({});
    expect(defaultFor({ _tag: "ApproveBatch", rows: [] })).toBe("skip");
    expect(defaultFor({ _tag: "Review", view: "diff", content: null })).toBeNull();
    expect(
      defaultFor({
        _tag: "Choice",
        options: [
          { id: "owner", label: "Owner" },
          { id: "manager", label: "Manager" },
        ],
        multiple: false,
      }),
    ).toBe("owner");
  });
});
