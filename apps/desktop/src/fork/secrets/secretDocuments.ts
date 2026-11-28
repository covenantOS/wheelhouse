/**
 * Which documents hold a value the broker filled: by webContents, the main frame and navigation
 * epoch it was filled in, and the per-document mark the filled fields carry. The broker writes
 * it; the screenshot mask and the server's state probe read it; a main-frame navigation clears
 * it. Nothing here holds a value.
 */
import * as DateTime from "effect/DateTime";

/** The isolated world the broker's page scripts run in; page script cannot reach its globals. */
export const SECRET_ISOLATED_WORLD = 7_141;

export interface SecretDocument {
  readonly frame: { readonly frame: string; readonly epoch: number; readonly url: string };
  readonly marks: ReadonlySet<string>;
}

const documents = new Map<number, SecretDocument>();

interface ExposureWindow {
  readonly start: number;
  end: number | null;
}

const EXPOSURE_SLACK_MS = 300;
const nowMs = (): number => DateTime.toEpochMillis(DateTime.nowUnsafe());

const MAX_WINDOWS = 32;

const pendingFills = new Map<number, number>();
const windows = new Map<number, ExposureWindow[]>();
const stamps = new Map<number, number>();
let clock = 0;

const touch = (webContentsId: number): void => {
  clock += 1;
  stamps.set(webContentsId, clock);
};

const sameDocumentOf = (
  existing: SecretDocument | undefined,
  frame: SecretDocument["frame"],
): existing is SecretDocument =>
  existing !== undefined &&
  existing.frame.frame === frame.frame &&
  existing.frame.epoch === frame.epoch;

export const secretDocuments = {
  mark: (webContentsId: number, frame: SecretDocument["frame"], mark: string): void => {
    const existing = documents.get(webContentsId);
    documents.set(webContentsId, {
      frame,
      marks: new Set([...(sameDocumentOf(existing, frame) ? existing.marks : []), mark]),
    });
  },
  /**
   * Marks the document secret-bearing before the value is dispatched to the page. Until `settle`
   * runs, every screenshot and screencast frame of the tab is withheld, as are frames stamped
   * inside the window. A settle with `keep` (the page script threw) leaves the document marked.
   */
  begin: (
    webContentsId: number,
    frame: SecretDocument["frame"],
    at: number = nowMs(),
  ): ((mark: string | null, options?: { keep?: boolean; at?: number }) => void) => {
    const existing = documents.get(webContentsId);
    const sameDocument = sameDocumentOf(existing, frame);
    if (!sameDocument) {
      documents.set(webContentsId, { frame, marks: new Set() });
      windows.delete(webContentsId);
    }
    const window: ExposureWindow = { start: at, end: null };
    windows.set(webContentsId, [...(windows.get(webContentsId) ?? []), window].slice(-MAX_WINDOWS));
    pendingFills.set(webContentsId, (pendingFills.get(webContentsId) ?? 0) + 1);
    touch(webContentsId);
    let settled = false;
    return (mark, options = {}) => {
      if (settled) return;
      settled = true;
      window.end = options.at ?? nowMs();
      const left = (pendingFills.get(webContentsId) ?? 1) - 1;
      if (left > 0) pendingFills.set(webContentsId, left);
      else pendingFills.delete(webContentsId);
      touch(webContentsId);
      if (mark !== null) {
        secretDocuments.mark(webContentsId, frame, mark);
        return;
      }
      const current = documents.get(webContentsId);
      if (
        options.keep !== true &&
        left === 0 &&
        sameDocumentOf(current, frame) &&
        current?.marks.size === 0
      ) {
        documents.delete(webContentsId);
        windows.delete(webContentsId);
      }
    };
  },
  get: (webContentsId: number): SecretDocument | null => documents.get(webContentsId) ?? null,
  has: (webContentsId: number): boolean =>
    documents.has(webContentsId) || pendingFills.has(webContentsId),
  pending: (webContentsId: number): boolean => pendingFills.has(webContentsId),
  /** Changes whenever a fill starts or settles; a capture that spans a change is withheld. */
  stamp: (webContentsId: number): number => stamps.get(webContentsId) ?? 0,
  /** True when a frame stamped `atMs` (null: unknown) may show a value being filled. */
  exposedAt: (webContentsId: number, atMs: number | null): boolean => {
    if (pendingFills.has(webContentsId) && atMs === null) return true;
    const list = windows.get(webContentsId) ?? [];
    if (atMs === null) return list.length > 0;
    return list.some(
      (window) =>
        atMs >= window.start - EXPOSURE_SLACK_MS &&
        (window.end === null || atMs <= window.end + EXPOSURE_SLACK_MS),
    );
  },
  clear: (webContentsId: number): void => {
    documents.delete(webContentsId);
    if (!pendingFills.has(webContentsId)) windows.delete(webContentsId);
  },
};
