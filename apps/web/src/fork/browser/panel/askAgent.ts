import type { BrowserWindowId } from "@t3tools/contracts";

import { SLP_BROWSER_ASK_AGENT_EVENT, type AskAgentEventDetail } from "../shell/types.ts";

export interface AskAgentRequest {
  readonly windowId: BrowserWindowId | null;
  readonly text: string;
}

type AskAgentListener = (request: AskAgentRequest) => void;

const busListeners = new Set<AskAgentListener>();
const pendingByWindow = new Map<string, string>();

const ANY_WINDOW = "*";

function pendingKey(windowId: BrowserWindowId | null): string {
  return windowId ?? ANY_WINDOW;
}

export function publishAskAgent(request: AskAgentRequest): void {
  if (request.text.trim().length === 0) return;
  pendingByWindow.set(pendingKey(request.windowId), request.text);
  for (const listener of busListeners) listener(request);
}

export function subscribeAskAgent(listener: AskAgentListener): () => void {
  busListeners.add(listener);
  return () => {
    busListeners.delete(listener);
  };
}

/** The text an "Ask agent" left for a panel that was closed or had no thread when it arrived. */
export function takePendingAskAgent(windowId: BrowserWindowId): string | null {
  const own = pendingByWindow.get(windowId);
  if (own !== undefined) {
    pendingByWindow.delete(windowId);
    return own;
  }
  const any = pendingByWindow.get(ANY_WINDOW);
  if (any !== undefined) {
    pendingByWindow.delete(ANY_WINDOW);
    return any;
  }
  return null;
}

/** Puts text back without waking listeners, for a panel that could not use it yet. */
export function restorePendingAskAgent(windowId: BrowserWindowId, text: string): void {
  pendingByWindow.set(windowId, text);
}

let relayInstalled = false;

/**
 * Listens for the shell's "Ask agent" window event for as long as the renderer lives. The shell
 * opens the panel and fires the event in the same breath, so the panel is often not mounted yet;
 * the text waits here until it is.
 */
export function installAskAgentRelay(
  target: Pick<Window, "addEventListener" | "removeEventListener"> | undefined = typeof window ===
  "undefined"
    ? undefined
    : window,
): void {
  if (relayInstalled || target === undefined) return;
  relayInstalled = true;
  target.addEventListener(SLP_BROWSER_ASK_AGENT_EVENT, (event) => {
    const detail = (event as CustomEvent<AskAgentEventDetail>).detail;
    if (detail === undefined) return;
    publishAskAgent({ windowId: detail.windowId, text: detail.text });
  });
}
