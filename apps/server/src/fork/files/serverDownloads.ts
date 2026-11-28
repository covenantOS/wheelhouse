/**
 * Download hooks for tabs the server's own browser runs (Lewis). `ServerBrowser.saveDownload`
 * reports each completed download here (one seam call); the files lane registers a sorter that
 * files a copy under the client, project and kind folders, the way the desktop sorter does for
 * agent tabs (`apps/desktop/src/fork/downloadHooks.ts`).
 */
export interface ServerDownloadSaved {
  readonly tabId: string;
  readonly fileName: string;
  readonly path: string;
  readonly sizeBytes: number;
  readonly url: string;
  readonly pageUrl: string;
}

type ServerDownloadHook = (event: ServerDownloadSaved) => void;

const hooks = new Set<ServerDownloadHook>();

/** @public */
export const onServerDownloadSaved = (hook: ServerDownloadHook): (() => void) => {
  hooks.add(hook);
  return () => {
    hooks.delete(hook);
  };
};

export const serverDownloadSaved = (event: ServerDownloadSaved): void => {
  for (const hook of hooks) {
    try {
      hook(event);
    } catch {
      continue;
    }
  }
};
