import {
  DEFAULT_HARD_BLOCKED_ORIGINS,
  isOriginHardBlockedHost,
  isWheelhouseGhostPartition,
  parsePolicyTargetUrl,
} from "@t3tools/shared/keystonePolicy";
import { webContents } from "electron";
import * as Cause from "effect/Cause";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  BrowserHostError,
  BrowserHostPort,
  type BrowserHostActionEvent,
  type BrowserHostDomSnapshot,
  type BrowserHostGhostOptions,
  type BrowserHostNetworkEvent,
  type BrowserHostPartition,
  type BrowserHostPortService,
  type BrowserHostSpace,
  type BrowserHostStepResult,
  type BrowserHostTab,
  type BrowserItemId,
  type BrowserProfileId,
  type BrowserUrl,
  type BrowserWindowId,
  type ObserveActionsOptions,
  type SpaceId,
  type TeachKeystoneStep,
} from "@t3tools/contracts";

import { PreviewManager } from "../../preview/Manager.ts";
import { SlpBrowserStore } from "../browser/store/BrowserStore.ts";
import { SlpBrowserTabBackend, SlpBrowserTabs } from "../browser/tabs/TabEngine.ts";
import { claimCdpDomain, registerDesktopCdpTap } from "../cdpTaps.ts";

const tabIdForItem = (itemId: BrowserItemId): string => `slp-item-${itemId}`;

const toHostError = (operation: string) => (cause: unknown) =>
  new BrowserHostError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
  });

const SAFE_SNAPSHOT_SCRIPT = `(() => {
  const doc = document;
  const clean = (value, max = 120) => String(value ?? "").replace(/\\s+/g, " ").trim().slice(0, max);
  const selectorFor = (el) => {
    const tag = el.tagName.toLowerCase();
    if (el.id && !/\\d{4,}/.test(el.id)) return "#" + el.id;
    const testId = el.getAttribute("data-testid");
    if (testId) return tag + '[data-testid="' + testId.replace(/"/g, '\\\\"') + '"]';
    const name = el.getAttribute("name");
    if (name) return tag + '[name="' + name.replace(/"/g, '\\\\"') + '"]';
    const aria = el.getAttribute("aria-label");
    if (aria) return tag + '[aria-label="' + aria.replace(/"/g, '\\\\"') + '"]';
    return tag;
  };
  const nodes = Array.from(doc.querySelectorAll("a[href],button,input,select,textarea,[role=button],[role=link],[role=textbox]"));
  const elements = [];
  const ariaLines = [];
  for (let i = 0; i < nodes.length && elements.length < 120; i += 1) {
    const el = nodes[i];
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute("type") || "").toLowerCase();
    if (tag === "input" && type === "hidden") continue;
    const isSecret = type === "password" || /otp|code|card|cvv|secret|token/i.test((el.getAttribute("name") || "") + " " + (el.getAttribute("autocomplete") || ""));
    const role = el.getAttribute("role") || (tag === "a" ? "link" : tag === "button" ? "button" : tag === "select" ? "combobox" : "textbox");
    const name = clean(el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.innerText || el.textContent || el.getAttribute("name"), 80);
    const ref = "e" + (elements.length + 1);
    elements.push({
      ref,
      role,
      name,
      tag,
      selector: selectorFor(el),
      value: isSecret ? undefined : (tag === "input" || tag === "textarea" ? clean(el.value, 80) : undefined),
      disabled: Boolean(el.disabled),
      checked: type === "checkbox" || type === "radio" ? Boolean(el.checked) : undefined,
    });
    ariaLines.push("[" + ref + "] " + role + (name ? ' "' + name + '"' : ""));
  }
  return {
    url: location.href,
    title: clean(doc.title, 120),
    text: clean(doc.body ? doc.body.innerText : "", 4000),
    ariaTree: ariaLines.join("\\n"),
    elements,
  };
})()`;

const substituteTemplate = (raw: string, params: Readonly<Record<string, string>>): string =>
  raw.replace(
    /\{\{\s*param\.([a-z][a-z0-9_]*)\s*\}\}/g,
    (_match, key: string) => params[key] ?? "",
  );

const buildStepScript = (
  step: TeachKeystoneStep,
  params: Readonly<Record<string, string>>,
  expectedOrigin?: string | undefined,
): string => {
  const payload = JSON.stringify({ step, params, expectedOrigin: expectedOrigin ?? null });
  return `(() => {
    const { step, params, expectedOrigin } = ${payload};
    if (expectedOrigin) {
      let actualOrigin = "";
      try {
        const parsed = new URL(location.href);
        if (parsed.protocol === "https:" || parsed.protocol === "http:") {
          const host = parsed.hostname.toLowerCase().replace(/\\.+$/, "");
          const isDefault =
            (parsed.protocol === "https:" && (parsed.port === "" || parsed.port === "443")) ||
            (parsed.protocol === "http:" && (parsed.port === "" || parsed.port === "80"));
          actualOrigin = parsed.protocol + "//" + host + (isDefault ? "" : ":" + parsed.port);
        }
      } catch {}
      if (actualOrigin !== expectedOrigin) {
        return {
          ok: false,
          error: "Aborted before step execution: document origin mismatch (" + (actualOrigin || location.href) + " !== " + expectedOrigin + ").",
          currentUrl: location.href,
        };
      }
    }
    const fill = (raw) => String(raw ?? "").replace(/\\{\\{\\s*param\\.([a-z][a-z0-9_]*)\\s*\\}\\}/g, (_, k) => params[k] ?? "");
    const find = (primary, alts, target) => {
      const first = document.querySelector(primary);
      if (first) return { el: first, selector: primary };
      for (const rawAlt of alts || []) {
        const alt = fill(rawAlt);
        try {
          const hit = document.querySelector(alt);
          if (hit) {
            return {
              el: hit,
              selector: alt,
              healed: {
                op: step.op,
                from: primary,
                to: alt,
                how: "other_selector",
                say: "Control moved. Wheelhouse matched a backup selector.",
              },
            };
          }
        } catch {}
      }
      if (target && target.name && !step.commit) {
        const wanted = fill(target.name).toLowerCase();
        const candidates = Array.from(document.querySelectorAll(target.tag || "*"));
        const matched = candidates.find((node) => {
          const text = String(node.getAttribute("aria-label") || node.innerText || node.textContent || "").trim().toLowerCase();
          return text === wanted;
        });
        if (matched) {
          const css = matched.id ? "#" + matched.id : (target.tag || matched.tagName.toLowerCase());
          return {
            el: matched,
            selector: css,
            healed: {
              op: step.op,
              from: primary,
              to: css,
              how: "matched",
              score: 0.85,
              say: "Control moved or changed selector. Wheelhouse matched it by label.",
            },
          };
        }
      }
      return null;
    };
    if (step.op === "click") {
      const hit = find(fill(step.selector), step.alts, step.target);
      if (!hit) return { ok: false, error: "Element not found: " + step.selector };
      hit.el.click();
      return { ok: true, healed: hit.healed };
    }
    if (step.op === "fill") {
      const hit = find(fill(step.selector), step.alts, step.target);
      if (!hit) return { ok: false, error: "Input not found: " + step.selector };
      hit.el.value = fill(step.value);
      hit.el.dispatchEvent(new Event("input", { bubbles: true }));
      hit.el.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true, healed: hit.healed };
    }
    if (step.op === "select") {
      const hit = find(fill(step.selector), step.alts, step.target);
      if (!hit) return { ok: false, error: "Select not found: " + step.selector };
      hit.el.value = fill(step.value);
      hit.el.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true, healed: hit.healed };
    }
    if (step.op === "check") {
      const hit = find(fill(step.selector), step.alts, step.target);
      if (!hit) return { ok: false, error: "Checkbox not found: " + step.selector };
      hit.el.checked = Boolean(step.checked);
      hit.el.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true, healed: hit.healed };
    }
    if (step.op === "press") {
      const hit = find(fill(step.selector), step.alts, step.target);
      if (!hit) return { ok: false, error: "Element not found: " + step.selector };
      hit.el.dispatchEvent(new KeyboardEvent("keydown", { key: step.key, bubbles: true }));
      return { ok: true, healed: hit.healed };
    }
    if (step.op === "waitFor" || step.op === "expect") {
      const hit = find(fill(step.selector), step.alts, step.target);
      if (!hit) return { ok: false, error: "Expected element missing: " + step.selector };
      if (step.op === "expect" && step.text) {
        const expected = fill(step.text).toLowerCase();
        const actual = String(hit.el.innerText || hit.el.textContent || "").toLowerCase();
        if (!actual.includes(expected)) return { ok: false, error: "Expected text not found." };
      }
      return { ok: true, healed: hit.healed };
    }
    if (step.op === "waitForUrl") {
      const contains = fill(step.contains);
      return location.href.includes(contains)
        ? { ok: true }
        : { ok: false, error: "URL did not contain " + contains };
    }
    if (step.op === "extract") {
      const nodes = Array.from(document.querySelectorAll(fill(step.selector))).slice(0, step.limit || 100);
      const rows = nodes.map((node) => {
        if (step.fields) {
          const record = {};
          for (const [key, fieldSel] of Object.entries(step.fields)) {
            const target = fieldSel === "" || fieldSel === ":scope" ? node : node.querySelector(fieldSel);
            record[key] = target ? String(target.innerText || target.textContent || "").trim() : null;
          }
          return record;
        }
        return step.attr ? node.getAttribute(step.attr) : String(node.innerText || node.textContent || "").trim();
      });
      return { ok: true, extracted: step.list ? rows : (rows[0] ?? null) };
    }
    return { ok: false, error: "Unsupported step operation: " + step.op };
  })()`;
};

export interface ElectronHostSnapshot {
  readonly spaces: ReadonlyArray<{
    readonly id: SpaceId;
    readonly name: string;
    readonly profileId: BrowserProfileId;
    readonly color: string | null;
  }>;
  readonly items: ReadonlyArray<{
    readonly id: BrowserItemId;
    readonly spaceId: SpaceId | null;
    readonly profileId: BrowserProfileId | null;
    readonly url: string | null;
    readonly title: string;
    readonly ghostPartition?: string | null | undefined;
  }>;
  readonly live: ReadonlyArray<{
    readonly itemId: BrowserItemId;
    readonly tabId: string | null;
    readonly webContentsId?: number | null;
    readonly partition?: string;
    readonly ghost?: boolean;
    readonly url?: string | null;
    readonly title?: string | null;
  }>;
  readonly windows: ReadonlyArray<{
    readonly id: BrowserWindowId;
    readonly activeSpaceId: SpaceId | null;
    readonly activeItemId: BrowserItemId | null;
  }>;
}

export interface ElectronHostDependencies {
  readonly getSnapshot: () => Effect.Effect<ElectronHostSnapshot, BrowserHostError>;
  readonly ensurePartition?: (partition: string) => Effect.Effect<void, BrowserHostError>;
  readonly createAndWakeTab: (input: {
    readonly spaceId: SpaceId;
    readonly url: string;
    readonly title?: string;
    readonly partition?: string;
    readonly ghost?: boolean;
  }) => Effect.Effect<{ readonly itemId: BrowserItemId; readonly tabId: string }, BrowserHostError>;
  readonly closeItem: (itemId: BrowserItemId) => Effect.Effect<void, BrowserHostError>;
  readonly navigateTab: (tabId: string, url: string) => Effect.Effect<void, BrowserHostError>;
  readonly executeInTab: <A>(tabId: string, script: string) => Effect.Effect<A, BrowserHostError>;
  readonly getTabUrl?: (tabId: string) => Effect.Effect<string | null, BrowserHostError>;
  readonly readBufferedNetwork?: (
    tabId: string,
    sinceMs?: number,
  ) => ReadonlyArray<BrowserHostNetworkEvent>;
  readonly readActionStream?: (
    tabId: string,
    options?: ObserveActionsOptions,
  ) => Stream.Stream<BrowserHostActionEvent, BrowserHostError>;
}

const decodeUrl = Schema.decodeUnknownSync(Schema.String);

export const resolveWheelhousePartition = (
  profileId: BrowserProfileId,
  options?: { readonly ephemeral?: boolean; readonly scopeId?: string },
): BrowserHostPartition => {
  if (options?.ephemeral === true) {
    const cleaned = (options.scopeId ?? SecureRandom.uuidV4Unsafe().replaceAll("-", "")).replace(
      /[^A-Za-z0-9_-]/g,
      "",
    );
    const suffix =
      cleaned.length >= 8
        ? cleaned
        : `${cleaned}${SecureRandom.uuidV4Unsafe()
            .replaceAll("-", "")
            .slice(0, 8 - cleaned.length)}`;
    return {
      profileId,
      partition: `ghost-${suffix}`,
      persistent: false,
    };
  }
  return {
    profileId,
    partition: `persist:wheelhouse-${profileId}`,
    persistent: true,
  };
};

export const makeElectronBrowserHost = (deps: ElectronHostDependencies): BrowserHostPortService => {
  const ghostTabs = new Map<BrowserItemId, { readonly partition: string }>();

  const listSpaces: BrowserHostPortService["listSpaces"] = () =>
    deps.getSnapshot().pipe(
      Effect.map((snapshot) =>
        snapshot.spaces.map((space): BrowserHostSpace => {
          const win = snapshot.windows.find((entry) => entry.activeSpaceId === space.id);
          return {
            id: space.id,
            name: space.name,
            profileId: space.profileId,
            partition: resolveWheelhousePartition(space.profileId).partition,
            activeItemId: win?.activeItemId ?? null,
            color: space.color,
          };
        }),
      ),
    );

  const listTabs: BrowserHostPortService["listTabs"] = (spaceId) =>
    deps.getSnapshot().pipe(
      Effect.map((snapshot) => {
        const spaceById = new Map(snapshot.spaces.map((space) => [space.id, space]));
        const liveByItem = new Map(snapshot.live.map((entry) => [entry.itemId, entry]));
        const presentIds = new Set(snapshot.items.map((item) => item.id));
        for (const trackedId of ghostTabs.keys()) {
          if (!presentIds.has(trackedId)) ghostTabs.delete(trackedId);
        }
        return snapshot.items
          .filter((item) => spaceId === undefined || item.spaceId === spaceId)
          .flatMap((item): ReadonlyArray<BrowserHostTab> => {
            const space = item.spaceId === null ? undefined : spaceById.get(item.spaceId);
            const profileId = (item.profileId ?? space?.profileId ?? "default") as BrowserProfileId;
            const live = liveByItem.get(item.id);
            const ghost = ghostTabs.get(item.id);
            const itemGhostPartition =
              item.ghostPartition != null && isWheelhouseGhostPartition(item.ghostPartition)
                ? item.ghostPartition
                : undefined;
            const liveGhostPartition =
              live?.partition !== undefined && isWheelhouseGhostPartition(live.partition)
                ? live.partition
                : undefined;
            const isGhost =
              ghost !== undefined ||
              live?.ghost === true ||
              itemGhostPartition !== undefined ||
              liveGhostPartition !== undefined;
            let partition: string;
            if (isGhost) {
              const ephemeralPartition =
                ghost?.partition ?? liveGhostPartition ?? itemGhostPartition;
              // Never fall back to a persistent space profile for a Ghost tab.
              if (ephemeralPartition === undefined) return [];
              partition = ephemeralPartition;
            } else {
              partition = live?.partition ?? resolveWheelhousePartition(profileId).partition;
            }
            return [
              {
                itemId: item.id,
                tabId: live?.tabId ?? tabIdForItem(item.id),
                spaceId: item.spaceId,
                profileId,
                partition,
                url: live?.url ?? item.url ?? "about:blank",
                title: live?.title ?? item.title,
                live: live !== undefined,
                ghost: isGhost,
                webContentsId: live?.webContentsId ?? null,
              },
            ];
          });
      }),
    );

  const getActiveTab: BrowserHostPortService["getActiveTab"] = (windowId) =>
    deps.getSnapshot().pipe(
      Effect.flatMap((snapshot) => {
        const win =
          windowId !== undefined
            ? snapshot.windows.find((entry) => entry.id === windowId)
            : snapshot.windows[0];
        const activeId = win?.activeItemId ?? null;
        return listTabs().pipe(
          Effect.map((tabs) => {
            if (activeId !== null) {
              const found = tabs.find((tab) => tab.itemId === activeId);
              if (found !== undefined) return found;
            }
            return tabs.find((tab) => tab.live) ?? tabs[0] ?? null;
          }),
        );
      }),
    );

  const openTab: BrowserHostPortService["openTab"] = Effect.fn("ElectronBrowserHost.openTab")(
    function* (input) {
      const created = yield* deps.createAndWakeTab(input);
      const tabs = yield* listTabs(input.spaceId);
      const found = tabs.find((tab) => tab.itemId === created.itemId);
      if (found !== undefined) return found;
      const profileId = "default" as BrowserProfileId;
      return {
        itemId: created.itemId,
        tabId: created.tabId,
        spaceId: input.spaceId,
        profileId,
        partition: resolveWheelhousePartition(profileId).partition,
        url: input.url,
        title: input.title ?? input.url,
        live: true,
        ghost: false,
        webContentsId: null,
      };
    },
  );

  const openGhostTab: BrowserHostPortService["openGhostTab"] = Effect.fn(
    "ElectronBrowserHost.openGhostTab",
  )(function* (options: BrowserHostGhostOptions) {
    const profileId = (options.profileId ?? "default") as BrowserProfileId;
    const ghostScopeId = SecureRandom.uuidV4Unsafe().replaceAll("-", "");
    const partition = resolveWheelhousePartition(profileId, {
      ephemeral: options.ephemeral !== false,
      scopeId: ghostScopeId,
    });
    if (deps.ensurePartition !== undefined) {
      yield* deps.ensurePartition(partition.partition);
    }
    const created = yield* deps.createAndWakeTab({
      spaceId: options.spaceId,
      url: options.url,
      ...(options.title !== undefined ? { title: options.title } : {}),
      partition: partition.partition,
      ghost: true,
    });
    ghostTabs.set(created.itemId, { partition: partition.partition });
    return {
      itemId: created.itemId,
      tabId: created.tabId,
      spaceId: options.spaceId,
      profileId,
      partition: partition.partition,
      url: options.url,
      title: options.title ?? "Ghost tab",
      live: true,
      ghost: true,
      webContentsId: null,
    };
  });

  const closeTab: BrowserHostPortService["closeTab"] = (itemId) =>
    Effect.sync(() => {
      ghostTabs.delete(itemId);
    }).pipe(Effect.andThen(deps.closeItem(itemId)));

  const navigate: BrowserHostPortService["navigate"] = (tabId, url) =>
    deps.navigateTab(tabId, decodeUrl(url));

  const captureSnapshot: BrowserHostPortService["captureSnapshot"] = (tabId) =>
    deps
      .executeInTab<{
        readonly url: string;
        readonly title: string;
        readonly text: string;
        readonly ariaTree: string;
        readonly elements: BrowserHostDomSnapshot["elements"];
      }>(tabId, SAFE_SNAPSHOT_SCRIPT)
      .pipe(
        Effect.map((result): BrowserHostDomSnapshot => ({
          tabId,
          url: result.url,
          title: result.title,
          capturedAt: DateTime.formatIso(DateTime.nowUnsafe()),
          text: result.text,
          ariaTree: result.ariaTree,
          elements: result.elements,
        })),
      );

  const captureNetworkEvents: BrowserHostPortService["captureNetworkEvents"] = (tabId, options) =>
    Effect.sync(() => {
      const sinceMs =
        options?.sinceMs !== undefined
          ? options.sinceMs
          : options?.sinceIso !== undefined
            ? Date.parse(options.sinceIso)
            : undefined;
      if (sinceMs !== undefined && !Number.isFinite(sinceMs)) {
        return [];
      }
      const raw = deps.readBufferedNetwork?.(tabId, sinceMs) ?? [];
      if (sinceMs === undefined) return raw;
      return raw.filter((entry) => {
        const capturedMs = Date.parse(entry.capturedAt);
        return Number.isFinite(capturedMs) && Math.floor(capturedMs) > Math.floor(sinceMs);
      });
    });

  const observeActions: BrowserHostPortService["observeActions"] = (tabId, options) =>
    deps.readActionStream?.(tabId, options) ?? Stream.empty;

  const verifyLiveTabOrigin = Effect.fn("ElectronBrowserHost.verifyLiveTabOrigin")(function* (
    tabId: string,
    expectedOrigin: string,
    phaseLabel: string,
  ): Effect.fn.Return<BrowserHostStepResult | null> {
    let preUrl: string | null = null;
    if (deps.getTabUrl !== undefined) {
      preUrl = yield* deps.getTabUrl(tabId).pipe(Effect.orElseSucceed(() => null));
    } else {
      const tabs = yield* listTabs().pipe(Effect.orElseSucceed(() => []));
      preUrl = tabs.find((entry) => entry.tabId === tabId)?.url ?? null;
    }
    if (preUrl === null) {
      return {
        ok: false,
        error: `Aborted before ${phaseLabel}: live URL for tab ${tabId} could not be verified against ${expectedOrigin}.`,
      } satisfies BrowserHostStepResult;
    }
    if (expectedOrigin === "about:blank") {
      if (preUrl === "about:blank") return null;
      return {
        ok: false,
        error: `Aborted before ${phaseLabel}: expected about:blank before initial navigation, got ${preUrl}.`,
        currentUrl: preUrl,
      } satisfies BrowserHostStepResult;
    }
    const parsedPre = parsePolicyTargetUrl(preUrl);
    if (!parsedPre.ok || parsedPre.origin !== expectedOrigin) {
      return {
        ok: false,
        error: `Aborted before ${phaseLabel}: tab origin drifted (${parsedPre.ok ? parsedPre.origin : preUrl} !== ${expectedOrigin}).`,
        currentUrl: preUrl,
      } satisfies BrowserHostStepResult;
    }
    return null;
  });

  const executeScriptStep: BrowserHostPortService["executeScriptStep"] = (
    tabId,
    step,
    params,
    options,
  ) => {
    if (step.op === "goto") {
      return Effect.gen(function* () {
        if (options?.expectedOrigin !== undefined) {
          const mismatch = yield* verifyLiveTabOrigin(tabId, options.expectedOrigin, "navigation");
          if (mismatch !== null) return mismatch;
        }
        const targetUrl = substituteTemplate(step.url, params);
        yield* navigate(tabId, targetUrl);
        const liveUrl =
          deps.getTabUrl !== undefined
            ? yield* deps.getTabUrl(tabId).pipe(Effect.orElseSucceed(() => null))
            : null;
        return {
          ok: true,
          currentUrl: liveUrl ?? targetUrl,
        } satisfies BrowserHostStepResult;
      });
    }
    return Effect.gen(function* () {
      const expectedOrigin = options?.expectedOrigin;
      if (expectedOrigin !== undefined) {
        const mismatch = yield* verifyLiveTabOrigin(tabId, expectedOrigin, "step execution");
        if (mismatch !== null) return mismatch;
      }
      const result = yield* deps.executeInTab<BrowserHostStepResult>(
        tabId,
        buildStepScript(step, params, expectedOrigin),
      );
      if (result.currentUrl !== undefined || deps.getTabUrl === undefined) {
        return result;
      }
      const liveUrl = yield* deps.getTabUrl(tabId).pipe(Effect.orElseSucceed(() => null));
      return liveUrl !== null ? { ...result, currentUrl: liveUrl } : result;
    });
  };

  return {
    engine: "electron",
    listSpaces,
    listTabs,
    getActiveTab,
    openTab,
    openGhostTab,
    closeTab,
    navigate,
    resolvePartition: resolveWheelhousePartition,
    captureSnapshot,
    captureNetworkEvents,
    observeActions,
    executeScriptStep,
  };
};

const TEACH_ACTION_BINDING = "__wheelhouseKeystoneTeachAction";

const TEACH_ACTION_OBSERVER_SCRIPT = `(() => {
  if (window.__wheelhouseKeystoneActionObserverInstalled) return;
  window.__wheelhouseKeystoneActionObserverInstalled = true;
  const emit = (payload) => {
    const fn = window.${TEACH_ACTION_BINDING};
    if (typeof fn === "function") {
      try { fn(JSON.stringify(payload)); } catch {}
    }
  };
  const cssFor = (el) => {
    if (!(el instanceof Element)) return "document";
    if (el.id) return "#" + CSS.escape(el.id);
    const nameAttr = el.getAttribute("name");
    const tag = el.localName;
    if (nameAttr) return tag + '[name="' + nameAttr.replace(/"/g, '\\\\"') + '"]';
    const testId = el.getAttribute("data-testid");
    if (testId) return tag + '[data-testid="' + testId.replace(/"/g, '\\\\"') + '"]';
    return tag;
  };
  const labelFor = (el) => String(el.getAttribute?.("aria-label") || el.getAttribute?.("placeholder") || el.getAttribute?.("name") || el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 80);
  const handle = (kind, el, extra = {}) => {
    if (!(el instanceof Element)) return;
    const type = String(el.getAttribute("type") || "").toLowerCase();
    const role = String(el.getAttribute("role") || "");
    const label = labelFor(el);
    emit({
      kind,
      url: location.href,
      selector: cssFor(el),
      altSelectors: [],
      label,
      tag: el.tagName.toLowerCase(),
      role,
      inputType: type,
      commitLike: /submit|confirm|save|pay|order|send/i.test(label) || type === "submit",
      searchLike: type === "search" || /search/i.test(label),
      capturedAt: new Date().toISOString(),
      ...extra,
    });
  };
  document.addEventListener("click", (e) => handle("click", e.target), true);
  document.addEventListener("change", (e) => {
    const el = e.target;
    if (!(el instanceof Element)) return;
    if (el.tagName.toLowerCase() === "select") {
      handle("select", el, { value: "[PARAM]" });
    } else if (el instanceof HTMLInputElement && el.type === "checkbox") {
      handle("check", el, { checked: Boolean(el.checked) });
    } else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      handle("fill", el, { value: "[PARAM]" });
    }
  }, true);
  document.addEventListener("keydown", (e) => {
    if (["Enter", "Tab", "Escape"].includes(e.key)) {
      handle("press", e.target, { key: e.key });
    }
  }, true);
})()`;

const extractHeaderNames = (headers: unknown): Record<string, string> => {
  if (typeof headers !== "object" || headers === null) return {};
  const out: Record<string, string> = {};
  for (const name of Object.keys(headers as Record<string, unknown>)) {
    out[name] = "";
  }
  return out;
};

const extractBodyKeys = (postData: unknown): ReadonlyArray<string> => {
  if (typeof postData !== "string" || postData.trim().length === 0) return [];
  try {
    const parsed = JSON.parse(postData) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return Object.keys(parsed as Record<string, unknown>);
    }
  } catch {
    // Form-encoded bodies: keys only.
    if (postData.includes("=")) {
      return [...new URLSearchParams(postData).keys()];
    }
  }
  return [];
};

const attachTeachObserver = (guest: NonNullable<ReturnType<typeof webContents.fromId>>): void => {
  if (!guest.debugger.isAttached()) {
    try {
      guest.debugger.attach("1.3");
    } catch {
      return;
    }
  }
  if (guest.debugger.isAttached()) {
    void guest.debugger.sendCommand("Runtime.enable").catch(() => undefined);
    void guest.debugger
      .sendCommand("Runtime.addBinding", { name: TEACH_ACTION_BINDING })
      .catch(() => undefined);
  }
  void guest.executeJavaScript(TEACH_ACTION_OBSERVER_SCRIPT, false).catch(() => undefined);
};

export const createPostNavObserverGuard = (input: {
  readonly shouldObserveNavigation?: ((url: string) => Effect.Effect<boolean, never>) | undefined;
  readonly getCurrentUrl?: (() => string | null) | undefined;
  readonly reinstallObserver: () => void;
  readonly detachObserver: () => void;
}): ((navUrl: string) => Promise<boolean>) => {
  let detached = false;
  let generation = 0;
  return async (navUrl: string): Promise<boolean> => {
    const myGeneration = ++generation;
    if (detached) return false;
    const parsed = parsePolicyTargetUrl(navUrl);
    if (!parsed.ok || isOriginHardBlockedHost(parsed.host, DEFAULT_HARD_BLOCKED_ORIGINS)) {
      detached = true;
      input.detachObserver();
      return false;
    }
    if (input.shouldObserveNavigation !== undefined) {
      let allowed = false;
      try {
        allowed = await Effect.runPromise(input.shouldObserveNavigation(navUrl));
      } catch {
        allowed = false;
      }
      if (myGeneration !== generation) {
        return false;
      }
      if (!allowed || detached) {
        detached = true;
        input.detachObserver();
        return false;
      }
      if (input.getCurrentUrl !== undefined) {
        const liveUrl = input.getCurrentUrl();
        if (liveUrl === null || liveUrl !== navUrl) {
          const parsedLive = liveUrl === null ? null : parsePolicyTargetUrl(liveUrl);
          if (
            parsedLive === null ||
            !parsedLive.ok ||
            isOriginHardBlockedHost(parsedLive.host, DEFAULT_HARD_BLOCKED_ORIGINS)
          ) {
            detached = true;
            input.detachObserver();
          }
          return false;
        }
      }
    }
    if (!detached && myGeneration === generation) {
      input.reinstallObserver();
    }
    return !detached && myGeneration === generation;
  };
};

export interface RecordingBoundary {
  /** Wall-clock millisecond boundary captured when recording started. */
  readonly wallTimeMs?: number | undefined;
  /** Chromium CDP monotonic clock boundary (seconds) captured on the same clock. */
  readonly monotonicSec?: number | undefined;
}

interface PendingTabRequest {
  readonly url: string;
  readonly method: string;
  readonly requestHeaders: Record<string, string>;
  readonly bodyKeys: ReadonlyArray<string>;
  /** Actual CDP request-start wall time in ms (`params.wallTime * 1000`), or null if absent. */
  readonly requestWallTimeMs: number | null;
  /** Actual CDP request-start monotonic timestamp in seconds (`params.timestamp`), or null if absent. */
  readonly requestMonotonicSec: number | null;
}

interface BufferedNetworkEntry {
  readonly event: BrowserHostNetworkEvent;
  readonly requestWallTimeMs: number | null;
  readonly requestMonotonicSec: number | null;
}

export const createTabNetworkTracker = () => {
  const networkByTab = new Map<string, Array<BufferedNetworkEntry>>();
  const recordingBoundaryByTab = new Map<string, RecordingBoundary>();
  const pendingRequestsByWc = new Map<number, Map<string, PendingTabRequest>>();

  const startRecording = (tabId: string, boundary: number | RecordingBoundary): void => {
    const normalized: RecordingBoundary =
      typeof boundary === "number" ? { wallTimeMs: boundary } : boundary;
    recordingBoundaryByTab.set(tabId, normalized);
  };

  const recordRequestWillBeSent = (input: {
    readonly wcId: number;
    readonly requestId: string;
    readonly url: string;
    readonly method?: string | undefined;
    readonly headers?: unknown;
    readonly postData?: unknown;
    /** CDP `Network.requestWillBeSent` `wallTime` (UTC seconds since epoch). */
    readonly wallTimeSec?: number | null | undefined;
    /** CDP `Network.requestWillBeSent` `timestamp` (Chromium monotonic seconds). */
    readonly monotonicSec?: number | null | undefined;
    /** Explicit request-start wall time in ms (for tests/direct callers). */
    readonly requestStartedAtMs?: number | null | undefined;
  }): void => {
    let map = pendingRequestsByWc.get(input.wcId);
    if (map === undefined) {
      map = new Map();
      pendingRequestsByWc.set(input.wcId, map);
    }
    const requestWallTimeMs =
      typeof input.wallTimeSec === "number" &&
      Number.isFinite(input.wallTimeSec) &&
      input.wallTimeSec > 0
        ? input.wallTimeSec * 1000
        : typeof input.requestStartedAtMs === "number" &&
            Number.isFinite(input.requestStartedAtMs) &&
            input.requestStartedAtMs > 0
          ? input.requestStartedAtMs
          : null;
    const requestMonotonicSec =
      typeof input.monotonicSec === "number" &&
      Number.isFinite(input.monotonicSec) &&
      input.monotonicSec >= 0
        ? input.monotonicSec
        : null;
    map.set(input.requestId, {
      url: input.url,
      method: input.method ?? "GET",
      requestHeaders: extractHeaderNames(input.headers),
      bodyKeys: extractBodyKeys(input.postData),
      requestWallTimeMs,
      requestMonotonicSec,
    });
  };

  const recordResponseReceived = (input: {
    readonly wcId: number;
    readonly tabId: string;
    readonly requestId: string | null;
    readonly url?: string | undefined;
    readonly status?: number | undefined;
    readonly mimeType?: string | undefined;
    readonly headers?: unknown;
    readonly capturedAt: string;
  }): void => {
    const req = input.requestId
      ? pendingRequestsByWc.get(input.wcId)?.get(input.requestId)
      : undefined;
    if (input.requestId) pendingRequestsByWc.get(input.wcId)?.delete(input.requestId);
    const url = input.url ?? req?.url;
    if (!url) return;
    const buf = networkByTab.get(input.tabId) ?? [];
    buf.push({
      event: {
        id: input.requestId ?? SecureRandom.uuidV4Unsafe(),
        tabId: input.tabId,
        url,
        method: req?.method ?? "GET",
        status: input.status ?? null,
        contentType: input.mimeType ?? null,
        requestHeaders: req?.requestHeaders ?? {},
        responseHeaders: extractHeaderNames(input.headers),
        bodyKeys: req?.bodyKeys ?? [],
        capturedAt: input.capturedAt,
      },
      // Fail closed if responseReceived has no paired requestWillBeSent with a valid CDP clock.
      requestWallTimeMs: req?.requestWallTimeMs ?? null,
      requestMonotonicSec: req?.requestMonotonicSec ?? null,
    });
    if (buf.length > 100) buf.splice(0, buf.length - 100);
    networkByTab.set(input.tabId, buf);
  };

  const detachWebContents = (wcId: number): void => {
    pendingRequestsByWc.delete(wcId);
  };

  const readBufferedNetwork = (
    tabId: string,
    sinceMs?: number,
  ): ReadonlyArray<BrowserHostNetworkEvent> => {
    const entries = networkByTab.get(tabId) ?? [];
    const boundary = recordingBoundaryByTab.get(tabId);
    const validSinceMs = sinceMs !== undefined && Number.isFinite(sinceMs) ? sinceMs : undefined;
    const validBoundaryWallMs =
      boundary?.wallTimeMs !== undefined && Number.isFinite(boundary.wallTimeMs)
        ? boundary.wallTimeMs
        : undefined;
    const validBoundaryMonotonicSec =
      boundary?.monotonicSec !== undefined && Number.isFinite(boundary.monotonicSec)
        ? boundary.monotonicSec
        : undefined;

    if (
      validBoundaryMonotonicSec === undefined &&
      validBoundaryWallMs === undefined &&
      validSinceMs === undefined
    ) {
      return [];
    }

    const effectiveWallFloorMs =
      validBoundaryWallMs !== undefined && validSinceMs !== undefined
        ? Math.max(validBoundaryWallMs, validSinceMs)
        : (validBoundaryWallMs ?? validSinceMs);

    return entries
      .filter((entry) => {
        // When a CDP monotonic start boundary is present, require strict monotonic ordering on the
        // same clock (rejecting missing monotonic timestamps fail-closed).
        if (validBoundaryMonotonicSec !== undefined) {
          if (
            entry.requestMonotonicSec === null ||
            !Number.isFinite(entry.requestMonotonicSec) ||
            entry.requestMonotonicSec <= validBoundaryMonotonicSec
          ) {
            return false;
          }
          if (validSinceMs !== undefined) {
            return (
              entry.requestWallTimeMs !== null &&
              Number.isFinite(entry.requestWallTimeMs) &&
              Math.floor(entry.requestWallTimeMs) > Math.floor(validSinceMs)
            );
          }
          return true;
        }

        // Otherwise enforce strict post-millisecond ordering on the CDP wallTime clock so
        // pre-recording and same-millisecond boundary events never leak into the capture.
        if (
          effectiveWallFloorMs === undefined ||
          entry.requestWallTimeMs === null ||
          !Number.isFinite(entry.requestWallTimeMs)
        ) {
          return false;
        }
        return Math.floor(entry.requestWallTimeMs) > Math.floor(effectiveWallFloorMs);
      })
      .map((entry) => entry.event);
  };

  return {
    startRecording,
    recordRequestWillBeSent,
    recordResponseReceived,
    detachWebContents,
    readBufferedNetwork,
  };
};

export const ElectronBrowserHostLive = Layer.effect(
  BrowserHostPort,
  Effect.gen(function* () {
    const store = yield* SlpBrowserStore;
    const tabs = yield* SlpBrowserTabs;
    const backend = yield* SlpBrowserTabBackend;
    const maybePreviewManager = yield* Effect.serviceOption(PreviewManager);
    const webContentsByTab = new Map<string, number>();
    const tabIdByWebContents = new Map<number, string>();
    const networkTracker = createTabNetworkTracker();
    const actionListenersByTab = new Map<string, Set<(ev: BrowserHostActionEvent) => void>>();

    const emitActionEvent = (tabId: string, event: BrowserHostActionEvent) => {
      const listeners = actionListenersByTab.get(tabId);
      if (listeners === undefined) return;
      for (const listener of listeners) listener(event);
    };

    const unregisterTap = registerDesktopCdpTap({
      name: "wheelhouse-keystone-observer",
      attached: (_wcId, _send) => undefined,
      message: (wcId, method, params) => {
        const tabId = tabIdByWebContents.get(wcId);
        if (tabId === undefined) return;
        if (method === "Runtime.bindingCalled" && params.name === TEACH_ACTION_BINDING) {
          if (typeof params.payload === "string") {
            try {
              const ev = JSON.parse(params.payload) as BrowserHostActionEvent;
              emitActionEvent(tabId, ev);
            } catch {}
          }
          return;
        }
        if (method === "Network.requestWillBeSent") {
          const requestId = typeof params.requestId === "string" ? params.requestId : null;
          const req =
            typeof params.request === "object" && params.request !== null
              ? (params.request as Record<string, unknown>)
              : null;
          if (requestId === null || req === null || typeof req.url !== "string") return;
          const wallTimeSec =
            typeof params.wallTime === "number" &&
            Number.isFinite(params.wallTime) &&
            params.wallTime > 0
              ? params.wallTime
              : null;
          const monotonicSec =
            typeof params.timestamp === "number" &&
            Number.isFinite(params.timestamp) &&
            params.timestamp >= 0
              ? params.timestamp
              : null;
          networkTracker.recordRequestWillBeSent({
            wcId,
            requestId,
            url: req.url,
            ...(typeof req.method === "string" ? { method: req.method } : {}),
            headers: req.headers,
            postData: req.postData,
            wallTimeSec,
            monotonicSec,
          });
          return;
        }
        if (method === "Network.responseReceived") {
          const requestId = typeof params.requestId === "string" ? params.requestId : null;
          const response =
            typeof params.response === "object" && params.response !== null
              ? (params.response as Record<string, unknown>)
              : null;
          const nowInstant = DateTime.nowUnsafe();
          networkTracker.recordResponseReceived({
            wcId,
            tabId,
            requestId,
            ...(typeof response?.url === "string" ? { url: response.url } : {}),
            ...(typeof response?.status === "number" ? { status: response.status } : {}),
            ...(typeof response?.mimeType === "string" ? { mimeType: response.mimeType } : {}),
            headers: response?.headers,
            capturedAt: DateTime.formatIso(nowInstant),
          });
        }
      },
      detached: (wcId) => {
        networkTracker.detachWebContents(wcId);
      },
    });
    yield* Effect.addFinalizer(() => Effect.sync(unregisterTap));

    yield* backend.subscribeTabState((tabId, state) => {
      const previousWc = webContentsByTab.get(tabId);
      if (previousWc !== undefined && previousWc !== state.webContentsId) {
        tabIdByWebContents.delete(previousWc);
      }
      if (state.webContentsId === null) {
        webContentsByTab.delete(tabId);
      } else {
        webContentsByTab.set(tabId, state.webContentsId);
        tabIdByWebContents.set(state.webContentsId, tabId);
      }
    });

    const getSnapshot = () =>
      store.snapshot().pipe(
        Effect.map((snap): ElectronHostSnapshot => ({
          spaces: snap.spaces,
          items: snap.items,
          live: snap.live.map((entry) => {
            const wcId = entry.tabId === null ? null : (webContentsByTab.get(entry.tabId) ?? null);
            const wc = wcId === null ? undefined : webContents.fromId(wcId);
            const liveUrl = wc && !wc.isDestroyed() ? wc.getURL() : null;
            const liveTitle = wc && !wc.isDestroyed() ? wc.getTitle() : null;
            return {
              itemId: entry.itemId,
              tabId: entry.tabId,
              webContentsId: wcId,
              ...(entry.partition !== undefined ? { partition: entry.partition } : {}),
              ...(entry.ghost !== undefined ? { ghost: entry.ghost } : {}),
              url: liveUrl && liveUrl.length > 0 ? liveUrl : null,
              title: liveTitle && liveTitle.length > 0 ? liveTitle : null,
            };
          }),
          windows: snap.windows,
        })),
        Effect.mapError(toHostError("getSnapshot")),
      );

    const ensurePartition = Effect.fn("ElectronBrowserHostLive.ensurePartition")(function* (
      partition: string,
    ) {
      if (Option.isSome(maybePreviewManager)) {
        yield* maybePreviewManager.value
          .getBrowserSession(partition, false, undefined, partition)
          .pipe(Effect.asVoid, Effect.mapError(toHostError("ensurePartition")));
      }
    });

    const createAndWakeTab = Effect.fn("ElectronBrowserHostLive.createAndWakeTab")(
      function* (input: {
        readonly spaceId: SpaceId;
        readonly url: string;
        readonly title?: string;
        readonly partition?: string;
        readonly ghost?: boolean;
      }) {
        if (input.ghost === true) {
          if (input.partition === undefined || !isWheelhouseGhostPartition(input.partition)) {
            return yield* new BrowserHostError({
              operation: "createAndWakeTab",
              message: "Ghost tabs require a valid non-persistent ghost-* partition.",
            });
          }
          yield* ensurePartition(input.partition);
        } else if (input.partition !== undefined && isWheelhouseGhostPartition(input.partition)) {
          yield* ensurePartition(input.partition);
        }
        const item = yield* tabs.createItem({
          kind: "today",
          spaceId: input.spaceId,
          url: input.url as BrowserUrl,
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.ghost === true && input.partition !== undefined
            ? { ghostPartition: input.partition }
            : {}),
        });
        const wake = yield* tabs
          .wakeItem(item.id, null, {
            ...(input.partition !== undefined ? { partition: input.partition } : {}),
            ...(input.ghost !== undefined ? { ghost: input.ghost } : {}),
          })
          .pipe(
            Effect.tapError(() =>
              input.ghost === true ? tabs.deleteItems([item.id]).pipe(Effect.ignore) : Effect.void,
            ),
          );
        return { itemId: item.id, tabId: wake.tabId };
      },
      Effect.mapError(toHostError("createAndWakeTab")),
    );

    const executeInTab = Effect.fn("ElectronBrowserHostLive.executeInTab")(function* <A>(
      tabId: string,
      script: string,
    ): Effect.fn.Return<A, BrowserHostError> {
      const webContentsId = webContentsByTab.get(tabId);
      if (webContentsId === undefined) {
        return yield* new BrowserHostError({
          operation: "executeInTab",
          message: `Tab ${tabId} has no attached renderer.`,
        });
      }
      const guest = webContents.fromId(webContentsId);
      if (guest === undefined || guest.isDestroyed()) {
        return yield* new BrowserHostError({
          operation: "executeInTab",
          message: `Renderer for tab ${tabId} is unavailable.`,
        });
      }
      return yield* Effect.tryPromise({
        try: () => guest.executeJavaScript(script, true) as Promise<A>,
        catch: toHostError("executeInTab"),
      });
    });

    const getTabUrl = (tabId: string) =>
      Effect.sync(() => {
        const wcId = webContentsByTab.get(tabId);
        if (wcId === undefined) return null;
        const guest = webContents.fromId(wcId);
        if (guest === undefined || guest.isDestroyed()) return null;
        const current = guest.getURL();
        return current.length > 0 ? current : null;
      });

    const readActionStream = (
      tabId: string,
      options?: ObserveActionsOptions,
    ): Stream.Stream<BrowserHostActionEvent, BrowserHostError> =>
      Stream.unwrap(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<BrowserHostActionEvent, Cause.Done>();
          const recordingStartedAtMs = DateTime.toEpochMillis(DateTime.nowUnsafe());
          networkTracker.startRecording(tabId, recordingStartedAtMs);
          const listener = (ev: BrowserHostActionEvent) => {
            Queue.offerUnsafe(queue, ev);
          };
          let set = actionListenersByTab.get(tabId);
          if (set === undefined) {
            set = new Set();
            actionListenersByTab.set(tabId, set);
          }
          set.add(listener);

          const wcId = webContentsByTab.get(tabId);
          const guest = wcId === undefined ? undefined : webContents.fromId(wcId);
          const claim =
            wcId === undefined
              ? null
              : claimCdpDomain(wcId, "Network", "wheelhouse-keystone-observer");

          let cleanedUp = false;
          const cleanupObserver = () => {
            if (cleanedUp) return;
            cleanedUp = true;
            const current = actionListenersByTab.get(tabId);
            if (current !== undefined) {
              current.delete(listener);
              if (current.size === 0) actionListenersByTab.delete(tabId);
            }
            if (claim !== null && claim.ok) claim.release();
            if (guest && !guest.isDestroyed()) {
              guest.removeListener("did-navigate", onDidNavigate);
              guest.removeListener("did-navigate-in-page", onDidNavigate);
            }
            Queue.endUnsafe(queue);
          };

          const navGuard = createPostNavObserverGuard({
            shouldObserveNavigation: options?.shouldObserveNavigation,
            getCurrentUrl: () => (guest && !guest.isDestroyed() ? guest.getURL() : null),
            reinstallObserver: () => {
              if (!cleanedUp && guest && !guest.isDestroyed()) {
                void guest
                  .executeJavaScript(TEACH_ACTION_OBSERVER_SCRIPT, false)
                  .catch(() => undefined);
              }
            },
            detachObserver: cleanupObserver,
          });

          const onDidNavigate = (_event: unknown, navUrl: string) => {
            void navGuard(navUrl).then((allowed) => {
              if (!allowed || cleanedUp) return;
              Queue.offerUnsafe(queue, {
                kind: "navigate",
                url: navUrl,
                selector: "",
                altSelectors: [],
                label: "",
                tag: "",
                role: "",
                inputType: "",
                commitLike: false,
                searchLike: false,
                capturedAt: DateTime.formatIso(DateTime.nowUnsafe()),
              });
            });
          };

          if (guest && !guest.isDestroyed()) {
            guest.on("did-navigate", onDidNavigate);
            guest.on("did-navigate-in-page", onDidNavigate);
            attachTeachObserver(guest);
          }

          yield* Effect.addFinalizer(() => Effect.sync(cleanupObserver));

          return Stream.fromQueue(queue);
        }),
      );

    return BrowserHostPort.of(
      makeElectronBrowserHost({
        getSnapshot,
        ensurePartition,
        createAndWakeTab,
        closeItem: (itemId) =>
          tabs.deleteItems([itemId]).pipe(Effect.asVoid, Effect.mapError(toHostError("closeItem"))),
        navigateTab: (tabId, url) =>
          backend.navigate(tabId, url).pipe(Effect.mapError(toHostError("navigateTab"))),
        executeInTab,
        getTabUrl,
        readBufferedNetwork: networkTracker.readBufferedNetwork,
        readActionStream,
      }),
    );
  }),
);
