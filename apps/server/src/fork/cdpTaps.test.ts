import { describe, expect, it } from "vite-plus/test";

import { registerServerCdpTap, serverCdpSessionOpened, type ServerCdpSession } from "./cdpTaps.ts";

const session: ServerCdpSession = {
  send: async () => undefined,
  on: () => undefined,
  off: () => undefined,
};

const fakePage = () => {
  let close: (() => void) | undefined;
  return {
    once: (_event: "close", listener: () => void) => {
      close = listener;
    },
    close: () => close?.(),
  };
};

describe("server CDP taps", () => {
  it("attaches taps to live and new tabs, detaches on close, and survives a throwing tap", () => {
    const events: string[] = [];
    const page = fakePage();
    serverCdpSessionOpened({ threadId: "t1", tabId: "a" }, session, page);
    const stopBroken = registerServerCdpTap({
      name: "broken",
      attached: () => {
        throw new Error("tap failure");
      },
      detached: () => undefined,
    });
    const stop = registerServerCdpTap({
      name: "probe",
      attached: (tab) => events.push(`attach:${tab.tabId}`),
      detached: (tab) => events.push(`detach:${tab.tabId}`),
    });
    const second = fakePage();
    serverCdpSessionOpened({ threadId: "t1", tabId: "b" }, session, second);
    page.close();
    stop();
    stopBroken();
    expect(events).toEqual(["attach:a", "attach:b", "detach:a", "detach:b"]);
    second.close();
  });
});
