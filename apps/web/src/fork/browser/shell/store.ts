import type {
  BrowserItem,
  BrowserStoreEvent,
  BrowserStoreSnapshot,
  BrowserWindowState,
  Space,
  Split,
} from "@t3tools/contracts";

function upsertById<T>(
  current: readonly T[],
  incoming: readonly T[],
  id: (item: T) => string = (item) => (item as { readonly id: string }).id,
): T[] {
  const updates = new Map(incoming.map((item) => [id(item), item]));
  const seen = new Set<string>();
  const next = current.map((item) => {
    const itemId = id(item);
    if (!updates.has(itemId)) return item;
    seen.add(itemId);
    return updates.get(itemId) as T;
  });
  for (const item of incoming) if (!seen.has(id(item))) next.push(item);
  return next;
}

export function applyBrowserStoreEvent(
  snapshot: BrowserStoreSnapshot,
  event: BrowserStoreEvent,
): BrowserStoreSnapshot {
  let spaces = snapshot.spaces;
  let items = snapshot.items;
  let splits = snapshot.splits;
  let windows = snapshot.windows;
  let live = snapshot.live;
  for (const change of event.changes) {
    switch (change._tag) {
      case "SpacesUpserted":
        spaces = upsertById(spaces, change.spaces as Space[]);
        break;
      case "SpacesRemoved": {
        const removed = new Set(change.spaceIds);
        spaces = spaces.filter((space) => !removed.has(space.id));
        break;
      }
      case "ItemsUpserted":
        items = upsertById(items, change.items as BrowserItem[]);
        break;
      case "ItemsRemoved": {
        const removed = new Set(change.itemIds);
        items = items.filter((item) => !removed.has(item.id));
        live = live.filter((state) => !removed.has(state.itemId));
        break;
      }
      case "SplitsUpserted":
        splits = upsertById(splits, change.splits as Split[]);
        break;
      case "SplitsRemoved": {
        const removed = new Set(change.splitIds);
        splits = splits.filter((split) => !removed.has(split.id));
        break;
      }
      case "WindowsUpserted":
        windows = upsertById(windows, change.windows as BrowserWindowState[]);
        break;
      case "WindowsRemoved": {
        const removed = new Set(change.windowIds);
        windows = windows.filter((window) => !removed.has(window.id));
        break;
      }
      case "LiveUpserted":
        live = upsertById(live, change.live, (state) => state.itemId);
        break;
    }
  }
  return {
    ...snapshot,
    revision: event.revision,
    spaces: spaces.toSorted(sortByPosition),
    items: items.toSorted(sortByPosition),
    splits,
    windows,
    live,
  };
}

const sortByPosition = <T extends { readonly position: number }>(left: T, right: T) =>
  left.position - right.position;
