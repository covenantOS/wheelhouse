/**
 * The human-input client. The browser and the phone read the same
 * inbox over HTTP and answer over the same route, so a question lands wherever Will is.
 */
import { useEffect, useRef, useState } from "react";

import {
  HUMAN_HTTP_PREFIX,
  type CoBrowseGrant,
  type HumanAnswer,
  type HumanAskId,
  type HumanBatchVerdict,
  type HumanStopInput,
  type RiskClass,
} from "@t3tools/contracts";

import { readDesktopPrimaryBearerToken } from "~/environments/primary/desktopAuth";
import { resolvePrimaryEnvironmentHttpUrl } from "~/environments/primary/target";
import { useStableCallback } from "~/hooks/useStableCallback";
import type { HumanDeviceKind, HumanPendingAsk } from "./model";

export interface HumanPresence {
  readonly device: HumanDeviceKind;
  readonly lastInputAt: number;
}

export interface CoBrowseSession {
  readonly id: string;
  readonly grantId: string;
  readonly guest: string;
  readonly mode: "read" | "act";
  readonly target:
    | { readonly _tag: "Tab"; readonly tabId: string }
    | { readonly _tag: "Space"; readonly spaceId: string };
  readonly expiresAt: string;
}

export interface IssuedSecret {
  readonly guest: string;
  readonly secret: string;
}

export interface CoBrowseState {
  readonly enabled: boolean;
  readonly issued?: IssuedSecret | null | undefined;
  readonly grants: ReadonlyArray<CoBrowseGrant>;
  readonly sessions: ReadonlyArray<CoBrowseSession>;
}

export interface HumanAnswerInput {
  readonly askId: HumanAskId;
  readonly value: unknown;
  readonly batch?: ReadonlyArray<HumanBatchVerdict> | null;
  readonly remember?: "none" | "site" | "agent";
  readonly answeredOn?: "browser" | "t3" | "phone";
}

const PRESENCE_THROTTLE_MS = 10_000;

const requestInit = async (
  method: "GET" | "POST",
  extraHeaders: Record<string, string>,
  body?: unknown,
): Promise<RequestInit> => {
  const bearer = await readDesktopPrimaryBearerToken();
  return {
    method,
    credentials: bearer ? "omit" : "include",
    headers: {
      ...extraHeaders,
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
};

const humanUrl = (path: string) => resolvePrimaryEnvironmentHttpUrl(`${HUMAN_HTTP_PREFIX}${path}`);

const post = async <A>(path: string, body: unknown): Promise<A | null> => {
  try {
    const response = await fetch(humanUrl(path), await requestInit("POST", {}, body));
    if (!response.ok) return null;
    return (await response.json()) as A;
  } catch {
    return null;
  }
};

const read = async <A>(path: string): Promise<A | null> => {
  try {
    const response = await fetch(
      humanUrl(path),
      await requestInit("GET", { accept: "application/json" }),
    );
    if (!response.ok) return null;
    return (await response.json()) as A;
  } catch {
    return null;
  }
};

interface PendingPayload {
  readonly asks: ReadonlyArray<HumanPendingAsk>;
  readonly presence: ReadonlyArray<HumanPresence>;
}

export function useHuman(options: { readonly device?: HumanDeviceKind } = {}) {
  const device = options.device ?? "browser";
  const [asks, setAsks] = useState<ReadonlyArray<HumanPendingAsk>>([]);
  const [presence, setPresence] = useState<ReadonlyArray<HumanPresence>>([]);
  const [cobrowse, setCobrowse] = useState<CoBrowseState>({
    enabled: false,
    grants: [],
    sessions: [],
  });
  const [offline, setOffline] = useState(false);
  const [issued, setIssued] = useState<IssuedSecret | null>(null);
  const timers = useRef<number[]>([]);

  const load = useStableCallback(async () => {
    const payload = await read<PendingPayload>("/pending");
    if (payload === null) {
      setOffline(true);
      return;
    }
    setAsks(payload.asks);
    setPresence(payload.presence);
    setOffline(false);
  });

  const loadCobrowse = useStableCallback(async () => {
    const payload = await read<CoBrowseState>("/cobrowse");
    if (payload === null) return;
    setCobrowse(payload);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the live HTTP subscription and the presence ping in step while mounted.
  useEffect(() => {
    const controller = new AbortController();
    let lastBeatAt = 0;
    const beat = () => {
      const now = Date.now();
      if (now - lastBeatAt < PRESENCE_THROTTLE_MS) return;
      lastBeatAt = now;
      void post("/presence", { device });
    };
    const inputEvents = ["pointerdown", "keydown", "wheel", "touchstart"] as const;
    for (const name of inputEvents) window.addEventListener(name, beat, { passive: true });
    const connect = async () => {
      try {
        const response = await fetch(humanUrl("/events"), {
          ...(await requestInit("GET", { accept: "application/x-ndjson" })),
          signal: controller.signal,
        });
        if (!response.ok || response.body === null)
          throw new Error("The human event stream is unavailable.");
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let remainder = "";
        while (!controller.signal.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          const lines = `${remainder}${decoder.decode(value, { stream: true })}`.split("\n");
          remainder = lines.pop() ?? "";
          for (const line of lines) {
            if (line.trim() === "") continue;
            try {
              const envelope = JSON.parse(line) as { readonly lane?: string };
              if (envelope.lane === "human") void load();
            } catch {
              continue;
            }
          }
        }
        if (!controller.signal.aborted) throw new Error("The human event stream ended.");
      } catch {
        if (controller.signal.aborted) return;
        setOffline(true);
        timers.current.push(
          window.setTimeout(() => {
            void load();
            void connect();
          }, 1_000),
        );
      }
    };
    timers.current.push(window.setTimeout(load, 0));
    void loadCobrowse();
    void connect();
    return () => {
      controller.abort();
      for (const name of inputEvents) window.removeEventListener(name, beat);
      for (const timer of timers.current) window.clearTimeout(timer);
      timers.current = [];
    };
  }, [load, loadCobrowse, device]);

  const answer = async (input: HumanAnswerInput): Promise<boolean> => {
    const body: HumanAnswer = {
      askId: input.askId,
      answeredOn: input.answeredOn ?? "browser",
      value: (input.value ?? null) as HumanAnswer["value"],
      batch: input.batch ?? null,
      remember: input.remember ?? "none",
      answeredAt: new Date().toISOString() as HumanAnswer["answeredAt"],
      undoableUntil: null,
    };
    const result = await post<{ readonly ok: boolean }>("/answer", body);
    if (result === null) {
      setOffline(true);
      return false;
    }
    await load();
    return true;
  };

  const stopRun = async (input: HumanStopInput): Promise<boolean> => {
    const result = await post<{ readonly ok: boolean }>("/stop", input);
    if (result === null) {
      setOffline(true);
      return false;
    }
    await load();
    return true;
  };

  const setCobrowseEnabled = async (enabled: boolean): Promise<void> => {
    await post("/cobrowse/enabled", { enabled });
    await loadCobrowse();
  };

  const grantCobrowse = async (input: {
    readonly guest: string;
    readonly guestKind: "teammate" | "teammate-agent";
    readonly target:
      | { readonly _tag: "Tab"; readonly tabId: string }
      | { readonly _tag: "Space"; readonly spaceId: string };
    readonly mode: "read" | "act";
    readonly classes: ReadonlyArray<RiskClass>;
    readonly expiresInMinutes: number;
  }): Promise<CoBrowseGrant | null> => {
    const expiresAt = new Date(Date.now() + input.expiresInMinutes * 60_000).toISOString();
    const { expiresInMinutes: _minutes, ...wire } = input;
    const created = await post<{ readonly grant: CoBrowseGrant; readonly secret: string }>(
      "/cobrowse/grant",
      { ...wire, expiresAt },
    );
    if (created !== null) setIssued({ guest: created.grant.guest, secret: created.secret });
    await loadCobrowse();
    return created === null ? null : created.grant;
  };

  const dismissIssued = () => setIssued(null);

  const revokeCobrowse = async (id: string): Promise<void> => {
    await post("/cobrowse/revoke", { id });
    await loadCobrowse();
  };

  return {
    asks,
    presence,
    cobrowse,
    issued,
    dismissIssued,
    offline,
    load,
    answer,
    stopRun,
    setCobrowseEnabled,
    grantCobrowse,
    revokeCobrowse,
  };
}
