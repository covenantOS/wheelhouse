// @effect-diagnostics nodeBuiltinImport:off -- the prelude hash is a synchronous pure function.
import * as NodeCrypto from "node:crypto";

/**
 * Wheelhouse prompt cache telemetry for pi:
 * one cache event per request, the prelude hash guard, sorted MCP injection and the no-ephemeral-multi-turn
 * assertion, behind the adapter's `reportPiCacheUsage` call and the launch builder's `withForkPiLaunchEnv`.
 */
export interface PiCacheUsageSample {
  readonly threadId: string;
  readonly inputTokens: number | undefined;
  readonly cachedInputTokens: number | undefined;
  readonly outputTokens: number | undefined;
  /** The adapter's model id once it passes it; mission control's per-model limits read it. */
  readonly model?: string | undefined;
}

type PiCacheUsageListener = (sample: PiCacheUsageSample) => void;

const listeners = new Set<PiCacheUsageListener>();

/** @public */
export function onPiCacheUsage(listener: PiCacheUsageListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export interface PiCacheEvent {
  readonly type: "cache.request";
  readonly threadId: string;
  readonly model: string | undefined;
  /** pi's `input`: uncached prompt tokens, disjoint from `cachedInputTokens`. */
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly outputTokens: number;
  /** `cached / (cached + uncached)`, or null for an empty request. */
  readonly hitRate: number | null;
  /** The stable prefix this request reused: its cached tokens. */
  readonly prefixTokens: number;
  /** 1 for the first request of the thread. */
  readonly request: number;
}

type PiCacheEventListener = (event: PiCacheEvent) => void;
const eventListeners = new Set<PiCacheEventListener>();

/** @public */
export function onPiCacheEvent(listener: PiCacheEventListener): () => void {
  eventListeners.add(listener);
  return () => {
    eventListeners.delete(listener);
  };
}

export interface PiPreludeChange {
  readonly type: "cache.prelude_changed";
  readonly threadId: string;
  readonly expectedHash: string;
  readonly observedHash: string;
}

type PiPreludeListener = (change: PiPreludeChange) => void;
const preludeListeners = new Set<PiPreludeListener>();

/** @public */
export function onPiPreludeChanged(listener: PiPreludeListener): () => void {
  preludeListeners.add(listener);
  return () => {
    preludeListeners.delete(listener);
  };
}

interface ThreadState {
  lastInput: number | undefined;
  lastCached: number | undefined;
  requests: number;
  preludeHash: string | undefined;
  preludeChanged: boolean;
}

const threads = new Map<string, ThreadState>();
const MAX_THREADS = 512;

const stateOf = (threadId: string): ThreadState => {
  const existing = threads.get(threadId);
  if (existing !== undefined) return existing;
  const created: ThreadState = {
    lastInput: undefined,
    lastCached: undefined,
    requests: 0,
    preludeHash: undefined,
    preludeChanged: false,
  };
  threads.set(threadId, created);
  for (const oldest of threads.keys()) {
    if (threads.size <= MAX_THREADS) break;
    threads.delete(oldest);
  }
  return created;
};

function emitSafely<T>(set: ReadonlySet<(value: T) => void>, value: T): void {
  for (const listener of set) {
    try {
      listener(value);
    } catch {
      continue;
    }
  }
}

/**
 * Streaming updates repeat one request's usage, so a new request is a sample whose input or cached
 * count differs from the thread's previous sample. Each new request becomes one cache event.
 */
export function reportPiCacheUsage(sample: PiCacheUsageSample): void {
  emitSafely(listeners, sample);
  if (sample.inputTokens === undefined || sample.cachedInputTokens === undefined) return;
  const state = stateOf(sample.threadId);
  if (state.lastInput === sample.inputTokens && state.lastCached === sample.cachedInputTokens) {
    return;
  }
  state.lastInput = sample.inputTokens;
  state.lastCached = sample.cachedInputTokens;
  state.requests += 1;
  const total = sample.inputTokens + sample.cachedInputTokens;
  emitSafely(eventListeners, {
    type: "cache.request",
    threadId: sample.threadId,
    model: sample.model,
    uncachedInputTokens: sample.inputTokens,
    cachedInputTokens: sample.cachedInputTokens,
    outputTokens: sample.outputTokens ?? 0,
    hitRate: total <= 0 ? null : sample.cachedInputTokens / total,
    prefixTokens: sample.cachedInputTokens,
    request: state.requests,
  });
}

export interface PiPreludeInput {
  /** The developer message pi sent, exactly as sent. */
  readonly developerMessage: string;
  /** The tool names of the request, in the order sent. */
  readonly toolNames: ReadonlyArray<string>;
}

/** The hash the guard compares: the developer message and the tool list, in order. */
export function piPreludeHash(input: PiPreludeInput): string {
  return NodeCrypto.createHash("sha256")
    .update(input.developerMessage, "utf8")
    .update("\u0000", "utf8")
    .update(input.toolNames.join("\u0000"), "utf8")
    .digest("hex");
}

/**
 * Records a thread's prelude hash on its first request and reports a later difference once per
 * change. Returns the change, or null when the prelude is the one the thread started with.
 */
export function observePiPrelude(threadId: string, input: PiPreludeInput): PiPreludeChange | null {
  const state = stateOf(threadId);
  const hash = piPreludeHash(input);
  if (state.preludeHash === undefined) {
    state.preludeHash = hash;
    return null;
  }
  if (state.preludeHash === hash) return null;
  const change: PiPreludeChange = {
    type: "cache.prelude_changed",
    threadId,
    expectedHash: state.preludeHash,
    observedHash: hash,
  };
  state.preludeHash = hash;
  state.preludeChanged = true;
  emitSafely(preludeListeners, change);
  return change;
}

/** True once a thread's prelude has changed; mission control draws that run red. */
export function piPreludeChanged(threadId: string): boolean {
  return threads.get(threadId)?.preludeChanged === true;
}

/** @public */
export function forgetPiThread(threadId: string): void {
  threads.delete(threadId);
}

const bySortedName = <T extends { readonly name: string }>(left: T, right: T): number =>
  left.name < right.name ? -1 : left.name > right.name ? 1 : 0;

/** Sorts MCP tool entries by name; the tool list is part of the cached prefix. */
export function sortMcpTools<T extends { readonly name: string }>(tools: ReadonlyArray<T>): T[] {
  return tools.toSorted(bySortedName);
}

/**
 * Sorts an `mcp.json`-shaped value: server keys alphabetically, and any `tools` array of named
 * entries or plain names by name. Object iteration order is not a contract.
 */
export function sortMcpConfig<T>(config: T): T {
  if (Array.isArray(config)) return config.map((entry) => sortMcpConfig(entry)) as T;
  if (config === null || typeof config !== "object") return config;
  const record = config as Record<string, unknown>;
  const entries = Object.keys(record)
    .toSorted()
    .map((key) => {
      const value = record[key];
      if (key === "tools" && Array.isArray(value)) {
        const named = value.every(
          (entry) => typeof entry === "object" && entry !== null && "name" in entry,
        );
        const sorted = named
          ? sortMcpTools(value as ReadonlyArray<{ readonly name: string }>)
          : value.every((entry) => typeof entry === "string")
            ? (value as string[]).toSorted()
            : value;
        return [key, sortMcpConfig(sorted)] as const;
      }
      return [key, sortMcpConfig(value)] as const;
    });
  return Object.fromEntries(entries) as T;
}

/** A thread with more than one turn never runs `--no-session`: every turn would pay full price. */
export function assertNotEphemeralMultiTurn(input: {
  readonly ephemeral: boolean;
  readonly turnCount: number;
}): void {
  if (input.ephemeral && input.turnCount > 1) {
    throw new Error(
      "A pi thread with more than one turn cannot be ephemeral: --no-session never uses the prompt cache.",
    );
  }
}

export function withForkPiLaunchEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return env;
}
