import { useSyncExternalStore } from "react";

import {
  APPROVALS_HTTP_PREFIX,
  type ApprovalAnswer,
  type ApprovalGrant,
  type ApprovalRequest,
  type ApprovalSettings,
  type ApprovalWindowKind,
  type ListApprovalsResult,
  type SpeedMode,
  type StartModeInput,
} from "@t3tools/contracts";

import { readDesktopPrimaryBearerToken } from "~/environments/primary/desktopAuth";
import { resolvePrimaryEnvironmentHttpUrl } from "~/environments/primary/target";
import { areaClient } from "../history/areaClient";
import { EMPTY_APPROVALS, type ApprovalMode } from "./model";

export interface GhostFrame {
  readonly runKey: string;
  readonly target: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly typedText?: string | null;
  };
  readonly speed: SpeedMode;
  readonly debugger: boolean;
}

export interface ApprovalStamp {
  readonly id: string;
  readonly denied: boolean;
  readonly at: number;
}

/** Everything the strip, the sheet and the ghost read; one copy per renderer. */
export interface ApprovalsSnapshot {
  readonly state: ListApprovalsResult;
  readonly ready: boolean;
  readonly offline: boolean;
  readonly stamped: ApprovalStamp | null;
  readonly torn: ReadonlyArray<string>;
  readonly ghost: GhostFrame | null;
  readonly speed: SpeedMode;
}

interface EventEnvelope {
  readonly lane: string;
  readonly event: { readonly _tag: string; readonly [key: string]: unknown };
}

const SETTLE_RELOAD_MS = 460;
const TEAR_MS = 160;
const STAMP_CLEAR_MS = 440;
const RECONNECT_MS = 1000;

const approvalsUrl = (path: string): string => {
  try {
    return resolvePrimaryEnvironmentHttpUrl(`${APPROVALS_HTTP_PREFIX}${path}`);
  } catch {
    return `${APPROVALS_HTTP_PREFIX}${path}`;
  }
};

const requestInit = async (
  method: "GET" | "POST",
  extra: { readonly body?: unknown; readonly accept?: string; readonly signal?: AbortSignal } = {},
): Promise<RequestInit> => {
  const bearer = await readDesktopPrimaryBearerToken().catch(() => null);
  const headers: Record<string, string> = {};
  if (bearer) headers["authorization"] = `Bearer ${bearer}`;
  if (extra.accept !== undefined) headers["accept"] = extra.accept;
  if (method === "POST") headers["content-type"] = "application/json";
  return {
    method,
    credentials: bearer ? "omit" : "same-origin",
    headers,
    ...(method === "POST" ? { body: JSON.stringify(extra.body ?? {}) } : {}),
    ...(extra.signal === undefined ? {} : { signal: extra.signal }),
  };
};

const post = async (path: string, body: unknown = {}) => {
  const response = await fetch(approvalsUrl(path), await requestInit("POST", { body }));
  if (!response.ok) throw new Error("The approval did not go through. Try again.");
};

const METHOD_PATH: Readonly<Record<string, string>> = {
  list: "",
  startMode: "/modes",
  endAllWindows: "/end-all",
  updateSettings: "/settings",
};

const pathFor = (method: string) => METHOD_PATH[method] ?? `/${method}`;

const invoke = async <A>(method: string, input?: unknown): Promise<A | null> => {
  if (areaClient.available) return areaClient.invoke<A>("approvals", method, input);
  const response = await fetch(
    approvalsUrl(pathFor(method)),
    await requestInit(method === "list" ? "GET" : "POST", { body: input }),
  );
  if (!response.ok) return null;
  return (await response.json()) as A;
};

const send = async (method: string, input: unknown) => {
  if (areaClient.available) {
    const result = await areaClient.invoke("approvals", method, input);
    if (result === null) throw new Error("The approval area has no connected handler.");
    return;
  }
  await post(pathFor(method), input);
};

const eventEnvelope = (value: unknown): EventEnvelope | null => {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as { readonly lane?: unknown; readonly event?: unknown };
  if (
    typeof candidate.lane !== "string" ||
    typeof candidate.event !== "object" ||
    candidate.event === null
  )
    return null;
  const event = candidate.event as { readonly _tag?: unknown };
  return typeof event._tag === "string" ? (candidate as EventEnvelope) : null;
};

const ghostTarget = (value: unknown): GhostFrame["target"] | null => {
  if (typeof value !== "object" || value === null) return null;
  const target = value as Record<string, unknown>;
  if (!["x", "y", "width", "height"].every((key) => typeof target[key] === "number")) return null;
  return {
    x: target["x"] as number,
    y: target["y"] as number,
    width: target["width"] as number,
    height: target["height"] as number,
    typedText: typeof target["typedText"] === "string" ? target["typedText"] : null,
  };
};

const speedModes: ReadonlyArray<SpeedMode> = ["lightning", "quick", "normal", "careful", "step"];

const dayWindow = (): StartModeInput["window"] => {
  const end = new Date();
  end.setHours(24, 0, 0, 0);
  return { _tag: "Day", until: end.toISOString() };
};

const modeInput = (
  mode: Exclude<ApprovalMode, "ask">,
  span: ApprovalWindowKind,
): StartModeInput => {
  let window: StartModeInput["window"] = dayWindow();
  if (span === "hour")
    window = { _tag: "Hour", until: new Date(Date.now() + 3_600_000).toISOString() };
  if (span === "always") window = { _tag: "Always" };
  return {
    mode: mode === "everything" ? "allow-everything" : "yolo",
    agent: { _tag: "AllAgents" },
    site: { _tag: "AllSites" },
    window,
  };
};

const INITIAL_SNAPSHOT: ApprovalsSnapshot = {
  state: EMPTY_APPROVALS,
  ready: false,
  offline: false,
  stamped: null,
  torn: [],
  ghost: null,
  speed: "normal",
};

let snapshot = INITIAL_SNAPSHOT;
const listeners = new Set<() => void>();
const timers = new Set<ReturnType<typeof setTimeout>>();
let disconnect: (() => void) | null = null;

const update = (patch: Partial<ApprovalsSnapshot>) => {
  snapshot = { ...snapshot, ...patch };
  for (const listener of listeners) listener();
};

const later = (run: () => void, ms: number) => {
  const timer = setTimeout(() => {
    timers.delete(timer);
    run();
  }, ms);
  timers.add(timer);
};

const load = async () => {
  const next = await invoke<ListApprovalsResult>("list");
  if (next === null) {
    update({ offline: true });
    return;
  }
  update({ state: next, ready: true, offline: false });
};

const receive = (raw: unknown) => {
  const envelope = eventEnvelope(raw);
  if (envelope === null) return;
  if (envelope.lane === "approvals" && envelope.event._tag === "Settled") {
    later(() => void load(), SETTLE_RELOAD_MS);
  } else if (envelope.lane === "approvals") {
    void load();
  }
  if (envelope.lane !== "actions" || envelope.event._tag !== "Ghost") return;
  if (envelope.event["phase"] === "hide") {
    update({ ghost: null });
    return;
  }
  const target = ghostTarget(envelope.event["target"]);
  const speed = envelope.event["speed"];
  const runKey = envelope.event["runKey"];
  if (target !== null && typeof runKey === "string" && speedModes.includes(speed as SpeedMode)) {
    update({
      ghost: {
        runKey,
        target,
        speed: speed as SpeedMode,
        debugger: envelope.event["debugger"] === true,
      },
    });
  }
};

const connect = (): (() => void) => {
  let live = true;
  const controller = new AbortController();
  later(() => void load(), 0);
  const offRequested = areaClient.on("approvals", "requested", () => void load());
  const offSettled = areaClient.on("approvals", "settled", () =>
    later(() => void load(), SETTLE_RELOAD_MS),
  );
  const offGrants = areaClient.on("approvals", "grantsChanged", () => void load());
  const offGhost = areaClient.on("approvals", "ghost", (event) =>
    receive({ lane: "actions", event }),
  );
  const stream = async () => {
    try {
      const response = await fetch(
        approvalsUrl("/events"),
        await requestInit("GET", { accept: "application/x-ndjson", signal: controller.signal }),
      );
      if (!response.ok || response.body === null)
        throw new Error("Approval event stream unavailable.");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let remainder = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const lines = `${remainder}${decoder.decode(value, { stream: true })}`.split("\n");
        remainder = lines.pop() ?? "";
        for (const line of lines) {
          if (line.trim() === "") continue;
          try {
            receive(JSON.parse(line));
          } catch {
            continue;
          }
        }
      }
      if (remainder.trim() !== "") {
        try {
          receive(JSON.parse(remainder));
        } catch {
          return;
        }
      }
      if (live) throw new Error("Approval event stream ended.");
    } catch {
      if (!live) return;
      update({ offline: true });
      later(() => {
        if (!live) return;
        void load();
        void stream();
      }, RECONNECT_MS);
    }
  };
  void stream();
  return () => {
    live = false;
    controller.abort();
    offRequested();
    offSettled();
    offGrants();
    offGhost();
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  };
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  if (disconnect === null) disconnect = connect();
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0 || disconnect === null) return;
    disconnect();
    disconnect = null;
  };
};

const getSnapshot = () => snapshot;

const answer = async (
  requestId: string,
  verdict: ApprovalAnswer["verdict"],
  grantWindow: ApprovalAnswer["window"],
): Promise<ApprovalRequest | undefined | null> => {
  const request = snapshot.state.pending.find((candidate) => candidate.id === requestId);
  const body: ApprovalAnswer = {
    requestId: requestId as ApprovalAnswer["requestId"],
    verdict,
    window: verdict === "deny" ? "once" : grantWindow,
    agentScope: "this-agent",
    siteScope: "this-site",
    answeredOn: "browser",
  };
  try {
    await send("answer", body);
  } catch {
    update({ offline: true });
    return null;
  }
  update({ stamped: { id: requestId, denied: verdict === "deny", at: Date.now() } });
  later(() => update({ torn: [...snapshot.torn, requestId] }), TEAR_MS);
  later(() => {
    update({ torn: snapshot.torn.filter((id) => id !== requestId), stamped: null });
    void load();
  }, STAMP_CLEAR_MS);
  return request;
};

const setMode = async (mode: ApprovalMode, span?: ApprovalWindowKind) => {
  try {
    await send(
      mode === "ask" ? "endAllWindows" : "startMode",
      mode === "ask"
        ? undefined
        : modeInput(mode, span ?? snapshot.state.settings.modeDefaultWindow),
    );
    await load();
  } catch {
    update({ offline: true });
  }
};

const updateSettings = async (settings: ApprovalSettings) => {
  try {
    await send("updateSettings", settings);
    await load();
  } catch {
    update({ offline: true });
  }
};

const revoke = async (grantId: ApprovalGrant["id"]) => {
  try {
    await send("revoke", { grantId });
    await load();
  } catch {
    update({ offline: true });
  }
};

const control = async (name: string, input: unknown = {}) => {
  try {
    await post(`/${name}`, input);
    return true;
  } catch {
    update({ offline: true });
    return false;
  }
};

const setSpeed = (next: SpeedMode, runKey?: string) => {
  void control("speed", { speed: next, ...(runKey === undefined ? {} : { runKey }) }).then(
    (accepted) => {
      if (accepted) update({ speed: next });
    },
  );
};

/**
 * The approval ledger as one renderer-wide store: the mode strip above the page card and the
 * sheet over it read the same snapshot and share one event stream, opened by the first reader
 * and closed with the last.
 */
export function useApprovals() {
  const current = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return { ...current, setSpeed, answer, setMode, updateSettings, revoke, control, load };
}

export function resetApprovalsStore(): void {
  disconnect?.();
  disconnect = null;
  listeners.clear();
  snapshot = INITIAL_SNAPSHOT;
}
