import type { AgentGrant } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { grantAllowLabel, grantStateLabel } from "./grantLabels";

const grant = (overrides: Partial<AgentGrant>): AgentGrant => ({
  clientId: "agent-1" as AgentGrant["clientId"],
  clientName: "Claude Code",
  machine: null,
  mirrorThreadId: null,
  state: "stopped",
  awaitingApproval: false,
  approvedAt: "2026-11-16T00:00:00.000Z",
  lastUsedAt: null,
  ...overrides,
});

describe("grant labels", () => {
  it("a sign-in the user never allowed waits for the first Allow", () => {
    const waiting = grant({ awaitingApproval: true });
    expect(grantStateLabel(waiting)).toBe("Waiting for you to allow");
    expect(grantAllowLabel(waiting)).toBe("Allow");
  });

  it("an allowed pairing sign-in with no machine is Stopped, and offers Allow again", () => {
    const stopped = grant({ machine: null, awaitingApproval: false });
    expect(grantStateLabel(stopped)).toBe("Stopped");
    expect(grantAllowLabel(stopped)).toBe("Allow again");
  });

  it("a stopped agent on a named machine is Stopped even when its marker is set", () => {
    const stopped = grant({ machine: "Lewis", awaitingApproval: false });
    expect(grantStateLabel(stopped)).toBe("Stopped");
    expect(grantAllowLabel(stopped)).toBe("Allow again");
  });

  it("an agent paused by an unexpected restart waits for Resume", () => {
    const paused = grant({ pausedReason: "unexpected-restart" });
    expect(grantStateLabel(paused)).toBe("Waiting for you to resume after an unexpected restart");
    expect(grantAllowLabel(paused)).toBe("Resume");
  });

  it("allowed and revoked grants use their state names", () => {
    expect(grantStateLabel(grant({ state: "active" }))).toBe("Allowed");
    expect(grantStateLabel(grant({ state: "revoked" }))).toBe("Revoked");
    expect(grantAllowLabel(grant({ state: "revoked" }))).toBe("Allow again");
  });
});
