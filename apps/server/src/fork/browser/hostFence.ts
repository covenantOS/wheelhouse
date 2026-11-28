import * as Effect from "effect/Effect";

import { BrowserControlInterrupted } from "../../preview/SessionControl.ts";

/**
 * Owner of a read lend's preview session. No agent session has this id, so upstream's
 * ownership check lets every agent read the tab and refuses every action on it.
 */
export const READ_LEND_OWNER = "slp-browser:read-lend";

/** Operations that only read a page; cancelling them never needs the page stopped. */
const READ_OPERATIONS = new Set(["status", "snapshot", "waitFor"]);

/** Operations that may have started a navigation the page should not finish after Stop. */
const NAVIGATING_OPERATIONS = new Set([
  "open",
  "navigate",
  "click",
  "press",
  "type",
  "select",
  "drag",
  "upload",
]);

interface FenceRequest {
  readonly threadId: string;
  readonly operation: string;
}

interface FenceTab {
  readonly threadId: string;
  readonly tabId: string;
  readonly cdp: { readonly send: (method: never) => Promise<unknown> };
}

interface Admission {
  readonly threadId: string;
  readonly threadEpoch: number;
  readonly globalEpoch: number;
}

interface RunningWork {
  readonly operation: string;
  readonly tab: FenceTab;
  cancelled: boolean;
}

interface Opening {
  readonly request: FenceRequest;
  key: string | null;
  tab: FenceTab | null;
  cancelled: boolean;
  closeOpened: (() => Promise<void>) | null;
}

/** What Stop needs from the host that runs agents' preview requests. */
export interface AgentHost {
  /**
   * Refuses every request the host received before this call, for one thread or (with null)
   * for every thread, wherever it is waiting. Returns the threads that still had requests
   * in flight, so Stop all can stop agents that own no tab yet.
   */
  readonly fence: (threadId: string | null) => Effect.Effect<ReadonlyArray<string>>;
  /**
   * Cancels the agent work running on a tab: the page stops loading, a running script is
   * terminated, and the agent cursor refuses the next pointer step of an action.
   */
  readonly cancel: (input: {
    readonly threadId: string;
    readonly tabId: string;
  }) => Effect.Effect<void>;
}

const stopped = () =>
  new BrowserControlInterrupted({ message: "The user stopped this agent.", reason: "interrupted" });

const sendQuietly = (tab: FenceTab, method: string) => {
  void tab.cdp.send(method as never).catch(() => undefined);
};

/**
 * Per-thread generations for ServerBrowser: a request records them on receipt and checks
 * them again right before it touches a tab, so Stop refuses work that arrived before it.
 */
export class AgentHostFence {
  private globalEpoch = 0;
  private readonly threadEpochs = new Map<string, number>();
  private readonly admissions = new WeakMap<object, Admission>();
  private readonly inFlight = new Map<string, number>();
  private readonly running = new Map<string, Set<RunningWork>>();
  private readonly openings = new Map<object, Opening>();
  private readonly openingTabs = new Map<string, Opening>();

  admit(request: FenceRequest) {
    this.admissions.set(request, {
      threadId: request.threadId,
      threadEpoch: this.threadEpochs.get(request.threadId) ?? 0,
      globalEpoch: this.globalEpoch,
    });
    this.inFlight.set(request.threadId, (this.inFlight.get(request.threadId) ?? 0) + 1);
  }

  settle(request: FenceRequest) {
    const opening = this.openings.get(request);
    if (opening !== undefined) {
      this.openings.delete(request);
      if (opening.key !== null && this.openingTabs.get(opening.key) === opening)
        this.openingTabs.delete(opening.key);
    }
    if (!this.admissions.has(request)) return;
    this.admissions.delete(request);
    const left = (this.inFlight.get(request.threadId) ?? 1) - 1;
    if (left <= 0) this.inFlight.delete(request.threadId);
    else this.inFlight.set(request.threadId, left);
  }

  private fenced(request: FenceRequest) {
    const admission = this.admissions.get(request);
    if (admission === undefined) return false;
    return (
      admission.globalEpoch !== this.globalEpoch ||
      admission.threadEpoch !== (this.threadEpochs.get(admission.threadId) ?? 0)
    );
  }

  /** Throws when Stop fenced the request's thread after the host received it. */
  check(request: FenceRequest) {
    if (this.fenced(request)) throw stopped();
  }

  /**
   * Opens an agent's new tab under the fence. `published` names the tab once it exists; a
   * Stop before it navigates keeps it from navigating, a Stop while it loads stops the load,
   * and either way the tab is closed and the open fails, even when the open finishes late.
   */
  async open<T extends FenceTab>(
    request: FenceRequest,
    run: (
      published: (tab: { readonly threadId: string; readonly tabId: string }) => void,
    ) => Promise<T>,
    close: (tab: T) => Promise<void>,
  ): Promise<T> {
    this.check(request);
    const opening: Opening = {
      request,
      key: null,
      tab: null,
      cancelled: false,
      closeOpened: null,
    };
    this.openings.set(request, opening);
    const tab = await run((published) => {
      opening.key = tabKeyOf(published);
      this.openingTabs.set(opening.key, opening);
    });
    opening.closeOpened = () => close(tab);
    this.closeIfStopped(request);
    return tab;
  }

  /** Whether a new tab may start its first navigation; false once Stop reached its open. */
  mayNavigate(tab: FenceTab) {
    const opening = this.openingTabs.get(tabKeyOf(tab));
    if (opening === undefined) return true;
    if (opening.cancelled || this.fenced(opening.request)) return false;
    opening.tab = tab;
    return true;
  }

  /** Throws once Stop reached a request's open, after closing the tab it opened. */
  private closeIfStopped(request: FenceRequest) {
    const opening = this.openings.get(request);
    if (opening === undefined || opening.closeOpened === null) return;
    if (!opening.cancelled && !this.fenced(request)) return;
    void opening.closeOpened().catch(() => undefined);
    throw stopped();
  }

  /** Wraps the work a request runs on a tab: checked against the fence, cancellable while it runs. */
  guard<A>(request: FenceRequest, tab: FenceTab, run: () => Promise<A>): () => Promise<A> {
    return async () => {
      this.closeIfStopped(request);
      this.check(request);
      const key = tabKeyOf(tab);
      const work: RunningWork = { operation: request.operation, tab, cancelled: false };
      let works = this.running.get(key);
      if (works === undefined) {
        works = new Set();
        this.running.set(key, works);
      }
      works.add(work);
      try {
        return await run();
      } finally {
        works.delete(work);
        if (works.size === 0 && this.running.get(key) === works) this.running.delete(key);
      }
    };
  }

  /** Throws inside an agent action once Stop cancelled the work running on its tab. */
  assertNotCancelled(tab: { readonly threadId: string; readonly tabId: string }) {
    for (const work of this.running.get(tabKeyOf(tab)) ?? [])
      if (work.cancelled && !READ_OPERATIONS.has(work.operation)) throw stopped();
  }

  fence(threadId: string | null): ReadonlyArray<string> {
    if (threadId === null) this.globalEpoch += 1;
    else this.threadEpochs.set(threadId, (this.threadEpochs.get(threadId) ?? 0) + 1);
    for (const opening of this.openings.values())
      if ((threadId === null || opening.request.threadId === threadId) && opening.tab !== null)
        sendQuietly(opening.tab, "Page.stopLoading");
    return [...this.inFlight.keys()].filter(
      (candidate) => threadId === null || candidate === threadId,
    );
  }

  cancel(threadId: string, tabId: string) {
    const opening = this.openingTabs.get(tabKeyOf({ threadId, tabId }));
    if (opening !== undefined) {
      opening.cancelled = true;
      if (opening.tab !== null) sendQuietly(opening.tab, "Page.stopLoading");
    }
    const works = this.running.get(tabKeyOf({ threadId, tabId }));
    if (works === undefined) return;
    let stopLoading = false;
    let terminate = false;
    for (const work of works) {
      if (READ_OPERATIONS.has(work.operation)) continue;
      work.cancelled = true;
      if (NAVIGATING_OPERATIONS.has(work.operation)) stopLoading = true;
      if (work.operation === "evaluate") terminate = true;
    }
    const first = works.values().next().value;
    if (first === undefined) return;
    if (stopLoading) sendQuietly(first.tab, "Page.stopLoading");
    if (terminate) sendQuietly(first.tab, "Runtime.terminateExecution");
  }

  /** Read lends belong to no agent session, so idle reclaim must not end them. */
  isLendOwner(agentId: string | null) {
    return agentId === READ_LEND_OWNER;
  }

  host(): AgentHost {
    return {
      fence: (threadId) => Effect.sync(() => this.fence(threadId)),
      cancel: (input) => Effect.sync(() => this.cancel(input.threadId, input.tabId)),
    };
  }
}

const tabKeyOf = (tab: { readonly threadId: string; readonly tabId: string }) =>
  `${tab.threadId}\u0000${tab.tabId}`;
