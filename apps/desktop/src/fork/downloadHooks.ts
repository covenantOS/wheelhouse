/**
 * Download hooks: `DesktopBrowserHost.placeDownload` reports each agent-tab download it placed,
 * and the sorter registers here to file it under the client, project and kind folders on finish.
 */
export interface AgentDownloadPlaced {
  readonly webContentsId: number;
  readonly item: Electron.DownloadItem;
}

type DownloadHook = (event: AgentDownloadPlaced) => void;

const hooks = new Set<DownloadHook>();

/** @public */
export function onAgentDownloadPlaced(hook: DownloadHook): () => void {
  hooks.add(hook);
  return () => {
    hooks.delete(hook);
  };
}

export function agentDownloadPlaced(
  source: Electron.WebContents,
  item: Electron.DownloadItem,
): void {
  for (const hook of hooks) {
    try {
      hook({ webContentsId: source.id, item });
    } catch {
      continue;
    }
  }
}
