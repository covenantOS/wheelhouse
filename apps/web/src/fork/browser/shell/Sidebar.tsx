/* oxlint-disable shadcn/no-unknown-classes -- Arc sidebar layout is defined in browserShell.css. */
import type {
  BrowserItem,
  BrowserItemId,
  BrowserStoreSnapshot,
  MoveItemInput,
  Space,
  SpaceId,
  Split,
  SlpBrowserBridge,
} from "@t3tools/contracts";
import {
  Archive,
  BookOpen,
  BriefcaseBusiness,
  ChevronDown,
  ChevronRight,
  Code2,
  Columns2,
  FlaskConical,
  Folder,
  GripVertical,
  Headphones,
  House,
  MoreHorizontal,
  Plus,
  Radio,
  Search,
  Settings2,
  Layers2,
  Users,
  Zap,
  X,
} from "lucide-react";
import {
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
  type ReactNode,
  type TouchEvent,
  type WheelEvent,
} from "react";

import { Button } from "~/components/ui/button";
import { PAPER_PRESETS } from "../../design/color";
import { cn } from "~/lib/utils";

import { ITEM_DRAG_MIME, itemDisplayTitle, readLiveFolderMetadata } from "./types";
import { AppsRailMount } from "./mountPoints";
import { useShellItemSlots } from "./slotsContext";

interface SidebarProps {
  readonly bridge: SlpBrowserBridge;
  readonly snapshot: BrowserStoreSnapshot;
  readonly activeSpace: Space;
  readonly activeItemId: BrowserItemId | null;
  readonly hiddenItemId?: BrowserItemId | null;
  readonly onActivateItem: (itemId: BrowserItemId) => void;
  readonly onActivateSpace: (spaceId: SpaceId) => void;
  readonly onNewTab: () => void;
  readonly onSplit: (item: BrowserItem) => void;
  readonly reportError: (error: unknown) => void;
  readonly appsRail?: ReactNode;
  readonly toolbar?: ReactNode;
  readonly leaving?: boolean;
  readonly onSwipeSpace?: (direction: 1 | -1) => void;
}

const SWIPE_TRIGGER_PX = 48;
const SWIPE_COOLDOWN_MS = 420;

export function Sidebar({
  bridge,
  snapshot,
  activeSpace,
  activeItemId,
  hiddenItemId = null,
  onActivateItem,
  onActivateSpace,
  onNewTab,
  onSplit,
  reportError,
  appsRail,
  toolbar,
  leaving = false,
  onSwipeSpace,
}: SidebarProps) {
  const [spaceEditor, setSpaceEditor] = useState<"create" | "edit" | null>(null);
  const favorites = snapshot.items
    .filter((item) => item.kind === "favorite" && item.profileId === activeSpace.profileId)
    .toSorted(byPosition);
  const pinned = snapshot.items.filter(
    (item) => item.kind !== "favorite" && item.kind !== "today" && item.spaceId === activeSpace.id,
  );
  const today = snapshot.items
    .filter(
      (item) =>
        item.kind === "today" && item.spaceId === activeSpace.id && item.id !== hiddenItemId,
    )
    .toSorted(byPosition);
  const splits = snapshot.splits.filter((split) => split.spaceId === activeSpace.id);
  const splitItemIds = new Set(splits.flatMap((split) => split.paneItemIds));
  const [touchStart, setTouchStart] = useState<number | null>(null);
  const swipe = useRef({ total: 0, lockedUntil: 0 });
  const onWheel = (event: WheelEvent<HTMLElement>) => {
    if (!onSwipeSpace || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
    const now = event.timeStamp;
    if (now < swipe.current.lockedUntil) return;
    swipe.current.total += event.deltaX;
    if (Math.abs(swipe.current.total) < SWIPE_TRIGGER_PX) return;
    const direction = swipe.current.total > 0 ? 1 : -1;
    swipe.current = { total: 0, lockedUntil: now + SWIPE_COOLDOWN_MS };
    onSwipeSpace(direction);
  };

  const move = async (input: MoveItemInput) => {
    try {
      await bridge.moveItem(input);
    } catch (error) {
      reportError(error);
    }
  };
  const draggedItemId = (event: DragEvent) =>
    event.dataTransfer.getData(ITEM_DRAG_MIME) as BrowserItemId;
  const allowDrop = (event: DragEvent) => {
    if (event.dataTransfer.types.includes(ITEM_DRAG_MIME)) event.preventDefault();
  };

  return (
    <aside
      className={cn("slp-sidebar", leaving && "is-leaving")}
      aria-label="Browser sidebar"
      onWheel={onWheel}
    >
      {toolbar}
      <div className="slp-sidebar-scroll">
        <AppsRailMount>{appsRail}</AppsRailMount>
        <section
          className="slp-sidebar-section slp-favorites-section"
          aria-label="Favorites"
          onDragOver={allowDrop}
          onDrop={(event) => {
            const itemId = draggedItemId(event);
            if (!itemId) return;
            event.preventDefault();
            void move({
              itemId,
              kind: "favorite",
              spaceId: null,
              profileId: activeSpace.profileId,
              parentId: null,
              index: favorites.length,
            });
          }}
        >
          <div className="slp-favorites-grid">
            {favorites.map((item, index) => (
              <FavoriteButton
                key={item.id}
                item={item}
                active={item.id === activeItemId}
                onActivate={() => onActivateItem(item.id)}
                onDragStart={(event) => startDrag(event, item.id)}
                onDrop={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  const id = draggedItemId(event);
                  if (id && id !== item.id)
                    void move({
                      itemId: id,
                      kind: "favorite",
                      spaceId: null,
                      profileId: activeSpace.profileId,
                      parentId: null,
                      index,
                    });
                }}
                allowDrop={allowDrop}
              />
            ))}
          </div>
        </section>

        <div className="slp-space-heading">
          <SpaceGlyph space={activeSpace} size="large" />
          <div>
            <strong>{activeSpace.name}</strong>
            <span>{profileLabel(activeSpace.profileId)}</span>
          </div>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`Edit ${activeSpace.name} space`}
            onClick={() => setSpaceEditor(spaceEditor === "edit" ? null : "edit")}
          >
            <Settings2 />
          </Button>
        </div>

        <section className="slp-sidebar-section slp-pinned-section" aria-label="Pinned tabs">
          <div
            className="slp-tree"
            onDragOver={allowDrop}
            onDrop={(event) => {
              const itemId = draggedItemId(event);
              if (!itemId) return;
              event.preventDefault();
              void move({
                itemId,
                kind: "pinned",
                spaceId: activeSpace.id,
                parentId: null,
                index: pinned.filter((item) => item.parentId === null).length,
              });
            }}
          >
            {pinned
              .filter((item) => item.parentId === null)
              .map((item) => (
                <PinnedNode
                  key={item.id}
                  item={item}
                  allPinned={pinned}
                  depth={0}
                  activeItemId={activeItemId}
                  bridge={bridge}
                  onActivateItem={onActivateItem}
                  onMove={move}
                  allowDrop={allowDrop}
                  reportError={reportError}
                />
              ))}
          </div>
        </section>

        <section className="slp-sidebar-section slp-today-section" aria-label="Today">
          <div className="slp-section-label-row">
            <SectionLabel label="Today" />
            {today.length > 0 ? (
              <button
                type="button"
                className="slp-section-action"
                onClick={() =>
                  void bridge
                    .archiveItems({ itemIds: today.map((item) => item.id) })
                    .catch(reportError)
                }
              >
                Archive all
              </button>
            ) : null}
          </div>
          <div
            className="slp-today-list"
            onDragOver={allowDrop}
            onDrop={(event) => {
              const itemId = draggedItemId(event);
              if (!itemId) return;
              event.preventDefault();
              void move({
                itemId,
                kind: "today",
                spaceId: activeSpace.id,
                parentId: null,
                index: today.length,
              });
            }}
          >
            <button
              type="button"
              className="slp-new-tab-row"
              aria-label="New tab"
              aria-keyshortcuts="Control+T"
              onClick={onNewTab}
            >
              <Plus aria-hidden="true" />
              <span>New tab</span>
              <kbd>Ctrl T</kbd>
            </button>
            {splits.map((split) => (
              <SplitSidebarRow
                key={split.id}
                split={split}
                snapshot={snapshot}
                activeItemId={activeItemId}
                onActivateItem={onActivateItem}
              />
            ))}
            {today
              .filter((item) => !splitItemIds.has(item.id))
              .map((item, index) => (
                <BrowserItemRow
                  key={item.id}
                  item={item}
                  active={item.id === activeItemId}
                  onActivate={() => onActivateItem(item.id)}
                  onArchive={() =>
                    void bridge.archiveItems({ itemIds: [item.id] }).catch(reportError)
                  }
                  onSplit={() => onSplit(item)}
                  draggable
                  onDragStart={(event) => startDrag(event, item.id)}
                  onDragOver={allowDrop}
                  onDrop={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    const id = draggedItemId(event);
                    if (id && id !== item.id) {
                      if (event.altKey)
                        onSplit(snapshot.items.find((candidate) => candidate.id === id) ?? item);
                      else
                        void move({
                          itemId: id,
                          kind: "today",
                          spaceId: activeSpace.id,
                          parentId: null,
                          index,
                        });
                    }
                  }}
                />
              ))}
          </div>
        </section>
      </div>

      {spaceEditor ? (
        <SpaceEditor
          key={spaceEditor === "edit" ? activeSpace.id : "create"}
          mode={spaceEditor}
          space={activeSpace}
          onClose={() => setSpaceEditor(null)}
          onSubmit={async (values) => {
            try {
              if (spaceEditor === "create") {
                const created = await bridge.createSpace(values);
                setSpaceEditor(null);
                onActivateSpace(created.id);
              } else {
                await bridge.updateSpace({ spaceId: activeSpace.id, ...values });
                setSpaceEditor(null);
              }
            } catch (error) {
              reportError(error);
            }
          }}
        />
      ) : null}

      <div
        className="slp-space-switcher"
        role="tablist"
        aria-label="Spaces"
        onTouchStart={(event) => setTouchStart(event.changedTouches[0]?.clientX ?? null)}
        onTouchEnd={(event: TouchEvent) => {
          if (touchStart === null) return;
          const distance = (event.changedTouches[0]?.clientX ?? touchStart) - touchStart;
          setTouchStart(null);
          if (Math.abs(distance) < 48) return;
          const currentIndex = snapshot.spaces.findIndex((space) => space.id === activeSpace.id);
          const nextIndex = Math.max(
            0,
            Math.min(snapshot.spaces.length - 1, currentIndex + (distance < 0 ? 1 : -1)),
          );
          const next = snapshot.spaces[nextIndex];
          if (next && next.id !== activeSpace.id) onActivateSpace(next.id);
        }}
      >
        <div className="slp-space-switcher-icons">
          {snapshot.spaces.toSorted(byPosition).map((space, index) => (
            <button
              type="button"
              role="tab"
              aria-selected={space.id === activeSpace.id}
              aria-label={`${space.name}, Ctrl ${index + 1}`}
              className={cn("slp-space-switch", space.id === activeSpace.id && "is-active")}
              key={space.id}
              onClick={() => onActivateSpace(space.id)}
              onDragOver={allowDrop}
              onDrop={(event) => {
                event.preventDefault();
                const id = draggedItemId(event);
                const dragged = snapshot.items.find((item) => item.id === id);
                if (!dragged) return;
                void move({
                  itemId: dragged.id,
                  kind: dragged.kind === "today" ? "today" : "pinned",
                  spaceId: space.id,
                  parentId: null,
                  index: 0,
                });
              }}
            >
              <SpaceGlyph space={space} />
            </button>
          ))}
          <button
            type="button"
            className="slp-space-switch slp-add-space"
            aria-label="New space"
            onClick={() => setSpaceEditor(spaceEditor === "create" ? null : "create")}
          >
            <Plus />
          </button>
        </div>
      </div>
    </aside>
  );
}

function SectionLabel({ label }: { readonly label: string }) {
  return <h2 className="slp-section-label">{label}</h2>;
}

function FavoriteButton(props: {
  readonly item: BrowserItem;
  readonly active: boolean;
  readonly onActivate: () => void;
  readonly onDragStart: (event: DragEvent<HTMLButtonElement>) => void;
  readonly onDrop: (event: DragEvent<HTMLButtonElement>) => void;
  readonly allowDrop: (event: DragEvent<HTMLButtonElement>) => void;
}) {
  const { item, active, onActivate, onDragStart, onDrop, allowDrop } = props;
  return (
    <button
      type="button"
      className={cn("slp-favorite", active && "is-active")}
      aria-label={itemDisplayTitle(item)}
      aria-current={active ? "page" : undefined}
      draggable
      onClick={onActivate}
      onDragStart={onDragStart}
      onDrop={onDrop}
      onDragOver={allowDrop}
    >
      <ItemFavicon item={item} size="large" />
    </button>
  );
}

function PinnedNode(props: {
  readonly item: BrowserItem;
  readonly allPinned: readonly BrowserItem[];
  readonly depth: number;
  readonly activeItemId: BrowserItemId | null;
  readonly bridge: SlpBrowserBridge;
  readonly onActivateItem: (itemId: BrowserItemId) => void;
  readonly onMove: (input: MoveItemInput) => Promise<void>;
  readonly allowDrop: (event: DragEvent) => void;
  readonly reportError: (error: unknown) => void;
}) {
  const { tabBadge, folderRows } = useShellItemSlots();
  const {
    item,
    allPinned,
    depth,
    activeItemId,
    bridge,
    onActivateItem,
    onMove,
    allowDrop,
    reportError,
  } = props;
  const children = allPinned
    .filter((candidate) => candidate.parentId === item.id)
    .toSorted(byPosition);
  const isFolder = item.kind === "folder";
  const liveFolder = isFolder ? readLiveFolderMetadata(item) : null;
  return (
    <div className="slp-pinned-node">
      <div
        className={cn("slp-pinned-row-wrap", item.id === activeItemId && "is-active")}
        style={{ paddingInlineStart: depth * 12 }}
        draggable
        onDragStart={(event) => startDrag(event, item.id)}
        onDragOver={allowDrop}
        onDrop={(event) => {
          event.preventDefault();
          event.stopPropagation();
          const draggedId = event.dataTransfer.getData(ITEM_DRAG_MIME) as BrowserItemId;
          const dragged = allPinned.find((candidate) => candidate.id === draggedId);
          if (!draggedId || draggedId === item.id || (isFolder && dragged?.parentId === item.id))
            return;
          if (isFolder && isDescendant(allPinned, item.id, draggedId)) return;
          void onMove({
            itemId: draggedId,
            kind: isFolder ? "pinned" : (dragged?.kind ?? "pinned"),
            parentId: isFolder ? item.id : item.parentId,
            index: isFolder ? children.length : item.position,
          });
        }}
      >
        <GripVertical className="slp-row-grip" aria-hidden="true" />
        <button
          type="button"
          className="slp-item-main"
          aria-current={item.id === activeItemId ? "page" : undefined}
          aria-expanded={isFolder ? !item.collapsed : undefined}
          onClick={() => {
            if (isFolder)
              void bridge
                .updateItem({ itemId: item.id, collapsed: !item.collapsed })
                .catch(reportError);
            else onActivateItem(item.id);
          }}
        >
          {isFolder ? (
            <>
              {item.collapsed ? (
                <ChevronRight className="slp-folder-chevron" />
              ) : (
                <ChevronDown className="slp-folder-chevron" />
              )}
              {liveFolder ? <Radio data-live-folder="true" /> : <Folder />}
            </>
          ) : (
            <ItemFavicon item={item} />
          )}
          <span>{itemDisplayTitle(item)}</span>
          {liveFolder ? <span className="slp-live-dot" aria-label="Live folder" /> : null}
          {isFolder ? null : tabBadge?.(item.id)}
        </button>
        {!isFolder ? (
          <button
            type="button"
            className="slp-row-more"
            aria-label={`Reset ${itemDisplayTitle(item)}`}
            onClick={() => void bridge.resetItemToPinnedUrl({ itemId: item.id }).catch(reportError)}
          >
            <MoreHorizontal />
          </button>
        ) : null}
      </div>
      {isFolder && !item.collapsed ? (
        <>
          {children.map((child) => (
            <PinnedNode {...props} key={child.id} item={child} depth={depth + 1} />
          ))}
          {folderRows === undefined ? null : (
            <div
              className="slp-folder-rows"
              data-folder-id={item.id}
              style={{ paddingInlineStart: (depth + 1) * 12 }}
            >
              {folderRows(item)}
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}

function BrowserItemRow(props: {
  readonly item: BrowserItem;
  readonly active: boolean;
  readonly onActivate: () => void;
  readonly onArchive: () => void;
  readonly onSplit: () => void;
  readonly draggable?: boolean;
  readonly onDragStart?: (event: DragEvent<HTMLDivElement>) => void;
  readonly onDragOver?: (event: DragEvent<HTMLDivElement>) => void;
  readonly onDrop?: (event: DragEvent<HTMLDivElement>) => void;
}) {
  const { item, active, onActivate, onArchive, onSplit, ...dragProps } = props;
  const { tabBadge } = useShellItemSlots();
  return (
    <div className={cn("slp-item-row", active && "is-active")} {...dragProps}>
      <GripVertical className="slp-row-grip" aria-hidden="true" />
      <button
        type="button"
        className="slp-item-main"
        aria-current={active ? "page" : undefined}
        onClick={onActivate}
      >
        <ItemFavicon item={item} />
        <span>{itemDisplayTitle(item)}</span>
        {tabBadge?.(item.id)}
      </button>
      <div className="slp-row-actions">
        <button type="button" aria-label={`Split with ${itemDisplayTitle(item)}`} onClick={onSplit}>
          <Columns2 />
        </button>
        <button type="button" aria-label={`Archive ${itemDisplayTitle(item)}`} onClick={onArchive}>
          <Archive />
        </button>
      </div>
    </div>
  );
}

function SplitSidebarRow(props: {
  readonly split: Split;
  readonly snapshot: BrowserStoreSnapshot;
  readonly activeItemId: BrowserItemId | null;
  readonly onActivateItem: (itemId: BrowserItemId) => void;
}) {
  const { split, snapshot, activeItemId, onActivateItem } = props;
  const items = split.paneItemIds
    .map((id) => snapshot.items.find((item) => item.id === id))
    .filter((item) => item !== undefined);
  const active = split.paneItemIds.includes(activeItemId as BrowserItemId);
  const first = items[0];
  if (!first) return null;
  return (
    <div className={cn("slp-item-row slp-split-row", active && "is-active")}>
      <button type="button" className="slp-item-main" onClick={() => onActivateItem(first.id)}>
        <Columns2 />
        <span>{items.map(itemDisplayTitle).join(" + ")}</span>
        <small>{items.length}</small>
      </button>
    </div>
  );
}

export function ItemFavicon({
  item,
  size = "default",
}: {
  readonly item: BrowserItem;
  readonly size?: "default" | "large";
}) {
  const sources = faviconSources(item);
  return (
    <span className={cn("slp-favicon", size === "large" && "is-large")}>
      <span className="slp-favicon-letter" aria-hidden="true">
        {faviconLetter(item)}
      </span>
      {sources.length === 0 ? null : <FaviconImage key={sources.join(" ")} sources={sources} />}
    </span>
  );
}

function FaviconImage({ sources }: { readonly sources: readonly string[] }) {
  const [index, setIndex] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const src = sources[index];
  if (src === undefined) return null;
  return (
    <img
      src={src}
      alt=""
      draggable={false}
      referrerPolicy="no-referrer"
      data-loaded={loaded || undefined}
      onLoad={(event) => setLoaded(event.currentTarget.naturalWidth > 1)}
      onError={() => {
        setLoaded(false);
        setIndex(index + 1);
      }}
    />
  );
}

function itemHost(item: BrowserItem): string | null {
  if (!item.url) return null;
  try {
    const parsed = new URL(item.url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

function faviconSources(item: BrowserItem): string[] {
  const sources: string[] = [];
  if (item.faviconUrl) sources.push(item.faviconUrl);
  if (item.url) {
    try {
      const parsed = new URL(item.url);
      if (parsed.protocol === "https:" || parsed.protocol === "http:")
        sources.push(`${parsed.origin}/favicon.ico`);
    } catch {
      return sources;
    }
  }
  return sources;
}

function faviconLetter(item: BrowserItem): string {
  const title = itemDisplayTitle(item);
  const source = title.trim().length > 0 && title !== item.url ? title : (itemHost(item) ?? title);
  return (source.match(/[\p{L}\p{N}]/u)?.[0] ?? "·").toUpperCase();
}

const SPACE_ICONS = {
  book: BookOpen,
  briefcase: BriefcaseBusiness,
  code: Code2,
  flask: FlaskConical,
  headphones: Headphones,
  home: House,
  layers: Layers2,
  search: Search,
  users: Users,
  zap: Zap,
} satisfies Record<string, typeof BookOpen>;

function SpaceGlyph({
  space,
  size = "default",
}: {
  readonly space: Space;
  readonly size?: "default" | "large";
}) {
  const icon = space.icon;
  const emoji = icon && /\p{Extended_Pictographic}/u.test(icon);
  const NamedIcon = icon && !emoji ? SPACE_ICONS[icon as keyof typeof SPACE_ICONS] : undefined;
  return (
    <span
      className={cn("slp-space-glyph", size === "large" && "is-large")}
      style={{ "--slp-glyph-color": space.color ?? "#5865d8" } as React.CSSProperties}
    >
      {NamedIcon ? (
        <NamedIcon />
      ) : emoji ? (
        <span role="img" aria-hidden="true">
          {icon}
        </span>
      ) : icon === null ? (
        <Layers2 />
      ) : (
        <span className="slp-space-monogram">{space.name.slice(0, 1)}</span>
      )}
    </span>
  );
}

function SpaceEditor(props: {
  readonly mode: "create" | "edit";
  readonly space: Space;
  readonly onClose: () => void;
  readonly onSubmit: (values: { name: string; icon: string; color: string }) => Promise<void>;
}) {
  const { mode, space, onClose, onSubmit } = props;
  const [name, setName] = useState(mode === "edit" ? space.name : "");
  const [icon, setIcon] = useState(mode === "edit" ? (space.icon ?? "") : "✦");
  const [color, setColor] = useState(mode === "edit" ? (space.color ?? "#5865d8") : "#5865d8");
  const [saving, setSaving] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || !icon.trim()) return;
    setSaving(true);
    await onSubmit({ name: name.trim(), icon: icon.trim(), color }).finally(() => setSaving(false));
  };
  return (
    <form className="slp-space-editor" onSubmit={(event) => void submit(event)}>
      <div className="slp-space-editor-heading">
        <strong>{mode === "create" ? "New space" : "Space settings"}</strong>
        <button type="button" aria-label="Close space settings" onClick={onClose}>
          <X />
        </button>
      </div>
      <label>
        Name
        <input
          autoFocus
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Space name"
          maxLength={64}
        />
      </label>
      <div className="slp-space-editor-fields">
        <label>
          Icon
          <input value={icon} onChange={(event) => setIcon(event.target.value)} maxLength={8} />
        </label>
        <label>
          Theme
          <input type="color" value={color} onChange={(event) => setColor(event.target.value)} />
        </label>
      </div>
      <div className="slp-space-swatches" role="radiogroup" aria-label="Paper colors">
        {PAPER_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            role="radio"
            aria-checked={color.toLowerCase() === preset.hex}
            aria-label={preset.name}
            className="slp-space-swatch"
            style={{ "--slp-swatch": preset.hex } as React.CSSProperties}
            onClick={() => setColor(preset.hex)}
          />
        ))}
      </div>
      <Button type="submit" size="sm" disabled={!name.trim() || !icon.trim() || saving}>
        {mode === "create" ? "Create space" : "Save"}
      </Button>
    </form>
  );
}

function startDrag(event: DragEvent, id: BrowserItemId) {
  event.dataTransfer.setData(ITEM_DRAG_MIME, id);
  event.dataTransfer.effectAllowed = "move";
}

function isDescendant(
  items: readonly BrowserItem[],
  folderId: BrowserItemId,
  itemId: BrowserItemId,
): boolean {
  let current = items.find((item) => item.id === itemId)?.parentId;
  while (current) {
    if (current === folderId) return true;
    current = items.find((item) => item.id === current)?.parentId ?? null;
  }
  return false;
}

function profileLabel(profileId: string) {
  return profileId === "default" ? "Shared profile" : profileId.replaceAll("-", " ");
}

const byPosition = <T extends { readonly position: number }>(left: T, right: T) =>
  left.position - right.position;
