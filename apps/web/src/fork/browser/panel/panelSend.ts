/**
 * What a send carries: the `browser-tab` record and the lend. The chip's toggle decides whether
 * the tab is shared, and a message that names the page turns it on. A message that asks for
 * something done on the page lends in act mode; every other message lends in read mode.
 */
import {
  makeBrowserTabContextRecord,
  type BrowserItemId,
  type BrowserTabContextRecord,
  type BrowserThreadRef,
  type LendTabInput,
  type PreviewTabId,
  type SpaceId,
  type TabLeaseMode,
} from "@t3tools/contracts";
import { toKindScopedComposerContextId } from "@t3tools/shared/composerContextReferences";

/** The tab the browser window is showing, as the panel needs it. */
export interface PanelTabContext {
  readonly itemId: BrowserItemId;
  readonly tabId: PreviewTabId;
  readonly spaceId: SpaceId | null;
  readonly title: string;
  readonly url: string | null;
  readonly origin: string | null;
}

export type PanelSendMode = TabLeaseMode | "none";

export interface PanelSendPlan {
  /** "none" when the tab is not shared with the thread. */
  readonly mode: PanelSendMode;
  /** The record that rides with the message, or null when the tab is not shared. */
  readonly record: BrowserTabContextRecord | null;
  /** The lend the panel asks the desktop for, or null when the tab is not shared. */
  readonly lend: LendTabInput | null;
}

const PAGE_REFERENCE =
  /\b(?:this|here|the|current)\s+(?:page|site|website|tab|screen|document)\b|\bcurrent\s+tab\b|\bhere\b/i;

const ACTION_VERB =
  /\b(?:click|clicking|press|tap|scroll|fill|enter|submit|select|choose|check|uncheck|open|close|download|upload|sign\s?in|log\s?in|search|hover|drag|book|add|remove|delete|buy|copy|paste|zoom)\b|(?<!what )\btype\b/i;

/** The words that point at the tab the user is looking at. */
const SHARE_TRIGGER = /\b(?:this|here)\b|\bthe\s+page\b/i;

/** True when the message points at the page in front of the user. */
export function panelShareTriggered(text: string): boolean {
  return SHARE_TRIGGER.test(text);
}

/** True when the message asks for something done on the page, not just a description of it. */
export function panelRequestsActionOnPage(text: string): boolean {
  const reference = PAGE_REFERENCE.exec(text);
  if (reference === null) return false;
  const start = reference.index;
  // The verb belongs to the same sentence as the page reference.
  const sentenceStart = Math.max(
    text.lastIndexOf(".", start),
    text.lastIndexOf("!", start),
    text.lastIndexOf("?", start),
    text.lastIndexOf("\n", start),
  );
  const before = text.slice(Math.max(sentenceStart + 1, start - 60), start);
  const after = text.slice(start + reference[0].length, start + reference[0].length + 40);
  return ACTION_VERB.test(before) || ACTION_VERB.test(after);
}

function recordLabel(tab: PanelTabContext): string {
  const title = tab.title.trim();
  if (title.length > 0) return title;
  return tab.origin ?? tab.url ?? "This tab";
}

/** Builds the `browser-tab` record that tells the agent which tab to work on. */
export function makePanelTabRecord(input: {
  readonly tab: PanelTabContext;
  readonly thread: BrowserThreadRef;
  readonly mode: TabLeaseMode;
}): BrowserTabContextRecord {
  return makeBrowserTabContextRecord({
    contextId: toKindScopedComposerContextId("browser-tab", input.tab.itemId),
    label: recordLabel(input.tab),
    payload: {
      environmentId: input.thread.environmentId,
      tabId: input.tab.tabId,
      itemId: input.tab.itemId,
      spaceId: input.tab.spaceId,
      title: input.tab.title,
      url: input.tab.url,
      origin: input.tab.origin,
      mode: input.mode,
    },
  });
}

export interface PlanPanelSendInput {
  /** The message the user is sending. */
  readonly text: string;
  /** The chip's toggle. */
  readonly shareThisTab: boolean;
  /** The tab the browser window is showing, or null when there is none. */
  readonly tab: PanelTabContext | null;
  /** The thread the message goes to. */
  readonly thread: BrowserThreadRef | null;
}

/** The record and the lend for one send. */
export function planPanelSend(input: PlanPanelSendInput): PanelSendPlan {
  const empty: PanelSendPlan = { mode: "none", record: null, lend: null };
  if (!input.shareThisTab) return empty;
  if (input.tab === null || input.thread === null) return empty;

  const mode: TabLeaseMode = panelRequestsActionOnPage(input.text) ? "act" : "read";
  return {
    mode,
    record: makePanelTabRecord({ tab: input.tab, thread: input.thread, mode }),
    lend: {
      itemId: input.tab.itemId,
      thread: input.thread,
      mode,
      fromPanel: true,
    },
  };
}
