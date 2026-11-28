/**
 * Tab vision: DOM marks, grid marks over canvas and video, input through `sendInputEvent`. Every
 * capture goes through the pixel gate; marks go stale on a newer capture, a scroll or a navigation.
 */
import type { NativeActResult, NativeBounds, VisionMark } from "@t3tools/contracts";

import { adaptiveCellSize, cellCenter, gridCells, MAX_MARKS } from "./marksImage.ts";

export interface TabVisionDeps {
  /** tabId → Electron webContentsId, or null when the desktop does not host that tab. */
  readonly webContentsIdFor: (tabId: string) => number | null;
  /** The gated CDP screenshot: `Page.captureScreenshot` through the pixel gate. */
  readonly gatedScreenshot: (
    webContentsId: number,
    params: Record<string, unknown>,
  ) => Promise<{ data: string }>;
  /** Runs a page expression in an isolated world; marks are measured and removed through it. */
  readonly evaluate: (webContentsId: number, expression: string) => Promise<unknown>;
  readonly contentsOf: (webContentsId: number) => {
    sendInputEvent(input: unknown): void;
    insertText(text: string): void;
    isDestroyed(): boolean;
  } | null;
  readonly writePng: (file: string, png: Uint8Array) => Promise<string>;
  readonly visionDir: string;
}

const refused = (
  code: "window-gone" | "node-gone" | "not-allowed",
  message: string,
): NativeActResult => ({ _tag: "Refused", code, message });
const done = (value: string | null = null): NativeActResult => ({ _tag: "Done", value });

interface DomMark {
  readonly box: { x: number; y: number; width: number; height: number };
  readonly label: string;
  readonly kind: "interactive" | "canvas";
}

const PAGE_SIGNATURE = `(() => location.href + '|' + Math.round(scrollX) + ',' + Math.round(scrollY) + '|' + innerWidth + 'x' + innerHeight)()`;

const MARKS_SCRIPT = `(() => {
  const out = [];
  const seen = new Set();
  const INTERACTIVE = 'a[href],button,input,select,textarea,summary,[role],[onclick],[tabindex],label';
  for (const el of document.querySelectorAll(INTERACTIVE)) {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    const key = Math.round(r.x)+','+Math.round(r.y)+','+Math.round(r.width)+'x'+Math.round(r.height);
    if (seen.has(key)) continue;
    seen.add(key);
    const label = (el.getAttribute('aria-label') || el.innerText || el.getAttribute('title')
      || el.getAttribute('placeholder') || el.tagName.toLowerCase()).trim().slice(0,120);
    out.push({box:{x:r.x+scrollX*0,y:r.y,width:r.width,height:r.height},label,kind:'interactive'});
    if (out.length >= 300) break;
  }
  for (const el of document.querySelectorAll('canvas,video')) {
    const r = el.getBoundingClientRect();
    if (r.width < 24 || r.height < 24) continue;
    out.push({box:{x:r.x,y:r.y,width:r.width,height:r.height},label:'canvas',kind:'canvas'});
  }
  return out;
})()`;

const overlayScript = (
  marks: ReadonlyArray<{ box: NativeBounds; id: number }>,
  install: boolean,
) => {
  if (!install) return `document.getElementById('__wh_marks')?.remove(), true`;
  const boxes = marks
    .map(
      (m) =>
        `<div style="position:fixed;left:${m.box.x}px;top:${m.box.y}px;width:${m.box.width}px;height:${m.box.height}px;border:2px solid #4c9aff;box-sizing:border-box;z-index:2147483647;pointer-events:none"><span style="position:absolute;top:-16px;left:-2px;background:#141418;color:#fff;font:10px/14px monospace;padding:0 3px;border-radius:2px">${m.id}</span></div>`,
    )
    .join("");
  return `(() => {
    document.getElementById('__wh_marks')?.remove();
    const root = document.createElement('div');
    root.id = '__wh_marks';
    root.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none';
    root.innerHTML = ${JSON.stringify(boxes)};
    document.documentElement.appendChild(root);
    return true;
  })()`;
};

export interface TabVisionApi {
  readonly marks: (
    tabId: string,
  ) => Promise<{ imagePath: string; marks: VisionMark[]; capture: number; imageBase64: string }>;
  readonly act: (
    tabId: string,
    capture: number,
    mark: number,
    action: "click" | "doubleClick" | "type",
    text: string | null,
  ) => Promise<NativeActResult>;
}

export const createTabVision = (deps: TabVisionDeps): TabVisionApi => {
  const captures = new Map<string, { capture: number; marks: VisionMark[]; signature: string }>();
  let captureCounter = 0;

  const evaluate = (tabId: string, expression: string): Promise<unknown> => {
    const id = deps.webContentsIdFor(tabId);
    if (id === null)
      return Promise.reject(
        Object.assign(new Error("The desktop does not host that tab."), { code: "not-allowed" }),
      );
    return deps.evaluate(id, expression);
  };

  const cellMarks = (region: NativeBounds, from: number): VisionMark[] => {
    const out: VisionMark[] = [];
    for (const box of gridCells(region, adaptiveCellSize(region))) {
      if (from + out.length >= MAX_MARKS) break;
      const id = from + out.length + 1;
      out.push({ id: id as VisionMark["id"], box, source: "grid", label: `cell ${id}` });
    }
    return out;
  };

  const rounded = (box: { x: number; y: number; width: number; height: number }): NativeBounds => ({
    x: Math.round(box.x),
    y: Math.round(box.y),
    width: Math.round(box.width),
    height: Math.round(box.height),
  });

  const marks = async (tabId: string) => {
    const id = deps.webContentsIdFor(tabId);
    if (id === null)
      throw Object.assign(new Error("The desktop does not host that tab."), {
        code: "not-allowed",
      });
    const dom = ((await evaluate(tabId, MARKS_SCRIPT).catch(() => [])) ?? []) as DomMark[];
    const found: VisionMark[] = [];
    for (const m of dom.filter((d) => d.kind === "interactive")) {
      found.push({
        id: (found.length + 1) as VisionMark["id"],
        box: rounded(m.box),
        source: "dom",
        label: m.label.slice(0, 256),
      });
    }
    for (const m of dom.filter((d) => d.kind === "canvas"))
      found.push(...cellMarks(rounded(m.box), found.length));
    if (found.length === 0) {
      const viewport = ((await evaluate(
        tabId,
        `({x:0,y:0,width:innerWidth,height:innerHeight})`,
      ).catch(() => null)) ?? { x: 0, y: 0, width: 1280, height: 800 }) as NativeBounds;
      found.push(...cellMarks(viewport, 0));
    }
    const signature = String(await evaluate(tabId, PAGE_SIGNATURE).catch(() => ""));
    await evaluate(tabId, overlayScript(found, true)).catch(() => undefined);
    let data: string;
    try {
      data = (await deps.gatedScreenshot(id, { format: "png" })).data;
    } finally {
      await evaluate(tabId, overlayScript(found, false)).catch(() => undefined);
    }
    const imagePath = await deps.writePng(
      `${deps.visionDir}/tab-${tabId}-${++captureCounter}.png`,
      Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
    );
    captures.set(tabId, { capture: captureCounter, marks: found, signature });
    return { imagePath, marks: found, capture: captureCounter, imageBase64: data };
  };

  const act = async (
    tabId: string,
    capture: number,
    markId: number,
    action: "click" | "doubleClick" | "type",
    text: string | null,
  ): Promise<NativeActResult> => {
    const latest = captures.get(tabId);
    if (latest === undefined)
      return refused("node-gone", "No marks for this tab; call vision_marks first.");
    if (latest.capture !== capture)
      return refused(
        "node-gone",
        "These marks come from an older capture; take fresh marks and use their capture number.",
      );
    const mark = latest.marks.find((m) => m.id === markId);
    if (mark === undefined)
      return refused("node-gone", `Mark ${markId} is not in the latest capture; take fresh marks.`);
    const id = deps.webContentsIdFor(tabId);
    if (id === null) return refused("window-gone", "That tab is no longer hosted here.");
    const contents = deps.contentsOf(id);
    if (contents === null || contents.isDestroyed())
      return refused("window-gone", "That tab is gone.");
    const signature = String(await evaluate(tabId, PAGE_SIGNATURE).catch(() => ""));
    if (signature !== latest.signature)
      return refused(
        "node-gone",
        "The page scrolled, resized or navigated since these marks were captured; take fresh marks.",
      );
    const [cx, cy] = cellCenter(mark.box);
    const x = Math.round(cx);
    const y = Math.round(cy);
    contents.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
    contents.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
    if (action === "doubleClick") {
      contents.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 2 });
      contents.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 2 });
    }
    if (action === "type") contents.insertText(text ?? "");
    return done(null);
  };

  return { marks, act };
};
