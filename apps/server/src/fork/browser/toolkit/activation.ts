// @effect-diagnostics globalDate:off globalTimers:off - Playwright and CDP callbacks run outside the Effect runtime.
/**
 * Classify and commit in one step (fix sweep 2, review 2 finding C). A guard in an isolated world
 * re-reads the page inside each trusted input event, before the target's own handlers, and cancels
 * it when the document, control (link, form action, query, hash) or transaction changed.
 */
import {
  ACTIVATION_GUARD_WORLD,
  canonicalKeyChord,
  EARLY_ACTIVATION_GUARD_SOURCE,
  keyChordString,
  type RiskClass,
} from "@t3tools/contracts";
import type { CDPSession, Locator, Page } from "playwright-core";

import * as ServerBrowserPage from "../../../preview/ServerBrowserPage.ts";
import { currencyTokenScript } from "./currencyTokens.ts";
import {
  classifyPageAction,
  decodeProbe,
  couldCommit,
  isMessageSurfaceUrl,
  isProtectedSurface,
  PROBE_SOURCE,
  type PageClassification,
  type PageProbe,
  type ProbeTargetSpec,
  type SiteCapability,
} from "./pageCommit.ts";

const GUARD_WORLD = ACTIVATION_GUARD_WORLD;
const ARM_LIFETIME_MS = 5_000;
/** An expired guard keeps blocking until the executor finishes; this only frees a forgotten one. */
const RELEASE_AFTER_MS = 120_000;

export type ActivationExpectation =
  | { readonly kind: "ordinary" }
  | { readonly kind: "approved"; readonly risk: RiskClass; readonly identity: string };

export interface ActivateInput {
  /** `inspect` reads the page from the guard world and commits nothing. */
  readonly action: "click" | "press" | "inspect";
  readonly input: Readonly<Record<string, unknown>>;
  readonly site: SiteCapability;
  readonly expect: ActivationExpectation;
}

export type ActivateResult =
  | { readonly status: "done"; readonly risk: RiskClass }
  | {
      readonly status: "approval";
      readonly classification: PageClassification;
      readonly identity: string;
    }
  | {
      readonly status: "changed";
      readonly reason: string;
      /** `late-guard`: the page was open before its guard; a reload lets the agent use it. */
      readonly code?: "late-guard" | undefined;
    }
  | {
      readonly status: "read";
      readonly probe: unknown;
      /** The document's guard runs ahead of every page listener (its relay was there at start). */
      readonly first: boolean;
    };

/**
 * Installed once per document in the guard world; the page's own scripts cannot see it. When the
 * document-start relay (`EARLY_ACTIVATION_GUARD_SOURCE`, registered by the desktop on every guest
 * and by the server on its own tabs) is there, the guard checks through it and so runs before
 * every listener the page added. Without the relay it listens late and reports that.
 */
const GUARD_SOURCE = `(() => {
  if (globalThis.__wheelhouseGuard !== undefined) return true;
  const probe = ${PROBE_SOURCE};
  const token = Math.random().toString(36).slice(2) + "." + Date.now().toString(36);
  const identityOf = (page) => JSON.stringify([token, page.url, page.target, page.recipients, page.body, page.amount,
    page.checkout, page.compose, page.moneyEvidence]);
  const EVENTS = {
    pointer: ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "auxclick", "dblclick", "contextmenu"],
    key: ["keydown", "keypress", "beforeinput", "keyup"],
  };
  let armed = null;
  const withHint = (spec) => armed === null ? spec : Object.assign({}, spec, armed.hint ? { hint: armed.hint } : {}, armed.omitOwn ? { omitOwn: true } : {});
  const rootContents = (element) => {
    const root = element.getRootNode();
    return [root.textContent, Array.from(root.querySelectorAll("input, textarea, select")).map((field) => field.value)];
  };
  const innerIdentity = (element) => JSON.stringify([identityOf(probe(withHint({ kind: "none" }), element)), rootContents(element)]);
  const currentIdentity = (spec) => {
    if (armed.inner === null) return identityOf(probe(withHint(spec)));
    const host = armed.inner.getRootNode().host;
    return pick(spec) === host ? innerIdentity(armed.inner) : null;
  };
  const check = (event) => {
    if (armed === null || !event.isTrusted || !armed.events.includes(event.type)) return;
    armed.seen += 1;
    if (armed.blocked === null && armed.expired) armed.blocked = "expired";
    if (armed.blocked === null) {
      const spec = armed.kind === "pointer" ? { kind: "point", x: event.clientX, y: event.clientY } : { kind: "focus" };
      let now = null;
      try { now = currentIdentity(spec); } catch (error) { now = null; }
      if (now !== armed.identity) armed.blocked = event.type;
    }
    if (armed.blocked !== null) { event.preventDefault(); event.stopImmediatePropagation(); }
  };
  const early = globalThis.__wheelhouseEarly;
  const FIRST = early !== undefined && early.attach(check);
  if (!FIRST) for (const type of [...EVENTS.pointer, ...EVENTS.key]) window.addEventListener(type, check, true);
  const clear = () => { if (armed !== null) { clearTimeout(armed.timer); clearTimeout(armed.release); } armed = null; };
  const deep = (root, choose) => { let el = choose(root); while (el && el.shadowRoot && choose(el.shadowRoot) && choose(el.shadowRoot) !== el) el = choose(el.shadowRoot); return el; };
  const pick = (spec) => {
    if (spec.kind === "point") return deep(document, (root) => root.elementFromPoint(spec.x, spec.y));
    if (spec.kind !== "focus") return null;
    const focused = deep(document, (root) => root.activeElement);
    return focused === document.body || focused === document.documentElement ? null : focused;
  };
  Object.defineProperty(globalThis, "__wheelhouseGuard", { configurable: false, value: Object.freeze({
    arm(spec, kind, lifetimeMs, hint) {
      clear();
      const page = probe(Object.assign({}, spec, { hint: hint || null }));
      const identity = identityOf(page);
      const state = { kind, spec, identity, hint: hint || null, omitOwn: false, inner: null, events: EVENTS[kind], blocked: null, expired: false, seen: 0 };
      state.timer = setTimeout(() => { state.expired = true; }, lifetimeMs);
      state.release = setTimeout(clear, ${RELEASE_AFTER_MS});
      armed = state;
      return { probe: page, identity, first: FIRST };
    },
    bindInner(element) {
      if (armed === null) return null;
      armed.inner = element;
      armed.identity = innerIdentity(element);
      return { probe: probe(withHint({ kind: "none" }), element), identity: armed.identity };
    },
    pick,
    scope(spec) { return probe(Object.assign({}, withHint(spec), { scope: true })); },
    relax() {
      if (armed === null || armed.inner !== null) return false;
      armed.omitOwn = true;
      armed.identity = identityOf(probe(withHint(armed.spec)));
      return true;
    },
    inspect(element) { return probe({ kind: "none" }, element); },
    read() { return probe({ kind: "none" }); },
    isFirst() { return FIRST; },
    finish() {
      const result = armed === null
        ? { blocked: "expired", seen: 0 }
        : { blocked: armed.blocked ?? (armed.expired ? "expired" : null), seen: armed.seen };
      clear();
      return result;
    },
  }) });
  return true;
})()`;

const installed = new WeakSet<CDPSession>();

/**
 * Registers the guard as a document-start script in its isolated world, so in every document the
 * tab loads from now on its window capture listener comes before any the page registers. The
 * current document gets a late copy that reports it is not first, and `activate` holds input back.
 */
export const installActivationGuard = async (cdp: CDPSession) => {
  if (installed.has(cdp)) return;
  installed.add(cdp);
  try {
    await cdp.send("Page.enable");
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: EARLY_ACTIVATION_GUARD_SOURCE,
      worldName: GUARD_WORLD,
    });
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: await currencyTokenScript(),
      worldName: GUARD_WORLD,
    });
  } catch (cause) {
    installed.delete(cdp);
    throw cause;
  }
};

const rootFrameId = async (cdp: CDPSession) => {
  const { frameTree } = (await cdp.send("Page.getFrameTree")) as unknown as {
    frameTree: { frame: { id: string } };
  };
  return frameTree.frame.id;
};

const guardContext = async (cdp: CDPSession, frameId?: string) => {
  const { executionContextId } = await cdp.send("Page.createIsolatedWorld", {
    frameId: frameId ?? (await rootFrameId(cdp)),
    worldName: GUARD_WORLD,
  });
  const installed = await cdp.send("Runtime.evaluate", {
    expression: `(${GUARD_SOURCE}) ? globalThis.__wheelhouseCurrencyTokens !== undefined : null`,
    contextId: executionContextId,
    returnByValue: true,
  });
  if (typeof installed.result.value !== "boolean")
    throw new Error("The page guard could not be installed.");
  if (!installed.result.value)
    await cdp.send("Runtime.evaluate", {
      expression: await currencyTokenScript(),
      contextId: executionContextId,
    });
  return executionContextId;
};

const callGuard = async <A>(cdp: CDPSession, contextId: number, call: string): Promise<A> => {
  const reply = await cdp.send("Runtime.evaluate", {
    expression: `globalThis.__wheelhouseGuard.${call}`,
    contextId,
    returnByValue: true,
  });
  if (reply.exceptionDetails !== undefined)
    throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
  return reply.result.value as A;
};

const STABLE_POLL_MS = 16;

/**
 * Playwright's actionability (visible, enabled, not moving) without its trial click, which sends
 * trusted pointer events to the page's own listeners before any check could run.
 */
const actionable = async (locator: Locator, remaining: () => number) => {
  await locator.waitFor({ state: "visible", timeout: remaining() });
  let previous: string | null = null;
  for (;;) {
    const [enabled, box] = await Promise.all([
      locator.isEnabled({ timeout: remaining() }),
      locator.boundingBox({ timeout: remaining() }),
    ]);
    const current = box === null ? null : JSON.stringify(box);
    if (enabled && current !== null && current === previous) return;
    if (remaining() <= 1)
      throw new ServerBrowserPage.ServerBrowserOperationError({
        tag: "PreviewAutomationTimeoutError",
        message: "The target stayed disabled, hidden or moving, so nothing was clicked.",
      } as never);
    previous = current;
    await new Promise((resolve) => setTimeout(resolve, STABLE_POLL_MS));
  }
};

/**
 * The press and release only: the pointer already moved onto the target before the guard read the
 * page, so hover effects showed up in that reading and nothing but the press follows it. Returns
 * when a dialog opens, as a click does.
 */
const pressPointer = async (page: Page, input: Readonly<Record<string, unknown>>) => {
  const button = (input.button ?? "left") as "left" | "right" | "middle";
  const count = typeof input.clickCount === "number" ? input.clickCount : 1;
  const pressed = (async () => {
    for (let clickCount = 1; clickCount <= count; clickCount += 1) {
      await page.mouse.down({ button, clickCount });
      await page.mouse.up({ button, clickCount });
    }
  })();
  let onDialog = () => {};
  const dialogOpened = new Promise<"dialog">((resolve) => {
    onDialog = () => resolve("dialog");
    page.once("dialog", onDialog);
  });
  try {
    if ((await Promise.race([pressed, dialogOpened])) === "dialog") void pressed.catch(() => {});
  } finally {
    page.off("dialog", onDialog);
  }
};

const pointerInput = (input: Readonly<Record<string, unknown>>) =>
  input as unknown as Parameters<typeof ServerBrowserPage.click>[1];

const MAX_FRAME_DEPTH = 4;
const CHANGED_MARK = "WHEELHOUSE_PAGE_CHANGED";

export interface ActivateOptions {
  readonly armLifetimeMs?: number | undefined;
}

export interface ScriptPin {
  readonly url: string;
  readonly timeOrigin: number;
}

/**
 * An approved page script with its pin: the document and address check and the script are one
 * script, so they run in one task and a navigation cannot fall between them.
 */
export const pinnedScript = (expression: string, pin: ScriptPin): string =>
  `if (performance.timeOrigin !== ${JSON.stringify(pin.timeOrigin)} || location.href !== ${JSON.stringify(pin.url)}) throw new Error(${JSON.stringify(CHANGED_MARK)});\n${expression}`;

export const isPinFailure = (message: string) => message.includes(CHANGED_MARK);

interface Level {
  readonly session: CDPSession;
  readonly contextId: number;
  readonly owned: boolean;
  identity: string;
  probe: PageProbe | null;
  /** The guard was installed at document start, ahead of every page listener. */
  readonly first: boolean;
  readable: boolean;
  /** Where the input lands in this level's document. */
  readonly spec: ProbeTargetSpec;
}

interface Armed {
  readonly probe: unknown;
  readonly identity: string;
  readonly first: boolean;
}

const pickedObject = async (session: CDPSession, contextId: number, spec: ProbeTargetSpec) =>
  (
    await session.send("Runtime.evaluate", {
      expression: `globalThis.__wheelhouseGuard.pick(${JSON.stringify(spec)})`,
      contextId,
    })
  ).result.objectId;

interface FrameEntry {
  readonly session: CDPSession;
  readonly contextId: number;
  readonly owned: boolean;
  readonly offset: { readonly left: number; readonly top: number };
}

/** The guard world of the frame an iframe element shows, in-process or out of process. */
const enterFrame = async (
  page: Page,
  session: CDPSession,
  contextId: number,
  spec: ProbeTargetSpec,
): Promise<FrameEntry | null> => {
  const objectId = await pickedObject(session, contextId, spec);
  if (objectId === undefined) return null;
  const { node } = await session.send("DOM.describeNode", { objectId });
  const frameId = node.frameId;
  if (frameId === undefined) return null;
  const offset = (
    await session.send("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration:
        "function () { const box = this.getBoundingClientRect(); return { left: box.left + this.clientLeft, top: box.top + this.clientTop }; }",
      returnByValue: true,
    })
  ).result.value as { readonly left: number; readonly top: number };
  const inProcess = await guardContext(session, frameId).catch(() => null);
  if (inProcess !== null) return { session, contextId: inProcess, owned: false, offset };
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    const child = await page
      .context()
      .newCDPSession(frame)
      .catch(() => null);
    if (child === null) continue;
    if ((await rootFrameId(child).catch(() => null)) !== frameId) {
      await child.detach().catch(() => undefined);
      continue;
    }
    await installActivationGuard(child).catch(() => undefined);
    return { session: child, contextId: await guardContext(child), owned: true, offset };
  }
  return null;
};

interface Pierced {
  readonly probe: PageProbe | null;
  /** Set when the guard bound the closed root's own control and contents. */
  readonly identity: string | null;
  /** False when the target sits in a closed root the guard could not read. */
  readonly readable: boolean;
}

/**
 * A control inside a closed shadow root is invisible to the page's own DOM reads. CDP pierces it:
 * the deepest node at the point is handed to the guard, which then checks that control and every
 * field in its root inside each input event. A focused closed host stays unreadable.
 */
const pierceClosedRoot = async (
  session: CDPSession,
  contextId: number,
  spec: ProbeTargetSpec,
  probe: PageProbe | null,
): Promise<Pierced> => {
  const plain = { probe, identity: null, readable: true };
  if (probe?.target === null || probe?.target === undefined) return plain;
  const hostId = await pickedObject(session, contextId, spec);
  if (hostId === undefined) return plain;
  const { node } = await session.send("DOM.describeNode", {
    objectId: hostId,
    depth: 1,
    pierce: true,
  });
  const closed = (node.shadowRoots ?? []).some((root) => root.shadowRootType === "closed");
  if (!closed) return plain;
  const unread = {
    probe: { ...probe, target: { ...probe.target, closedRoot: true } },
    identity: null,
    readable: false,
  };
  if (spec.kind !== "point") return unread;
  const located = await session
    .send("DOM.getNodeForLocation", {
      x: Math.round(spec.x),
      y: Math.round(spec.y),
      ignorePointerEventsNone: true,
    })
    .catch(() => null);
  if (located === null) return unread;
  const inner = await session
    .send("DOM.resolveNode", {
      backendNodeId: located.backendNodeId,
      executionContextId: contextId,
    })
    .catch(() => null);
  if (inner?.object.objectId === undefined) return unread;
  const bound = (
    await session.send("Runtime.callFunctionOn", {
      objectId: inner.object.objectId,
      functionDeclaration: "function () { return globalThis.__wheelhouseGuard.bindInner(this); }",
      returnByValue: true,
    })
  ).result.value as { readonly probe: unknown; readonly identity: string } | null;
  const read = bound === null ? null : decodeProbe(bound.probe);
  if (bound === null || read?.target === null || read?.target === undefined) return unread;
  return {
    probe: { ...probe, target: { ...read.target, closedRoot: true } },
    identity: bound.identity,
    readable: true,
  };
};

const union = (lists: ReadonlyArray<ReadonlyArray<string>>) => [...new Set(lists.flat())];

/**
 * Whether any commit scope the input sits in, at any frame level from the receiving document out
 * to the top, holds content nothing can read: a cross-origin frame or a closed root.
 */
const opaqueEnclosingScope = async (levels: ReadonlyArray<Level>) => {
  for (const level of levels) {
    const target = level.probe?.target ?? null;
    if (target === null || (target.scope ?? null) === null) continue;
    if ((target.scopeOpaqueFrames ?? 0) > 0) return true;
    if (await closedRootBeside(level.session, level.contextId, level.spec).catch(() => true))
      return true;
  }
  return false;
};

interface DomNode {
  readonly backendNodeId: number;
  readonly shadowRootType?: string;
  readonly children?: ReadonlyArray<DomNode>;
  readonly shadowRoots?: ReadonlyArray<DomNode>;
  readonly contentDocument?: DomNode;
}

const childrenOf = (node: DomNode): ReadonlyArray<DomNode> => [
  ...(node.children ?? []),
  ...(node.shadowRoots ?? []),
  ...(node.contentDocument === undefined ? [] : [node.contentDocument]),
];

const holdsNode = (node: DomNode, backendNodeId: number | undefined): boolean =>
  node.backendNodeId === backendNodeId ||
  childrenOf(node).some((child) => holdsNode(child, backendNodeId));

const foreignClosedRoot = (node: DomNode, target: number | undefined): boolean =>
  childrenOf(node).some(
    (child) =>
      (child.shadowRootType === "closed" && !holdsNode(child, target)) ||
      foreignClosedRoot(child, target),
  );

/**
 * A closed shadow root in the target's commit scope (its form, dialog or composer) that the target
 * does not sit in: page scripts and the guard cannot read what it holds, so a commit there refuses,
 * approved or not.
 */
const closedRootBeside = async (session: CDPSession, contextId: number, spec: ProbeTargetSpec) => {
  const scope = (
    await session.send("Runtime.evaluate", {
      expression: `globalThis.__wheelhouseGuard.scope(${JSON.stringify(spec)})`,
      contextId,
    })
  ).result.objectId;
  if (scope === undefined) return false;
  const target =
    spec.kind === "point"
      ? (
          await session.send("DOM.getNodeForLocation", {
            x: Math.round(spec.x),
            y: Math.round(spec.y),
            ignorePointerEventsNone: true,
          })
        ).backendNodeId
      : await pickedObject(session, contextId, spec).then(async (objectId) =>
          objectId === undefined
            ? undefined
            : (await session.send("DOM.describeNode", { objectId })).node.backendNodeId,
        );
  const { node } = await session.send("DOM.describeNode", {
    objectId: scope,
    depth: -1,
    pierce: true,
  });
  return foreignClosedRoot(node as unknown as DomNode, target);
};

/**
 * One activation: move the pointer onto the target, arm the guard in every document down to the
 * frame the input lands in, classify, commit only what the expectation allows, and report whether
 * the guard had to cancel it.
 */
export const activate = async (
  page: Page,
  cdp: CDPSession,
  request: ActivateInput,
  pointer: ServerBrowserPage.PointerReporter,
  timeoutMs: number,
  options: ActivateOptions = {},
): Promise<ActivateResult> => {
  if (request.action === "inspect") {
    await installActivationGuard(cdp);
    const contextId = await guardContext(cdp);
    return {
      status: "read",
      probe: await callGuard<unknown>(cdp, contextId, "read()"),
      first: (await callGuard<boolean>(cdp, contextId, "isFirst()")) === true,
    };
  }
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(1, deadline - Date.now());
  const lifetimeMs = options.armLifetimeMs ?? ARM_LIFETIME_MS;
  const chord =
    request.action === "press"
      ? canonicalKeyChord(
          String(request.input.key ?? ""),
          Array.isArray(request.input.modifiers) ? (request.input.modifiers as Array<string>) : [],
        )
      : null;
  if (request.action === "press" && chord === null)
    throw new ServerBrowserPage.ServerBrowserOperationError({
      tag: "PreviewAutomationExecutionError",
      message: "Press one key, optionally with modifiers, such as 'Enter' or 'Control+Enter'.",
    } as never);
  const locator =
    request.action === "click"
      ? ServerBrowserPage.targetLocator(page, pointerInput(request.input))
      : null;
  if (locator !== null) await actionable(locator, remaining);
  const point =
    request.action === "click"
      ? await ServerBrowserPage.targetPoint(page, locator, pointerInput(request.input), remaining)
      : null;
  if (point !== null) await page.mouse.move(point.x, point.y);
  await installActivationGuard(cdp);
  const kind = point === null ? "key" : "pointer";
  const hint = { message: request.site.people || isMessageSurfaceUrl(page.url()) };
  const levels: Array<Level> = [];
  const finishAll = () =>
    Promise.all(
      levels.map((level) =>
        callGuard<{ readonly blocked: string | null; readonly seen: number }>(
          level.session,
          level.contextId,
          "finish()",
        ).catch(() => ({ blocked: null, seen: -1 })),
      ),
    );
  let finished: ReadonlyArray<{ readonly blocked: string | null; readonly seen: number }> | null =
    null;
  const release = () =>
    Promise.all(
      levels.filter((level) => level.owned).map((level) => level.session.detach().catch(() => {})),
    );
  try {
    let session = cdp;
    let contextId = await guardContext(cdp);
    let owned = false;
    let spec: ProbeTargetSpec =
      point === null ? { kind: "focus" } : { kind: "point", x: point.x, y: point.y };
    for (let depth = 0; depth < MAX_FRAME_DEPTH; depth += 1) {
      const armed = await callGuard<Armed>(
        session,
        contextId,
        `arm(${JSON.stringify(spec)}, ${JSON.stringify(kind)}, ${lifetimeMs}, ${JSON.stringify(hint)})`,
      );
      const level: Level = {
        session,
        contextId,
        owned,
        identity: armed.identity,
        probe: decodeProbe(armed.probe),
        first: armed.first === true,
        readable: true,
        spec,
      };
      levels.push(level);
      if (level.probe?.target?.frame !== true) {
        const pierced = await pierceClosedRoot(session, contextId, spec, level.probe).catch(() => ({
          probe: level.probe,
          identity: null,
          readable: false,
        }));
        level.probe = pierced.probe;
        level.identity = pierced.identity ?? level.identity;
        level.readable = pierced.readable;
        break;
      }
      const child: FrameEntry | null = await enterFrame(page, session, contextId, spec).catch(
        () => null,
      );
      if (child === null) break;
      session = child.session;
      contextId = child.contextId;
      owned = child.owned;
      spec =
        spec.kind === "point"
          ? { kind: "point", x: spec.x - child.offset.left, y: spec.y - child.offset.top }
          : spec;
    }
    const top = levels[0]!.probe;
    const inner = levels.at(-1)!.probe;
    const framed = levels.length > 1;
    const scoped = levels.flatMap((level) => {
      const target = level.probe?.target ?? null;
      return target !== null && (target.scope ?? null) !== null ? [target] : [];
    });
    const outward = levels.map((level) => level.probe).toReversed();
    const probe: PageProbe | null =
      inner === null
        ? top
        : {
            ...inner,
            url: top?.url ?? inner.url,
            checkout: union(levels.map((level) => level.probe?.checkout ?? [])),
            compose: union(levels.map((level) => level.probe?.compose ?? [])),
            recipients: union(levels.map((level) => level.probe?.recipients ?? [])),
            body: outward.find((level) => (level?.body ?? null) !== null)?.body ?? null,
            amount: outward.find((level) => (level?.amount ?? null) !== null)?.amount ?? null,
            target:
              inner.target === null
                ? null
                : framed
                  ? {
                      ...inner.target,
                      framed: true,
                      scope: inner.target.scope ?? scoped.at(-1)?.scope ?? null,
                      scopeMessage: scoped.some((target) => target.scopeMessage === true),
                      scopeMoney: scoped.some((target) => target.scopeMoney === true),
                      scopeOpaqueFrames: scoped.reduce(
                        (count, target) => count + (target.scopeOpaqueFrames ?? 0),
                        0,
                      ),
                    }
                  : inner.target,
          };
    const last = levels.at(-1)!;
    const frameUrls = levels
      .slice(1)
      .flatMap((level) => (level.probe === null ? [] : [level.probe.url]));
    if (
      last.readable &&
      probe?.target !== null &&
      probe?.target !== undefined &&
      !probe.target.frame &&
      isProtectedSurface(probe.url, probe, request.site, frameUrls) &&
      couldCommit(request.action as "click" | "press", request.input, probe.target) &&
      (await opaqueEnclosingScope(levels))
    )
      last.readable = false;
    const classification = classifyPageAction({
      operation: request.action as "click" | "press",
      input: request.input,
      url: probe?.url ?? null,
      probe,
      site: request.site,
      frameUrls,
    });
    const identity = levels.map((level) => level.identity).join("\n");
    const isBound = (risk: RiskClass) => risk === "money" || risk === "people";
    if (levels.some((level) => !level.first))
      return {
        status: "changed",
        code: "late-guard",
        reason:
          "this page was open before Wheelhouse could guard it; nothing was sent. The user can click 'Let the agent use this tab' to reload it, then retry.",
      };
    if (levels.some((level) => !level.readable))
      return {
        status: "changed",
        reason:
          "the control sits where Wheelhouse cannot read what it would send; nothing was sent",
      };
    if (request.expect.kind === "ordinary" && isBound(classification.risk))
      return { status: "approval", classification, identity };
    if (
      request.expect.kind === "approved" &&
      (identity !== request.expect.identity || classification.risk !== request.expect.risk)
    )
      return { status: "changed", reason: "the page no longer matches what was approved" };
    if (point === null && !isBound(classification.risk) && probe?.target?.editable === true)
      for (const level of levels)
        await callGuard<boolean>(level.session, level.contextId, "relax()").catch(() => false);
    if (point !== null) {
      await pointer(point, "click");
      await pressPointer(page, request.input);
    } else {
      await page.keyboard.press(keyChordString(chord!));
    }
    finished = await finishAll();
    const blocked = finished.find((result) => result.blocked !== null);
    if (blocked?.blocked === "expired")
      return {
        status: "changed",
        reason: "the page check expired before the input landed, so the input was held back",
      };
    if (blocked !== undefined)
      return { status: "changed", reason: `the page changed during the ${blocked.blocked}` };
    return { status: "done", risk: classification.risk };
  } finally {
    if (finished === null) await finishAll();
    await release();
  }
};
