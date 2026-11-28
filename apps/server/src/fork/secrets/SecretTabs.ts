/**
 * Secret-bearing tabs: from a fill's queueing until the desktop reports the document gone or its
 * filled fields empty, every page operation (one seam in `preview/ServerBrowser.ts`) is held to
 * the operations that cannot read a value. An unanswered probe keeps the tab closed.
 */
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { REDACTED, scrubRegisteredJson, type RedactLimits, type SecretRegistry } from "./redact.ts";

export class SecretTabRefusal extends Schema.TaggedError<SecretTabRefusal>()("SecretTabRefusal", {
  message: Schema.String,
}) {}

export const isSecretTabRefusal = Schema.is(SecretTabRefusal);

export type SecretStateProbe = (tabId: string) => Promise<boolean | null>;

export interface SecretTabLock {
  readonly tabId: string;
  readonly failures: number;
  readonly sinceMs: number;
}

export interface SecretTabsService {
  readonly beginFill: (tabId: string) => (stillBearing: boolean) => void;
  readonly isMarked: (tabId: string) => boolean;
  readonly clear: (tabId: string) => void;
  readonly locks: () => ReadonlyArray<SecretTabLock>;
  readonly requestUnlock: (tabId: string) => string | null;
  readonly unlock: (tabId: string, gesture: string) => boolean;
  readonly admit: (
    tabId: string | undefined,
    operation: string,
    input: unknown,
  ) => Promise<"open" | "bearing">;
  readonly run: <A>(
    tabId: string | undefined,
    operation: string,
    input: unknown,
    execute: () => Promise<A>,
  ) => Promise<A>;
}

const SAFE_OPERATIONS = new Set([
  "status",
  "snapshot",
  "waitFor",
  "click",
  "hover",
  "select",
  "scroll",
  "type",
  "upload",
  "press",
  "navigate",
  "open",
  "resize",
  "setColorScheme",
  "close",
  "dialog",
  "recordingStop",
]);

const READ_RESULT_OPERATIONS = new Set(["snapshot", "evaluate", "status", "waitFor"]);
const BINARY_KEYS = new Set(["screenshot", "fullScreenshot"]);
const VALUE_SELECTOR = /value|:valid|:invalid|:in-range|:out-of-range|pattern/i;
const BEARING_CACHE_MS = 1_000;
const PROBE_ATTEMPTS = 3;
const PROBE_RETRY_MS = 150;
const STUCK_AFTER_FAILED_ROUNDS = 2;
const GESTURE_TTL_MS = 30_000;
const MAX_GESTURES = 16;

const SEAM_LIMITS: RedactLimits = {
  maxDepth: 64,
  maxNodes: 200_000,
  maxChars: 8_000_000,
};

const REFUSED_SCRIPT =
  "This tab holds a password or code Wheelhouse filled. Page scripts and raw reads are off until the page navigates or the form is submitted and its fields clear.";

const selectorText = (input: Record<string, unknown>): string =>
  ["selector", "locator", "target", "to", "from"]
    .map((key) => input[key])
    .map((value) => (typeof value === "string" ? value : JSON.stringify(value ?? "")))
    .join(" ");

/** Why an operation may not run on a secret-bearing tab, or null when it may. */
const refusalFor = (operation: string, input: unknown): string | null => {
  if (operation === "activate") {
    const activation =
      typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
    return activation["action"] === "click" || activation["action"] === "press"
      ? refusalFor(activation["action"], activation["input"])
      : REFUSED_SCRIPT;
  }
  if (!SAFE_OPERATIONS.has(operation)) return REFUSED_SCRIPT;
  const record =
    typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  if (VALUE_SELECTOR.test(selectorText(record))) {
    return "This tab holds a filled password or code. Selectors that test a field's value are off until the page navigates.";
  }
  if (operation === "press") {
    const key = typeof record["key"] === "string" ? record["key"] : "";
    const modifiers = Array.isArray(record["modifiers"]) ? record["modifiers"] : [];
    if (modifiers.length > 0 || /\+/.test(key) || /^(Copy|Cut|Paste|Insert)$/i.test(key)) {
      return "This tab holds a filled password or code. Key chords (copy, cut, select all) are off until the page navigates.";
    }
  }
  return null;
};

const scrubReadResult = (value: unknown, registry: SecretRegistry): unknown => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return scrubRegisteredJson(value, registry, SEAM_LIMITS);
  }
  const record = value as Record<string, unknown>;
  const kept: Record<string, unknown> = {};
  const rest: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (BINARY_KEYS.has(key)) kept[key] = entry;
    else rest[key] = entry;
  }
  return { ...(scrubRegisteredJson(rest, registry, SEAM_LIMITS) as object), ...kept };
};

const withheldError = (cause: unknown, registry: SecretRegistry): unknown => {
  const message = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
  const scrubbed = registry.scrub(message);
  if (scrubbed === message && !scrubbed.includes(REDACTED)) return cause;
  return new Error("The page operation failed with a message that held a secret; it was withheld.");
};

interface Mark {
  fills: number;
  bearing: boolean;
  confirmedAt: number;
  failedRounds: number;
  failingSince: number;
}

export const makeSecretTabs = (
  probe: SecretStateProbe,
  registry: SecretRegistry,
  now: () => number = Date.now,
  sleep: (ms: number) => Promise<void> = (ms) =>
    Effect.runPromise(Effect.sleep(Duration.millis(ms))),
): SecretTabsService => {
  const marks = new Map<string, Mark>();
  const gestures = new Map<string, { readonly tabId: string; readonly expiresAt: number }>();

  const markOf = (tabId: string): Mark => {
    const existing = marks.get(tabId);
    if (existing !== undefined) return existing;
    const created: Mark = {
      fills: 0,
      bearing: false,
      confirmedAt: Number.NEGATIVE_INFINITY,
      failedRounds: 0,
      failingSince: 0,
    };
    marks.set(tabId, created);
    return created;
  };

  const isStuck = (mark: Mark) => mark.failedRounds >= STUCK_AFTER_FAILED_ROUNDS;

  const probeWithRetry = async (tabId: string, mark: Mark): Promise<boolean | null> => {
    const attempts = isStuck(mark) ? 1 : PROBE_ATTEMPTS;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const state = await probe(tabId).catch(() => null);
      if (state !== null) return state;
      if (marks.get(tabId) !== mark) return null;
      if (attempt < attempts) await sleep(PROBE_RETRY_MS * attempt);
    }
    return null;
  };

  const stillBearing = async (tabId: string, mark: Mark): Promise<boolean> => {
    if (mark.fills > 0) return true;
    if (now() - mark.confirmedAt < BEARING_CACHE_MS) return true;
    const state = await probeWithRetry(tabId, mark);
    if (marks.get(tabId) !== mark) return marks.has(tabId);
    if (state === null) {
      if (mark.failedRounds === 0) mark.failingSince = now();
      mark.failedRounds += 1;
      return true;
    }
    mark.failedRounds = 0;
    if (state === false && mark.fills === 0) {
      marks.delete(tabId);
      return false;
    }
    if (state === true) mark.confirmedAt = now();
    return true;
  };

  const admit: SecretTabsService["admit"] = async (tabId, operation, input) => {
    if (tabId === undefined) {
      if (marks.size === 0) return "open";
      const refusal = refusalFor(operation, input);
      if (refusal !== null) throw new SecretTabRefusal({ message: refusal });
      return "bearing";
    }
    const mark = marks.get(tabId);
    if (mark === undefined) return "open";
    if (!(await stillBearing(tabId, mark))) return "open";
    const refusal = refusalFor(operation, input);
    if (refusal !== null) throw new SecretTabRefusal({ message: refusal });
    return "bearing";
  };

  return {
    beginFill: (tabId) => {
      const mark = markOf(tabId);
      mark.fills += 1;
      let ended = false;
      return (bearing) => {
        if (ended) return;
        ended = true;
        mark.fills -= 1;
        if (bearing) mark.bearing = true;
        if (mark.fills === 0 && !mark.bearing && marks.get(tabId) === mark) marks.delete(tabId);
      };
    },
    isMarked: (tabId) => marks.has(tabId),
    locks: () =>
      [...marks.entries()]
        .filter(([, mark]) => isStuck(mark))
        .map(([tabId, mark]) => ({
          tabId,
          failures: mark.failedRounds,
          sinceMs: mark.failingSince,
        })),
    requestUnlock: (tabId) => {
      const mark = marks.get(tabId);
      if (mark === undefined || !isStuck(mark)) return null;
      const at = now();
      for (const [token, gesture] of gestures) if (gesture.expiresAt <= at) gestures.delete(token);
      if (gestures.size >= MAX_GESTURES) gestures.delete(gestures.keys().next().value as string);
      const token = Buffer.from(SecureRandom.randomBytesUnsafe(24)).toString("base64url");
      gestures.set(token, { tabId, expiresAt: at + GESTURE_TTL_MS });
      return token;
    },
    unlock: (tabId, token) => {
      const gesture = gestures.get(token);
      gestures.delete(token);
      if (gesture === undefined || gesture.tabId !== tabId || gesture.expiresAt <= now())
        return false;
      const mark = marks.get(tabId);
      return mark !== undefined && isStuck(mark) && marks.delete(tabId);
    },
    clear: (tabId) => {
      const mark = marks.get(tabId);
      if (mark !== undefined && mark.fills === 0) marks.delete(tabId);
    },
    admit,
    run: async (tabId, operation, input, execute) => {
      await admit(tabId, operation, input);
      try {
        const result = await execute();
        return (
          READ_RESULT_OPERATIONS.has(operation) ? scrubReadResult(result, registry) : result
        ) as Awaited<ReturnType<typeof execute>>;
      } catch (cause) {
        throw withheldError(cause, registry);
      }
    },
  };
};
