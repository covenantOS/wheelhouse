import { BrowserWindowId } from "@t3tools/contracts";
import { Schema } from "effect";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  installAskAgentRelay,
  publishAskAgent,
  restorePendingAskAgent,
  subscribeAskAgent,
  takePendingAskAgent,
} from "./askAgent.ts";

const first = Schema.decodeSync(BrowserWindowId)("window-first");
const second = Schema.decodeSync(BrowserWindowId)("window-second");

describe("ask agent", () => {
  it("holds the text for the window that asked until its panel takes it", () => {
    publishAskAgent({ windowId: first, text: "book a table" });

    expect(takePendingAskAgent(second)).toBeNull();
    expect(takePendingAskAgent(first)).toBe("book a table");
    expect(takePendingAskAgent(first)).toBeNull();
  });

  it("ignores blank text and wakes listeners for real text", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeAskAgent(listener);
    publishAskAgent({ windowId: first, text: "   " });
    publishAskAgent({ windowId: first, text: "plan my week" });
    unsubscribe();

    expect(listener).toHaveBeenCalledExactlyOnceWith({ windowId: first, text: "plan my week" });
    expect(takePendingAskAgent(first)).toBe("plan my week");
  });

  it("keeps text a panel could not use yet", () => {
    restorePendingAskAgent(first, "try again");
    expect(takePendingAskAgent(first)).toBe("try again");
  });

  it("turns the shell's window event into a request", () => {
    const target = new EventTarget();
    installAskAgentRelay(target as unknown as Window);
    target.dispatchEvent(
      new CustomEvent("slp-browser:ask-agent", {
        detail: { windowId: first, sourceItemId: null, text: "summarize this tab" },
      }),
    );

    expect(takePendingAskAgent(first)).toBe("summarize this tab");
  });
});
