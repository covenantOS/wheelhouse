// @effect-diagnostics globalDate:off globalTimers:off - Playwright and CDP callbacks run outside the Effect runtime.
/**
 * Read-only page scripts: `Runtime.evaluate` with `throwOnSideEffect` (V8's side-effect-free mode)
 * in an isolated world of the main frame and of each frame it can enter. Reads V8 cannot prove pure
 * (rects, closest, matches, getElementById, getPropertyValue) come from trusted helpers; boxes are
 * measured only for a script that names a geometry call.
 */
import type { CDPSession, Page } from "playwright-core";

import { ServerBrowserOperationError } from "../../../preview/ServerBrowserPage.ts";

const READ_WORLD = "wheelhouse-read";
const MAX_RESULT_BYTES = 64 * 1024;
const OBJECT_GROUP = "wheelhouse-read";

const REFUSAL_ADVICE =
  "Use browser_act (or preview_act) to click, type or press, or browser_script_write for a script that changes the page. Reads can use querySelector(All), textContent, innerText, innerHTML, value, getAttribute, dataset, getComputedStyle, getBoundingClientRect, closest, matches (no :scope beyond the bare selector) and getElementById, but not await, Promise, new URL, document.createElement, top-level var or function declarations (use const and let), or assigning to an outer variable inside a callback.";

const refusal = (line: number | undefined) =>
  `Read scripts only read. V8 stopped this one${line === undefined || line < 1 ? "" : ` at line ${line}`} because it can change the page, schedule work, use the network or call something it cannot prove read-only, so its result is withheld. ${REFUSAL_ADVICE}`;

/**
 * Installed once per read world (outside the side-effect check) and re-measured at the start of
 * every run. The helpers only read what `measure` stored, so they pass V8's check. Isolated worlds
 * have their own prototypes, so none of this touches the page's own JavaScript.
 */
const HELPER_SOURCE = `(() => {
  if (globalThis.__wheelhouseRead !== undefined) return true;
  const MAX_MEASURED = 20000;
  const state = { rects: new Map(), lists: new Map(), full: false, measured: false };
  const nativeRect = Element.prototype.getBoundingClientRect;
  const nativeRects = Element.prototype.getClientRects;
  const define = (target, name, descriptor) => {
    try { Object.defineProperty(target, name, { ...descriptor, configurable: false }); } catch (error) {}
  };
  const plain = (rect) => Object.freeze({ x: rect.x, y: rect.y, width: rect.width, height: rect.height,
    top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left });
  const measureRoot = (root, rects, lists) => {
    const elements = root.querySelectorAll("*");
    for (let index = 0; index < elements.length; index += 1) {
      if (rects.size >= MAX_MEASURED) { state.full = true; return; }
      const element = elements[index];
      rects.set(element, plain(nativeRect.call(element)));
      const boxes = nativeRects.call(element);
      const list = [];
      for (let box = 0; box < boxes.length; box += 1) list.push(plain(boxes[box]));
      lists.set(element, Object.freeze(list));
      if (element.shadowRoot !== null) measureRoot(element.shadowRoot, rects, lists);
    }
  };
  const measure = () => {
    const rects = new Map();
    const lists = new Map();
    state.full = false;
    measureRoot(document, rects, lists);
    state.rects = rects;
    state.lists = lists;
    state.measured = true;
    return true;
  };
  const unmeasured = () => new Error(!state.measured
    ? "Boxes are measured only when the script names getBoundingClientRect or getClientRects; call it by that name."
    : state.full
      ? "This page has too many elements to measure for a read script. Use browser_snapshot."
      : "This element was not on the page when the read started, so it has no measured box.");
  define(Element.prototype, "getBoundingClientRect", { value: function getBoundingClientRect() {
    const rect = state.rects.get(this);
    if (rect === undefined) throw unmeasured();
    return rect;
  }, writable: false });
  define(Element.prototype, "getClientRects", { value: function getClientRects() {
    const list = state.lists.get(this);
    if (list === undefined) throw unmeasured();
    return list;
  }, writable: false });
  const rootOf = (node) => {
    let root = node;
    while (root.parentNode !== null) root = root.parentNode;
    if (root.nodeType === 1) throw new Error("This element is not in a document or shadow tree, so matches and closest cannot read it.");
    return root;
  };
  const selectorMatches = (root, selector) => {
    const found = root.querySelectorAll(selector);
    const set = new Set();
    for (let index = 0; index < found.length; index += 1) set.add(found[index]);
    return set;
  };
  const checked = (selector) => {
    const text = String(selector);
    if (text.trim().toLowerCase() !== ":scope" && text.toLowerCase().indexOf(":scope") !== -1)
      throw new Error("matches and closest cannot evaluate :scope in a read script. Query from the element with querySelector instead.");
    return text;
  };
  const required = (name, args) => {
    if (args.length === 0) throw new TypeError("Failed to execute '" + name + "': 1 argument required, but only 0 present.");
    return args[0];
  };
  define(Element.prototype, "matches", { value: function matches(...args) {
    const text = checked(required("matches", args));
    if (text.trim().toLowerCase() === ":scope") return true;
    return selectorMatches(rootOf(this), text).has(this);
  }, writable: false });
  define(Element.prototype, "closest", { value: function closest(...args) {
    const text = checked(required("closest", args));
    if (text.trim().toLowerCase() === ":scope") return this;
    const set = selectorMatches(rootOf(this), text);
    for (let node = this; node !== null; node = node.parentElement) if (set.has(node)) return node;
    return null;
  }, writable: false });
  const byId = function getElementById(...args) {
    const id = required("getElementById", args);
    if (String(id) === "") return null;
    return this.querySelector('[id="' + String(id).replace(/["\\\\]/g, "\\\\$&") + '"]');
  };
  define(Document.prototype, "getElementById", { value: byId, writable: false });
  define(DocumentFragment.prototype, "getElementById", { value: byId, writable: false });
  define(CSSStyleDeclaration.prototype, "getPropertyValue", { value: function getPropertyValue(...args) {
    const property = String(required("getPropertyValue", args)).toLowerCase();
    if (property.startsWith("--")) throw new Error("Custom properties are not readable in a read script.");
    const key = property === "float" ? "cssFloat"
      : property.replace(/^-/, "").replace(/-([a-z])/g, (match, letter) => letter.toUpperCase());
    const value = this[key];
    return typeof value === "string" ? value : "";
  }, writable: false });
  define(NodeList.prototype, "forEach", { value: function forEach(callback, thisArg) {
    for (let index = 0; index < this.length; index += 1) callback.call(thisArg, this[index], index, this);
  }, writable: false });
  const secret = () => { throw new Error("Read scripts do not read cookies or browser storage."); };
  for (const name of ["localStorage", "sessionStorage", "cookieStore", "indexedDB", "caches"])
    define(globalThis, name, { get: secret });
  define(Document.prototype, "cookie", { get: secret, set: secret });
  define(globalThis, "__wheelhouseRead", { value: { measure } });
  return true;
})()`;

interface FrameTree {
  readonly frame: { readonly id: string };
  readonly childFrames?: ReadonlyArray<FrameTree>;
}

const frameIds = (tree: FrameTree): ReadonlyArray<string> => [
  tree.frame.id,
  ...(tree.childFrames ?? []).flatMap(frameIds),
];

const failed = (message: string, tag = "PreviewAutomationExecutionError") =>
  new ServerBrowserOperationError({ tag, message } as never);

const installHelpers = async (cdp: CDPSession, frameId: string) => {
  const { executionContextId } = await cdp.send("Page.createIsolatedWorld", {
    frameId,
    worldName: READ_WORLD,
  });
  const prepared = await cdp.send("Runtime.evaluate", {
    expression: HELPER_SOURCE,
    contextId: executionContextId,
    returnByValue: true,
  });
  if (prepared.exceptionDetails || prepared.result.value !== true) {
    throw failed("The page could not open a read-only world.");
  }
  return executionContextId;
};

/**
 * Opens the read world in the main frame and in every frame this session reaches, so elements of
 * same-origin frames get the same helpers. Frames the session cannot enter are skipped.
 */
const openReadWorld = async (cdp: CDPSession) => {
  const { frameTree } = (await cdp.send("Page.getFrameTree")) as unknown as {
    frameTree: FrameTree;
  };
  const [mainFrame, ...children] = frameIds(frameTree);
  const [main, ...inner] = await Promise.all([
    installHelpers(cdp, mainFrame!),
    ...children.map((frameId) => installHelpers(cdp, frameId).catch(() => undefined)),
  ]);
  return [main, ...inner.filter((id): id is number => id !== undefined)];
};

const GEOMETRY_CALL = /getBoundingClientRect|getClientRects/;

/** Measures every element's box for the geometry helpers, only for a script that names one. */
const measureGeometry = async (cdp: CDPSession, contexts: ReadonlyArray<number>) => {
  const [main, ...inner] = contexts;
  const measure = (contextId: number) =>
    cdp.send("Runtime.evaluate", {
      expression: "globalThis.__wheelhouseRead.measure()",
      contextId,
      returnByValue: true,
    });
  const [measured] = await Promise.all([
    measure(main!),
    ...inner.map((contextId) => measure(contextId).catch(() => undefined)),
  ]);
  if (measured.exceptionDetails) throw failed("The page could not be measured for a read script.");
};

export interface ReadOnlyEvaluateInput {
  readonly expression: string;
  readonly awaitPromise?: boolean | undefined;
}

interface Failure {
  readonly lineNumber?: number | undefined;
  readonly text: string;
  readonly exception?: { readonly className?: string; readonly description?: string } | undefined;
}

const sideEffectFailure = (failure: Failure) =>
  failure.exception?.className === "EvalError" &&
  (failure.exception.description ?? "").includes("side-effect");

/**
 * `browser_evaluate` and `preview_evaluate`: read the page, change nothing. The agent's source runs
 * as a block so top-level `const` and `let` stay local; its completion value is the result. Opening
 * the world, measuring and running share one deadline.
 */
export const evaluateReadOnly = async (
  _page: Page,
  cdp: CDPSession,
  input: ReadOnlyEvaluateInput,
  timeoutMs: number,
): Promise<unknown> => {
  const startedAt = Date.now();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      void cdp.send("Runtime.terminateExecution").catch(() => undefined);
      reject(
        failed(
          `The read script did not finish within ${timeoutMs}ms and was stopped.`,
          "PreviewAutomationTimeoutError",
        ),
      );
    }, timeoutMs);
  });
  const run = async () => {
    const contexts = await openReadWorld(cdp);
    if (GEOMETRY_CALL.test(input.expression)) await measureGeometry(cdp, contexts);
    if (timedOut) throw failed("The read script was stopped.", "PreviewAutomationTimeoutError");
    const result = await cdp.send("Runtime.evaluate", {
      expression: `{\n${input.expression}\n}`,
      contextId: contexts[0]!,
      awaitPromise: input.awaitPromise ?? true,
      returnByValue: true,
      throwOnSideEffect: true,
      objectGroup: OBJECT_GROUP,
      timeout: Math.max(1, timeoutMs - (Date.now() - startedAt)),
    });
    void cdp
      .send("Runtime.releaseObjectGroup", { objectGroup: OBJECT_GROUP })
      .catch(() => undefined);
    return result;
  };
  const running = run();
  void running.catch(() => undefined);
  const result = await Promise.race([running, expired]).finally(() => clearTimeout(timer));
  const failure = result.exceptionDetails as Failure | undefined;
  if (failure !== undefined) {
    if (sideEffectFailure(failure)) throw failed(refusal(failure.lineNumber));
    throw failed(failure.exception?.description ?? failure.text);
  }
  const value =
    "value" in result.result ? result.result.value : (result.result.description ?? null);
  const bytes = Buffer.byteLength(JSON.stringify(value ?? null), "utf8");
  if (bytes > MAX_RESULT_BYTES) {
    throw new ServerBrowserOperationError({
      tag: "PreviewAutomationResultTooLargeError",
      message: `Evaluation result is ${bytes} bytes; the limit is ${MAX_RESULT_BYTES}.`,
      detail: { maximumBytes: MAX_RESULT_BYTES },
    } as never);
  }
  return value;
};
