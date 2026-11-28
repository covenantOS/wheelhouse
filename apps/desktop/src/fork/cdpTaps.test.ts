import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  cdpDomainStatus,
  claimCdpDomain,
  desktopCdpAttached,
  desktopCdpDetached,
  registerDesktopCdpTap,
} from "./cdpTaps.ts";

const WEB_CONTENTS = 41;

type AnyClaim =
  | (() => void)
  | { ok: true; release: () => void; ready: Promise<boolean> }
  | { ok: false };

const claimNetwork = (owner: string) => {
  const claim = claimCdpDomain(WEB_CONTENTS, "Network", owner) as unknown as AnyClaim;
  if (typeof claim === "function")
    return { ok: true as const, release: claim, ready: Promise.resolve(true) };
  return claim;
};

const releaseOf = (owner: string) => {
  const claim = claimNetwork(owner);
  return claim.ok ? claim.release : () => undefined;
};

const failingDebugger = () => {
  const reached: string[] = [];
  let failEnable = true;
  const debuggee = {
    sendCommand: (method: string) => {
      reached.push(method);
      if (method === "Network.enable" && failEnable) {
        failEnable = false;
        return Promise.reject(new Error("Target closed"));
      }
      return Promise.resolve({});
    },
  };
  return { reached, debuggee: debuggee as unknown as Electron.Debugger };
};

const fakeDebugger = () => {
  const reached: string[] = [];
  const debuggee = {
    sendCommand: (method: string, _params?: Record<string, unknown>, sessionId?: string) => {
      reached.push(sessionId === undefined ? method : `${sessionId}:${method}`);
      return Promise.resolve({});
    },
  };
  return { reached, debuggee: debuggee as unknown as Electron.Debugger };
};

afterEach(() => desktopCdpDetached(WEB_CONTENTS));

describe("CDP domain claims", () => {
  it("enables Network on the first claim and disables it after the last release", () => {
    const { reached, debuggee } = fakeDebugger();
    desktopCdpAttached(WEB_CONTENTS, debuggee);
    const releaseTap = releaseOf("netTap");
    const releaseSecondary = releaseOf("secondary");
    expect(reached).toEqual(["Network.enable"]);
    releaseTap();
    releaseTap();
    expect(reached).toEqual(["Network.enable"]);
    releaseSecondary();
    expect(reached).toEqual(["Network.enable", "Network.disable"]);
  });

  it("keeps Network on for a client that enabled it after the tap did", async () => {
    const { reached, debuggee } = fakeDebugger();
    desktopCdpAttached(WEB_CONTENTS, debuggee);
    const release = releaseOf("netTap");
    await debuggee.sendCommand("Network.enable", {});
    release();
    expect(reached).toEqual(["Network.enable", "Network.enable"]);
    await debuggee.sendCommand("Network.disable", {});
    expect(reached).toEqual(["Network.enable", "Network.enable", "Network.disable"]);
  });

  it("holds a client's disable while a tap still claims the domain", async () => {
    const { reached, debuggee } = fakeDebugger();
    desktopCdpAttached(WEB_CONTENTS, debuggee);
    await debuggee.sendCommand("Network.enable", {});
    const release = releaseOf("netTap");
    await debuggee.sendCommand("Network.disable", {});
    expect(reached).toEqual(["Network.enable"]);
    release();
    expect(reached).toEqual(["Network.enable", "Network.disable"]);
  });

  it("counts a tap's own Network.enable through its send as a claim", async () => {
    const { reached, debuggee } = fakeDebugger();
    let tapSend: ((method: string) => Promise<unknown>) | null = null;
    const unregister = registerDesktopCdpTap({
      name: "secondary-test",
      attached: (_id, send) => {
        tapSend = send;
      },
      message: () => undefined,
      detached: () => undefined,
    });
    desktopCdpAttached(WEB_CONTENTS, debuggee);
    const release = releaseOf("netTap");
    await tapSend!("Network.enable");
    release();
    expect(reached).not.toContain("Network.disable");
    unregister();
  });

  it("leaves session-scoped commands alone and restores the debugger on detach", async () => {
    const { reached, debuggee } = fakeDebugger();
    const original = debuggee.sendCommand;
    desktopCdpAttached(WEB_CONTENTS, debuggee);
    releaseOf("netTap");
    await debuggee.sendCommand("Network.disable", {}, "child");
    expect(reached).toContain("child:Network.disable");
    desktopCdpDetached(WEB_CONTENTS);
    expect(debuggee.sendCommand).toBe(original);
  });

  it("ignores a release from before a reattach", () => {
    const { reached, debuggee } = fakeDebugger();
    desktopCdpAttached(WEB_CONTENTS, debuggee);
    const stale = releaseOf("netTap");
    desktopCdpDetached(WEB_CONTENTS);
    desktopCdpAttached(WEB_CONTENTS, debuggee);
    releaseOf("netTap");
    stale();
    expect(reached.filter((method) => method === "Network.disable")).toEqual([]);
  });

  it("keeps two claims with the same owner as independent references", () => {
    const { reached, debuggee } = fakeDebugger();
    desktopCdpAttached(WEB_CONTENTS, debuggee);
    const first = releaseOf("netTap");
    const second = releaseOf("netTap");
    first();
    expect(reached).toEqual(["Network.enable"]);
    second();
    expect(reached).toEqual(["Network.enable", "Network.disable"]);
  });

  it("counts each ordinary client's enable as its own claim", async () => {
    const { reached, debuggee } = fakeDebugger();
    desktopCdpAttached(WEB_CONTENTS, debuggee);
    await debuggee.sendCommand("Network.enable", {});
    await debuggee.sendCommand("Network.enable", {});
    const release = releaseOf("netTap");
    release();
    await debuggee.sendCommand("Network.disable", {});
    expect(reached.filter((method) => method === "Network.disable")).toEqual([]);
    await debuggee.sendCommand("Network.disable", {});
    expect(reached.filter((method) => method === "Network.disable")).toEqual(["Network.disable"]);
  });

  it("releases a claim whose enable failed and retries on the next claim", async () => {
    const { reached, debuggee } = failingDebugger();
    desktopCdpAttached(WEB_CONTENTS, debuggee);
    const failed = claimNetwork("netTap");
    expect(failed.ok).toBe(true);
    expect(failed.ok && (await failed.ready)).toBe(false);
    expect(cdpDomainStatus(WEB_CONTENTS).networkClaims).toBe(0);
    const retry = claimNetwork("netTap");
    expect(retry.ok && (await retry.ready)).toBe(true);
    expect(reached).toEqual(["Network.enable", "Network.enable"]);
    if (retry.ok) retry.release();
    expect(reached).toEqual(["Network.enable", "Network.enable", "Network.disable"]);
  });

  it("refuses claims when the wrapper could not install", () => {
    const reached: string[] = [];
    const debuggee = {};
    Object.defineProperty(debuggee, "sendCommand", {
      value: (method: string) => {
        reached.push(method);
        return Promise.resolve({});
      },
      writable: false,
    });
    desktopCdpAttached(WEB_CONTENTS, debuggee as unknown as Electron.Debugger);
    const claim = claimNetwork("netTap");
    expect(claim.ok).toBe(false);
    expect(reached).toEqual([]);
    expect(cdpDomainStatus(WEB_CONTENTS).refusals["not-intercepting"]).toBeGreaterThan(0);
  });

  it("refuses claims once another client replaced the wrapper", () => {
    const { reached, debuggee } = fakeDebugger();
    desktopCdpAttached(WEB_CONTENTS, debuggee);
    const captured = debuggee.sendCommand;
    (debuggee as unknown as { sendCommand: unknown }).sendCommand = (...args: unknown[]) =>
      (captured as (...rest: unknown[]) => Promise<unknown>)(...args);
    const claim = claimNetwork("netTap");
    expect(claim.ok).toBe(false);
    expect(reached).toEqual([]);
  });
});
