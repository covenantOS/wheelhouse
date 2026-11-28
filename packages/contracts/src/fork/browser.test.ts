import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { EnvironmentId } from "../baseSchemas.ts";
import { ComposerContextId, OrchestrationMessageContext } from "../composerContext.ts";
import {
  AgentAuditEntry,
  AgentLease,
  ArchiveAfterMs,
  asBrowserTabContextRecord,
  BROWSER_TAB_CONTEXT_HINT,
  BrowserItem,
  BrowserItemId,
  BrowserRequestTabInput,
  BrowserSettings,
  BrowserStoreEvent,
  BrowserStoreSnapshot,
  BrowserTabSleepState,
  BrowserTabsResult,
  BrowserWindowState,
  CreateItemInput,
  CreateSpaceInput,
  CreateSplitInput,
  DEFAULT_BROWSER_SETTINGS,
  makeBrowserTabContextRecord,
  SLP_BROWSER_EVENTS,
  SLP_BROWSER_INVOKE,
  slpBrowserEventListenerName,
  Space,
  Split,
  UpdateItemInput,
} from "./browser.ts";

const decodeEnvironmentId = Schema.decodeSync(EnvironmentId);
const decodeComposerContextId = Schema.decodeSync(ComposerContextId);
const decodeBrowserItemId = Schema.decodeSync(BrowserItemId);
const decodeRequestTabInput = Schema.decodeSync(BrowserRequestTabInput);
const decodeMessageContext = Schema.decodeUnknownSync(OrchestrationMessageContext);

const roundTrip = <S extends Schema.ConstraintCodec<unknown, unknown>>(
  schema: S,
  value: unknown,
) => {
  const decoded = Schema.decodeUnknownSync(schema)(value);
  expect(Schema.encodeSync(schema)(decoded)).toEqual(value);
  return decoded;
};

const rejects = (schema: Schema.ConstraintDecoder<unknown>, value: unknown) =>
  expect(() => Schema.decodeUnknownSync(schema)(value)).toThrow();

const space = {
  id: "space-work",
  name: "Work",
  icon: "💼",
  color: "#3355ff",
  profileId: "default",
  position: 1,
  archiveAfterMs: 43_200_000,
  searchEngine: "google",
  createdAt: "2026-11-16T12:00:00.000Z",
};

const item = {
  id: "item-1",
  kind: "pinned",
  spaceId: "space-work",
  profileId: null,
  liveFolder: null,
  parentId: null,
  position: 0.5,
  url: "https://mail.google.com/mail/u/0/#inbox",
  title: "Inbox",
  customTitle: null,
  faviconUrl: null,
  pinnedUrl: "https://mail.google.com/",
  keepAwake: false,
  collapsed: false,
  openerItemId: null,
  createdAt: "2026-11-16T12:00:00.000Z",
  lastShownAt: null,
  archivedAt: null,
};

const windowState = {
  id: "window-1",
  kind: "browser",
  bounds: { x: 0, y: 0, width: 1280, height: 800 },
  maximized: false,
  activeSpaceId: "space-work",
  activeItemId: "item-1",
  sidebarWidth: 240,
  sidebarCollapsed: false,
  panelOpen: true,
  panelWidth: 420,
  panelThread: { environmentId: "env-browser", threadId: "thread-panel" },
};

const threadPrincipal = {
  _tag: "Thread",
  environmentId: "env-browser",
  threadId: "thread-panel",
  providerInstanceId: null,
};

const display = { label: "Claude on Lewis", providerKind: "claudeAgent", environmentInitial: "L" };

describe("browser store schemas", () => {
  it("round trips spaces, items, splits and windows", () => {
    roundTrip(Space, space);
    roundTrip(BrowserItem, item);
    roundTrip(BrowserItem, { ...item, kind: "favorite", spaceId: null, profileId: "default" });
    roundTrip(BrowserItem, {
      ...item,
      kind: "folder",
      url: null,
      liveFolder: { provider: "github", query: "pull-requests" },
    });
    roundTrip(BrowserWindowState, windowState);
    roundTrip(BrowserWindowState, {
      ...windowState,
      kind: "little",
      bounds: null,
      panelThread: null,
    });
    roundTrip(Split, {
      id: "split-1",
      spaceId: "space-work",
      layout: "row",
      paneItemIds: ["item-1", "item-2"],
      ratios: [0.4, 0.6],
    });
    roundTrip(Split, {
      id: "split-2",
      spaceId: "space-work",
      layout: "grid",
      paneItemIds: ["item-1", "item-2", "item-3", "item-4"],
      ratios: [0.5, 0.5],
    });
  });

  it("rejects malformed splits, archive periods, ids and colors", () => {
    const split = {
      id: "split-1",
      spaceId: "space-work",
      layout: "row",
      paneItemIds: ["item-1", "item-2"],
      ratios: [0.4, 0.6],
    };
    rejects(Split, { ...split, paneItemIds: ["item-1", "item-1"] });
    rejects(Split, { ...split, ratios: [0.4, 0.4] });
    rejects(Split, { ...split, ratios: [1] });
    rejects(Split, { ...split, layout: "grid", ratios: [0.3, 0.3, 0.4] });
    rejects(Split, { ...split, paneItemIds: ["item-1"], ratios: [1] });
    rejects(ArchiveAfterMs, 1_000);
    rejects(Space, { ...space, id: "space with spaces" });
    rejects(Space, { ...space, color: "blue" });
  });

  it("keeps a sleeping tab's index inside its back stack", () => {
    const entry = { url: "https://example.com/", title: "Example" };
    roundTrip(BrowserTabSleepState, { entries: [entry, { ...entry, pageState: "AAA" }], index: 1 });
    rejects(BrowserTabSleepState, { entries: [entry], index: 1 });
    rejects(BrowserTabSleepState, { entries: [], index: 0 });
  });

  it("round trips a snapshot and a change event", () => {
    roundTrip(BrowserStoreSnapshot, {
      revision: 3,
      spaces: [space],
      items: [item],
      splits: [],
      windows: [windowState],
      live: [
        {
          itemId: "item-1",
          tabId: "preview-tab-1",
          windowId: "window-1",
          loading: false,
          audible: false,
          muted: false,
          canGoBack: true,
          canGoForward: false,
        },
      ],
    });
    roundTrip(BrowserStoreEvent, {
      revision: 4,
      changes: [
        { _tag: "ItemsUpserted", items: [item] },
        { _tag: "ItemsRemoved", itemIds: ["item-2"] },
        { _tag: "SpacesRemoved", spaceIds: [] },
      ],
    });
    rejects(BrowserStoreEvent, { revision: 0, changes: [] });
  });

  it("creates favorites without a space and everything else inside one", () => {
    roundTrip(CreateItemInput, { kind: "favorite", url: "https://github.com/" });
    roundTrip(CreateItemInput, { kind: "today", spaceId: "space-work" });
    rejects(CreateItemInput, { kind: "today" });
  });

  it("accepts a caller's own id on every create input", () => {
    roundTrip(CreateSpaceInput, { id: "space-synced", name: "Work" });
    roundTrip(CreateItemInput, { id: "item-synced", kind: "today", spaceId: "space-work" });
    roundTrip(CreateSplitInput, {
      id: "split-synced",
      spaceId: "space-work",
      paneItemIds: ["item-1", "item-2"],
    });
    rejects(CreateItemInput, { id: "", kind: "today", spaceId: "space-work" });
  });

  it("changes a live folder's query in place", () => {
    roundTrip(UpdateItemInput, {
      itemId: "item-1",
      liveFolder: { provider: "flow", query: "open tasks" },
    });
    roundTrip(UpdateItemInput, { itemId: "item-1", liveFolder: null });
  });

  it("ships defaults that satisfy the settings schema", () => {
    expect(roundTrip(BrowserSettings, DEFAULT_BROWSER_SETTINGS)).toEqual(DEFAULT_BROWSER_SETTINGS);
  });
});

describe("agent schemas", () => {
  it("round trips leases for local threads and outside clients", () => {
    const lease = {
      leaseId: "lease-1",
      itemId: "item-1",
      tabId: "preview-tab-1",
      mode: "act",
      state: "active",
      principal: threadPrincipal,
      display,
      grantedAt: "2026-11-16T12:00:00.000Z",
      lastAgentInputAt: null,
      driving: false,
    };
    roundTrip(AgentLease, lease);
    roundTrip(AgentLease, {
      ...lease,
      mode: "read",
      state: "human-control",
      principal: {
        _tag: "OutsideClient",
        clientId: "oauth-client-1",
        clientName: "Claude Code",
        machine: "linux-host",
        mirrorThreadId: "thread-mirror",
      },
    });
  });

  it("round trips audit rows", () => {
    roundTrip(AgentAuditEntry, {
      id: 7,
      at: "2026-11-16T12:00:00.000Z",
      operation: "tool-call",
      toolName: "browser_act",
      result: "stopped",
      reason: "stopped_by_user",
      principalLabel: "Claude on Lewis",
      environmentId: null,
      threadId: "thread-mirror",
      clientId: "oauth-client-1",
      itemId: "item-1",
      origin: "https://github.com",
    });
    roundTrip(AgentAuditEntry, {
      id: 8,
      at: "2026-11-16T12:00:00.000Z",
      operation: "tool-call",
      toolName: "browser_navigate",
      result: "unknown",
      reason: "outcome-unknown",
      principalLabel: "Claude Code",
      environmentId: "browser-environment",
      threadId: "thread-mirror",
      clientId: "oauth-client-1",
      itemId: null,
      origin: "http://[::1]:3000",
      tabId: "tab-1",
      actionClass: "act",
    });
  });

  it("rejects audit rows whose client-derived fields are unbounded or carry free text", () => {
    const decodeAudit = Schema.decodeUnknownSync(AgentAuditEntry);
    const valid = {
      id: 1,
      at: "2026-11-16T12:00:00.000Z",
      operation: "tool-call",
      toolName: "browser_act",
      result: "ok",
      reason: null,
      principalLabel: "Claude Code",
      environmentId: null,
      threadId: null,
      clientId: null,
      itemId: null,
      origin: null,
    };
    expect(() => decodeAudit(valid)).not.toThrow();
    for (const override of [
      { threadId: "t".repeat(129) },
      { threadId: "thread cookie=secret" },
      { clientId: "client\nsecret" },
      { environmentId: "env/../../etc" },
      { tabId: "tab with spaces" },
      { origin: "https://example.com/path?token=1" },
      { origin: "javascript:alert(1)" },
      { toolName: "browser_exfiltrate" },
    ])
      expect(() => decodeAudit({ ...valid, ...override })).toThrow();
  });

  it("reads 'current' as the current tab, not an item id", () => {
    expect(decodeRequestTabInput({ item: "current", mode: "read" }).item).toBe("current");
    roundTrip(BrowserRequestTabInput, { item: "item-1", mode: "act", reason: "Fill the form" });
  });

  it("round trips browser_tabs results with and without caller lends", () => {
    roundTrip(BrowserTabsResult, {
      spaces: [{ id: "space-work", name: "Work", profileId: "default", shownInWindow: true }],
      profiles: [{ id: "default", name: "Default", kind: "persistent" }],
      items: [
        {
          itemId: "item-1",
          spaceId: "space-work",
          kind: "pinned",
          title: "Inbox",
          origin: "https://mail.google.com",
          awake: true,
          shown: true,
          archived: false,
          leasedBy: display,
          leasedToCaller: true,
          tabId: "preview-tab-1",
          url: "https://mail.google.com/mail/u/0/",
        },
        {
          itemId: "item-2",
          spaceId: null,
          kind: "favorite",
          title: "GitHub",
          origin: "https://github.com",
          awake: false,
          shown: false,
          archived: false,
          leasedBy: null,
          leasedToCaller: false,
        },
      ],
      current: { windowId: "window-1", itemId: "item-1" },
    });
  });
});

describe("browser-tab composer context", () => {
  const record = makeBrowserTabContextRecord({
    contextId: decodeComposerContextId("ctx-tab-1"),
    label: "Inbox · mail.google.com",
    payload: {
      environmentId: decodeEnvironmentId("env-browser"),
      tabId: "preview-tab-1",
      itemId: decodeBrowserItemId("item-1"),
      spaceId: null,
      title: "Inbox",
      url: "https://mail.google.com/mail/u/0/",
      origin: "https://mail.google.com",
      mode: "read",
    },
  });

  it("survives a message context decode as a forward-compatible record", () => {
    const encoded = JSON.parse(JSON.stringify({ version: 1, records: [record] }));
    const context = decodeMessageContext(encoded);
    expect(context.records).toHaveLength(1);
    const decoded = asBrowserTabContextRecord(context.records[0]);
    expect(decoded?.payload.tabId).toBe("preview-tab-1");
    expect(decoded?.payload.hint).toBe(BROWSER_TAB_CONTEXT_HINT);
  });

  it("ignores other records", () => {
    expect(asBrowserTabContextRecord({ ...record, kind: "other-kind" })).toBeUndefined();
    expect(
      asBrowserTabContextRecord({ ...record, payload: { ...record.payload, version: 2 } }),
    ).toBeUndefined();
  });
});

describe("SlpBrowserBridge channels", () => {
  it("gives every invoke and event a distinct channel", () => {
    const channels = [
      ...Object.values(SLP_BROWSER_INVOKE).map((spec) => spec.channel),
      ...Object.values(SLP_BROWSER_EVENTS).map((spec) => spec.channel),
    ];
    expect(new Set(channels).size).toBe(channels.length);
  });

  it("names event listeners on<Event>", () => {
    expect(slpBrowserEventListenerName("storeChanged")).toBe("onStoreChanged");
  });
});
