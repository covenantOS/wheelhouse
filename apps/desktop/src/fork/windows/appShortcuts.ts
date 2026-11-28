export type AppShortcut =
  | "quit"
  | "settings"
  | "new-browser-window"
  | "new-little-window"
  | "mission-control";

export interface AppShortcutKey {
  readonly key: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}

/**
 * The application menu's chords, for a key pressed while a page guest has focus. Electron does
 * not run menu accelerators for keys a `<webview>` guest receives, so the guest's input hook
 * answers these itself. Cmd is the modifier on a Mac, Ctrl everywhere else.
 */
export function appShortcutFor(event: AppShortcutKey, isMac: boolean): AppShortcut | null {
  const primary = isMac ? event.meta : event.ctrl;
  const other = isMac ? event.ctrl : event.meta;
  if (!primary || other) return null;
  const key = event.key.toLowerCase();
  if (event.alt) return !event.shift && key === "n" ? "new-little-window" : null;
  if (event.shift) {
    if (key === "n") return "new-browser-window";
    if (key === "m") return "mission-control";
    return null;
  }
  if (key === "q") return "quit";
  if (key === ",") return "settings";
  return null;
}
