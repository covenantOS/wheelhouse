import { panelShareTriggered } from "./panelSend.ts";

export type PanelShareChoice = "auto" | "on" | "off";

const PIN_STORAGE_KEY = "slp-browser:panel-share-pinned";

export function resolveShareThisTab(input: {
  readonly choice: PanelShareChoice;
  readonly prompt: string;
}): boolean {
  if (input.choice === "on") return true;
  if (input.choice === "off") return false;
  return panelShareTriggered(input.prompt);
}

export function nextShareChoice(input: {
  readonly choice: PanelShareChoice;
  readonly prompt: string;
}): PanelShareChoice {
  return resolveShareThisTab(input) ? "off" : "on";
}

export function readPinnedShare(storage: Pick<Storage, "getItem"> | undefined): boolean {
  try {
    return storage?.getItem(PIN_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function writePinnedShare(
  storage: Pick<Storage, "setItem" | "removeItem"> | undefined,
  pinned: boolean,
): void {
  try {
    if (pinned) storage?.setItem(PIN_STORAGE_KEY, "1");
    else storage?.removeItem(PIN_STORAGE_KEY);
  } catch {
    return;
  }
}

export function readPanelStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}
