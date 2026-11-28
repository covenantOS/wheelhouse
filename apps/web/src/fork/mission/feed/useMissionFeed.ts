import { AGENT_ROUTES, MISSION_HTTP_ROUTES, type ThreadId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useEffect, useState, useSyncExternalStore } from "react";

import { readDesktopPrimaryBearerToken } from "~/environments/primary/desktopAuth";
import { resolvePrimaryEnvironmentHttpUrl } from "~/environments/primary/target";
import { MissionFeedView } from "./feedSchema";

export type FeedStatus = "connecting" | "live" | "offline";

export interface MissionFeedState {
  readonly view: MissionFeedView | null;
  readonly status: FeedStatus;
}

const decodeView = Schema.decodeUnknownOption(Schema.fromJsonString(MissionFeedView));
const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 15_000;

async function authorizedInit(signal: AbortSignal): Promise<RequestInit> {
  const bearer = await readDesktopPrimaryBearerToken();
  return bearer
    ? { signal, credentials: "omit", headers: { authorization: `Bearer ${bearer}` } }
    : { signal, credentials: "include" };
}

async function readStream(response: Response, onView: (view: MissionFeedView) => void) {
  const reader = response.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) {
        const view = decodeView(line);
        if (Option.isSome(view)) onView(view.value);
      }
      newline = buffer.indexOf("\n");
    }
  }
}

/** The live mission feed: one snapshot, then the server's change stream, reconnecting with backoff. */
export function useLiveMissionFeed(enabled: boolean): MissionFeedState {
  const [state, setState] = useState<MissionFeedState>({ view: null, status: "connecting" });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the feed connection for as long as mission control is open
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let retryMs = RETRY_MIN_MS;
    const onView = (view: MissionFeedView) => {
      retryMs = RETRY_MIN_MS;
      setState((prior) =>
        prior.view &&
        prior.view.snapshot.revision > view.snapshot.revision &&
        prior.status === "live"
          ? prior
          : { view, status: "live" },
      );
    };
    const connect = async () => {
      while (!controller.signal.aborted) {
        try {
          const init = await authorizedInit(controller.signal);
          const response = await fetch(
            resolvePrimaryEnvironmentHttpUrl(MISSION_HTTP_ROUTES.events),
            init,
          );
          if (!response.ok) throw new Error(`feed ${response.status}`);
          await readStream(response, onView);
        } catch {
          if (controller.signal.aborted) return;
        }
        setState((prior) => ({ view: prior.view, status: "offline" }));
        await new Promise((resolve) => setTimeout(resolve, retryMs));
        retryMs = Math.min(RETRY_MAX_MS, retryMs * 2);
      }
    };
    void connect();
    return () => controller.abort();
  }, [enabled]);
  return state;
}

export async function stopThreadAgent(threadId: ThreadId): Promise<boolean> {
  const controller = new AbortController();
  const init = await authorizedInit(controller.signal);
  const response = await fetch(resolvePrimaryEnvironmentHttpUrl(AGENT_ROUTES.stopAgent), {
    ...init,
    method: "POST",
    headers: { ...(init.headers as Record<string, string>), "content-type": "application/json" },
    body: JSON.stringify({ threadId }),
  });
  return response.ok;
}

let nowListeners = new Set<() => void>();
let nowValue = Date.now();
let nowTimer: ReturnType<typeof setInterval> | null = null;

function subscribeNow(listener: () => void) {
  nowListeners.add(listener);
  if (nowTimer === null) {
    nowValue = Date.now();
    nowTimer = setInterval(() => {
      nowValue = Date.now();
      for (const entry of nowListeners) entry();
    }, 1000);
  }
  return () => {
    nowListeners.delete(listener);
    if (nowListeners.size === 0 && nowTimer !== null) {
      clearInterval(nowTimer);
      nowTimer = null;
      nowListeners = new Set();
    }
  };
}

/** Wall time, ticking once a second, shared by every countdown on screen. */
export function useNow(frozen?: number): number {
  const live = useSyncExternalStore(
    subscribeNow,
    () => nowValue,
    () => nowValue,
  );
  return frozen ?? live;
}
