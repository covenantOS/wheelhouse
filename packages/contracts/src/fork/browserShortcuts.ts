import type { BrowserShellCommand } from "./browser.ts";

export interface ShortcutKeyEvent {
  readonly key: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}

/**
 * The browser's window shortcuts, one table for the renderer and for the main process that
 * forwards them while a page has focus. Cmd is the modifier on a Mac, Ctrl everywhere else.
 */
export function browserShortcutFor(
  event: ShortcutKeyEvent,
  isMac: boolean,
): BrowserShellCommand | null {
  if (event.alt) return null;
  if (event.key === "Tab") {
    if (!event.ctrl || event.meta) return null;
    return event.shift ? "previous-tab" : "next-tab";
  }
  const primary = isMac ? event.meta : event.ctrl;
  const other = isMac ? event.ctrl : event.meta;
  if (!primary || other) return null;
  const key = event.key.toLowerCase();
  if (/^[1-9]$/.test(key) && !event.shift) return `select-space-${key}` as BrowserShellCommand;
  if (event.shift) {
    switch (key) {
      case "t":
        return "reopen-closed-tab";
      case "c":
        return "copy-url";
      case "b":
        return "toggle-sidebar";
      case "a":
        return "toggle-agent-panel";
      default:
        return null;
    }
  }
  switch (key) {
    case "t":
      return "new-tab";
    case "l":
      return "open-location";
    case "k":
      return "command-bar";
    case "w":
      return "close-tab";
    case "s":
      return "toggle-sidebar";
    default:
      return null;
  }
}
