import { describe, expect, it, vi } from "vite-plus/test";

import {
  desktopCdpAttached,
  desktopCdpDetached,
  desktopCdpMessage,
  registerDesktopCdpTap,
} from "./cdpTaps.ts";

const WEB_CONTENTS = 63;

const PIXEL_COMMANDS = [
  "Page.captureScreenshot",
  "Page.startScreencast",
  "Page.printToPDF",
  "HeadlessExperimental.beginFrame",
];

const debuggee = (frozen = false) => {
  const sendCommand = vi.fn(async () => ({}));
  const target = { sendCommand } as unknown as Electron.Debugger;
  return { sendCommand, target: frozen ? Object.freeze(target) : target };
};

const tapOn = (frozen = false) => {
  const live = debuggee(frozen);
  const messages: Array<{ method: string; params: Record<string, unknown> }> = [];
  let send: ((method: string, params?: Record<string, unknown>) => Promise<unknown>) | null = null;
  const unregister = registerDesktopCdpTap({
    name: "pixels-test",
    attached: (_id, sender) => {
      send = sender;
    },
    message: (_id, method, params) => {
      messages.push({ method, params });
    },
    detached: () => undefined,
  });
  desktopCdpAttached(WEB_CONTENTS, live.target);
  return {
    live,
    messages,
    send: () => send!,
    done: () => {
      desktopCdpDetached(WEB_CONTENTS);
      unregister();
    },
  };
};

describe("taps never receive pixels", () => {
  it("withholds screencast frames from every tap and still delivers other events", () => {
    const tap = tapOn();
    desktopCdpMessage(WEB_CONTENTS, "Page.screencastFrame", { sessionId: 1, data: "RAW" });
    desktopCdpMessage(WEB_CONTENTS, "Runtime.bindingCalled", { name: "b" });
    expect(tap.messages.map((message) => message.method)).toEqual(["Runtime.bindingCalled"]);
    expect(JSON.stringify(tap.messages)).not.toContain("RAW");
    tap.done();
  });

  it.each(PIXEL_COMMANDS)(
    "refuses %s on a tap's sender without touching the debugger",
    async (method) => {
      const tap = tapOn();
      await expect(tap.send()(method, {})).rejects.toThrow(/pixel gate/);
      expect(tap.live.sendCommand).not.toHaveBeenCalledWith(method, expect.anything());
      tap.done();
    },
  );

  it.each(PIXEL_COMMANDS)("refuses %s when the sender could not be wrapped", async (method) => {
    const tap = tapOn(true);
    await expect(tap.send()(method, {})).rejects.toThrow(/pixel gate/);
    expect(tap.live.sendCommand).not.toHaveBeenCalled();
    tap.done();
  });

  it("still passes every other command", async () => {
    const tap = tapOn();
    await tap.send()("Runtime.evaluate", { expression: "1" });
    expect(tap.live.sendCommand).toHaveBeenCalledWith("Runtime.evaluate", { expression: "1" });
    tap.done();
  });
});
