import type * as Electron from "electron";

const browserHosts = new Map<number, Electron.WebContents>();

/**
 * Records a fork browser or Little window's renderer, so the preview manager accepts guests it
 * hosts as it does the main window's.
 * @public
 */
export function registerBrowserHost(contents: Electron.WebContents): void {
  const id = contents.id;
  browserHosts.set(id, contents);
  contents.once("destroyed", () => browserHosts.delete(id));
}

export function isBrowserHost(contents: Electron.WebContents | null | undefined): boolean {
  return contents != null && browserHosts.has(contents.id);
}

/** An IPC message from a browser window's own top frame, never from a frame inside it. */
export function isBrowserHostMainFrame(event: {
  readonly sender: { readonly id: number };
  readonly senderFrame?: unknown;
}): boolean {
  const contents = browserHosts.get(event.sender.id);
  return (
    contents !== undefined && !contents.isDestroyed() && contents.mainFrame === event.senderFrame
  );
}
