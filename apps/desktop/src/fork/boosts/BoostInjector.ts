import type { Boost } from "@t3tools/contracts";

/** The CDP commands a boost needs; the injector never touches Electron directly. */
export type BoostSend = (method: string, params?: Record<string, unknown>) => Promise<unknown>;

/** The isolated world a boost's JS runs in: no Node, no preload, no page globals. */
export const BOOST_WORLD_NAME = "wheelhouse-boost";

const cssScript = (css: string): string => `(() => {
  const id = "wheelhouse-boost-style";
  const apply = () => {
    let style = document.getElementById(id);
    if (!style) {
      style = document.createElement("style");
      style.id = id;
      (document.head || document.documentElement).appendChild(style);
    }
    style.textContent = ${JSON.stringify(css)};
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", apply, { once: true });
  } else {
    apply();
  }
})();`;

const jsScript = (js: string): string => `(() => {
  try {
    ${js}
  } catch (error) {
    console.warn("Wheelhouse boost failed", error);
  }
})();`;

export interface BoostInjectionPlan {
  /** Scripts registered for every future document in this tab. */
  readonly newDocument: ReadonlyArray<{
    readonly source: string;
    readonly worldName?: string;
  }>;
  /** Scripts to run in the document that is already loaded. */
  readonly immediate: ReadonlyArray<{
    readonly source: string;
    readonly worldName?: string;
  }>;
}

/**
 * What one origin's enabled boosts turn into. CSS goes in as a
 * style element so it applies before paint; JS goes in an isolated world so a boost can read the
 * page but cannot reach Node, the preload or the app's own globals.
 */
export const planInjection = (boosts: ReadonlyArray<Boost>): BoostInjectionPlan => {
  const newDocument: Array<{ source: string; worldName?: string }> = [];
  const immediate: Array<{ source: string; worldName?: string }> = [];
  for (const boost of boosts) {
    if (!boost.enabled) continue;
    if (boost.css !== null && boost.css.trim() !== "") {
      const source = cssScript(boost.css);
      newDocument.push({ source });
      immediate.push({ source });
    }
    if (boost.js !== null && boost.js.trim() !== "") {
      const source = jsScript(boost.js);
      newDocument.push({ source, worldName: BOOST_WORLD_NAME });
      immediate.push({ source, worldName: BOOST_WORLD_NAME });
    }
  }
  return { newDocument, immediate };
};

/**
 * Applies a plan to one tab. `Page.addScriptToEvaluateOnNewDocument` covers every later document;
 * the immediate pass covers the page that is already open, so toggling a boost shows its effect
 * without a reload. The isolated world is created once per document and reused.
 */
export const applyInjection = async (send: BoostSend, plan: BoostInjectionPlan): Promise<void> => {
  for (const script of plan.newDocument) {
    await send("Page.addScriptToEvaluateOnNewDocument", {
      source: script.source,
      ...(script.worldName === undefined ? {} : { worldName: script.worldName }),
    });
  }
  if (plan.immediate.length === 0) return;
  const frameTree = (await send("Page.getFrameTree")) as {
    frameTree?: { frame?: { id?: string } };
  };
  const frameId = frameTree.frameTree?.frame?.id;
  if (frameId === undefined) return;
  let isolatedContextId: number | null = null;
  for (const script of plan.immediate) {
    if (script.worldName === undefined) {
      await send("Runtime.evaluate", { expression: script.source, awaitPromise: false });
      continue;
    }
    if (isolatedContextId === null) {
      const world = (await send("Page.createIsolatedWorld", {
        frameId,
        worldName: script.worldName,
        grantUniveralAccess: false,
      })) as { executionContextId?: number };
      isolatedContextId = world.executionContextId ?? null;
    }
    if (isolatedContextId === null) continue;
    await send("Runtime.evaluate", {
      expression: script.source,
      contextId: isolatedContextId,
      awaitPromise: false,
    });
  }
};

/**
 * One script per origin, registered when a tab attaches, so the very first document of a site
 * already has its boosts before paint. The guard keeps a boost from running on another site.
 */
export const planForAllOrigins = (
  boosts: ReadonlyArray<Boost>,
): ReadonlyArray<{ readonly source: string; readonly worldName?: string }> => {
  const byOrigin = new Map<string, Boost[]>();
  for (const boost of boosts) {
    if (!boost.enabled) continue;
    const list = byOrigin.get(boost.origin) ?? [];
    list.push(boost);
    byOrigin.set(boost.origin, list);
  }
  const scripts: Array<{ source: string; worldName?: string }> = [];
  for (const [origin, list] of byOrigin) {
    const plan = planInjection(list);
    for (const script of plan.newDocument) {
      scripts.push({
        source: `if (location.origin === ${JSON.stringify(origin)}) {\n${script.source}\n}`,
        ...(script.worldName === undefined ? {} : { worldName: script.worldName }),
      });
    }
  }
  return scripts;
};
