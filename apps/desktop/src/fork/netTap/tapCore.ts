/**
 * One tab's network capture, byte-identical in the desktop and server taps. A path word, query
 * key or JSON key leaves only as a typed placeholder or salted hash unless Will approved it as
 * structure for that origin; values never leave, header values only until the probe names them.
 */
import { hmac as hmacSha } from "@noble/hashes/hmac";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, randomBytes } from "@noble/hashes/utils";

export interface NetworkWatch {
  readonly id: string;
  readonly pathTemplate: string;
  readonly field: string | null;
  readonly equals: unknown;
}

export interface TapHeader {
  readonly name: string;
  readonly source: string;
  readonly sourceKey: string | null;
}

export interface TapSample {
  readonly method: string;
  readonly url: string;
  readonly requestHeaders: ReadonlyArray<TapHeader>;
  readonly requestBody: unknown;
  readonly responseStatus: number;
  readonly responseBody: unknown;
  readonly matched?: ReadonlyArray<string>;
}

export interface PendingExchange {
  readonly method: string;
  readonly url: string;
  readonly origin: string;
  matchPath: ReadonlyArray<string>;
  readonly headerNames: ReadonlyArray<string>;
  headerValues: Readonly<Record<string, string>>;
  resolved: ReadonlyMap<
    string,
    { readonly source: string; readonly sourceKey: string | null }
  > | null;
  readonly requestBody: unknown;
  status: number;
  responseJson: boolean;
  readonly jsonExpected: boolean;
}

const KNOWN_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const API_TYPES = new Set(["XHR", "Fetch"]);
const JSON_MIME = /(^|[/+])json($|;|\s)/i;
const AUTH_LIKE =
  /^authorization$|token|csrf|xsrf|api[-_]?key|apikey|auth|session|signature|device|client[-_]?id|x-csrf|x-xsrf/i;
const BROWSER_OWNED = new Set([
  "accept",
  "accept-encoding",
  "accept-language",
  "cache-control",
  "connection",
  "content-length",
  "content-type",
  "cookie",
  "dnt",
  "host",
  "origin",
  "pragma",
  "priority",
  "referer",
  "sec-ch-ua",
  "sec-ch-ua-mobile",
  "sec-ch-ua-platform",
  "sec-fetch-dest",
  "sec-fetch-mode",
  "sec-fetch-site",
  "sec-fetch-user",
  "upgrade-insecure-requests",
  "user-agent",
]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIGITS = /^\d+$/;
const DATE = /^(19|20)\d{2}(-\d{2}(-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?)?)?$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HEX = /^(?=.*\d)(?=.*[a-f])[0-9a-f]{8,}$/i;
const PREFIXED_ID = /^[a-z]{1,8}[_-](?=[A-Za-z0-9]*\d)[A-Za-z0-9]+$/;
const ALNUM_ID = /^(?=.*\d)(?=.*[A-Za-z])[A-Za-z0-9]{6,}$/;
const OPAQUE = /^[A-Za-z0-9_+/=.~-]{20,}$/;
const SEGMENT_WORD = /^[A-Za-z](?:[A-Za-z0-9_-]{0,38}[A-Za-z0-9])?(?:\.(?:json|xml|html?|csv))?$/i;
const KEY_WORD = /^[@$]?[A-Za-z_][A-Za-z0-9_-]{0,39}$/;
const QUERY_WORD = /^[A-Za-z_][A-Za-z0-9_.[\]-]{0,39}$/;
const SENSITIVE_ROUTE =
  /^(tokens?|reset|reset[-_]?password|verify|verification|confirm|confirmation|invites?|invitations?|magic|magic[-_]?links?|unsubscribe|keys?|api[-_]?keys?|secrets?|sessions?|oauth|password|passwords|otp|codes?|share|shared|signatures?|sig|activate|activation|login[-_]?links?)$/i;
const UNSAFE_DECODED = /[/\\?#\u0000-\u001f\u007f]/;
const MAX_DEPTH = 8;
const MAX_KEYS = 128;
const MAX_ITEMS = 3;
const DEFAULT_MAX_PENDING = 256;

export type WordKind = "segment" | "key";

type Shape = "num" | "uuid" | "date" | "email" | "hex" | "id" | "token" | "text" | "word";

const shapeOf = (text: string, word: RegExp): Shape => {
  if (DIGITS.test(text)) return "num";
  if (UUID.test(text)) return "uuid";
  if (DATE.test(text)) return "date";
  if (EMAIL.test(text)) return "email";
  if (HEX.test(text)) return "hex";
  if (PREFIXED_ID.test(text) || ALNUM_ID.test(text)) return "id";
  if (word.test(text)) return "word";
  if (OPAQUE.test(text)) return "token";
  return "text";
};

/** Words Will approved as structure, per origin. */
export type ApprovedWords = Readonly<
  Record<string, { readonly segments: ReadonlyArray<string>; readonly keys: ReadonlyArray<string> }>
>;

export interface LedgerConfig {
  readonly salt: Uint8Array;
  readonly approved: ApprovedWords;
}

const hmac = (salt: Uint8Array, parts: ReadonlyArray<string>) =>
  bytesToHex(hmacSha(sha256, salt, new TextEncoder().encode(parts.join("\u0000"))));

/** The placeholder a ledger with this salt sends for a word; the salt holder can check a name. */
export const placeholderFor = (
  salt: Uint8Array,
  origin: string,
  kind: WordKind,
  word: string,
): string => `{${kind === "segment" ? "w" : "k"}-${hmac(salt, [kind, origin, word]).slice(0, 8)}}`;

/**
 * Renders words for the tap. Nothing is learned from traffic: a word leaves as itself only when
 * the configured approvals name it for that origin, and as a salted placeholder otherwise.
 */
export const makeStructureLedger = (options: { readonly salt?: Uint8Array } = {}) => {
  let salt = options.salt ?? randomBytes(32);
  let configured = options.salt !== undefined;
  let approved = new Map<string, { segment: Set<string>; key: Set<string> }>();

  const configure = (config: LedgerConfig) => {
    salt = config.salt;
    configured = true;
    approved = new Map(
      Object.entries(config.approved).map(([origin, words]) => [
        origin,
        { segment: new Set(words.segments), key: new Set(words.keys) },
      ]),
    );
  };

  const isApproved = (origin: string, kind: WordKind, word: string) =>
    approved.get(origin)?.[kind].has(word) ?? false;

  const render = (origin: string, kind: WordKind, text: string, pattern: RegExp): string => {
    const shape = shapeOf(text, pattern);
    if (shape !== "word") return `{${shape}}`;
    return isApproved(origin, kind, text) ? text : placeholderFor(salt, origin, kind, text);
  };

  const url = (
    raw: string,
  ): { readonly url: string; readonly matchPath: ReadonlyArray<string> } | null => {
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      return null;
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    const segments = decodedSegments(parsed.pathname);
    if (segments === null) return null;
    const origin = parsed.origin;
    const keys = [...new Set(parsed.searchParams.keys())];
    const path = segments
      .map((segment, index) => {
        if (index > 0 && SENSITIVE_ROUTE.test(segments[index - 1]!)) {
          const shape = shapeOf(segment, SEGMENT_WORD);
          return `{${shape === "word" ? "text" : shape}}`;
        }
        const token = render(origin, "segment", segment, SEGMENT_WORD);
        return token.startsWith("{") ? token : encodeURIComponent(token);
      })
      .join("/");
    const renderedKeys = [
      ...new Set(
        keys.map((key) => {
          const token = render(origin, "key", key, QUERY_WORD);
          return token.startsWith("{") ? token : encodeURIComponent(token);
        }),
      ),
    ];
    const query =
      renderedKeys.length === 0 ? "" : `?${renderedKeys.map((key) => `${key}=`).join("&")}`;
    return { url: `${origin}/${path}${query}`, matchPath: segments };
  };

  const shape = (origin: string, value: unknown, depth = 0): unknown => {
    if (value === null || value === undefined) return null;
    if (typeof value === "string") return "";
    if (typeof value === "number") return 0;
    if (typeof value === "boolean") return false;
    if (depth >= MAX_DEPTH) return null;
    if (Array.isArray(value))
      return value.slice(0, MAX_ITEMS).map((item) => shape(origin, item, depth + 1));
    if (typeof value === "object") {
      const out: Record<string, unknown> = {};
      let count = 0;
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
        if (count >= MAX_KEYS) break;
        const name = render(origin, "key", key, KEY_WORD);
        if (Object.hasOwn(out, name)) continue;
        out[name] = shape(origin, child, depth + 1);
        count += 1;
      }
      return out;
    }
    return null;
  };

  /** The JSON's shape: approved keys stay, others become placeholders, every leaf empty. */
  const json = (origin: string, value: unknown): unknown => shape(origin, value);

  return {
    url,
    json,
    configure,
    isApproved,
    isConfigured: () => configured,
    renderKey: (origin: string, key: string) => render(origin, "key", key, KEY_WORD),
  };
};

export type StructureLedger = ReturnType<typeof makeStructureLedger>;

const processLedger = makeStructureLedger();

const decodedSegments = (pathname: string): ReadonlyArray<string> | null => {
  const out: string[] = [];
  for (const raw of pathname.split("/").filter(Boolean)) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (decoded === "." || decoded === ".." || UNSAFE_DECODED.test(decoded)) return null;
    out.push(decoded);
  }
  return out;
};

const headerOf = (headers: Record<string, unknown>, name: string): string | undefined => {
  for (const [key, value] of Object.entries(headers))
    if (key.toLowerCase() === name) return String(value);
  return undefined;
};

/** requestWillBeSent params → a pending exchange, or null for anything that is not a JSON API call. */
export const onRequest = (
  params: Record<string, unknown>,
  ledger: StructureLedger = processLedger,
): PendingExchange | null => {
  const type = params["type"];
  if (typeof type !== "string" || !API_TYPES.has(type)) return null;
  const request = params["request"] as
    | {
        method?: string;
        url?: string;
        headers?: Record<string, unknown>;
        postData?: string;
        hasPostData?: boolean;
      }
    | undefined;
  if (request?.method === undefined || request.url === undefined) return null;
  const method = request.method.toUpperCase();
  if (!KNOWN_METHODS.has(method)) return null;
  const headers = request.headers ?? {};
  let parsedBody: unknown = null;
  if (request.postData !== undefined) {
    if (!JSON_MIME.test(headerOf(headers, "content-type") ?? "")) return null;
    try {
      parsedBody = JSON.parse(request.postData);
    } catch {
      return null;
    }
  } else if (request.hasPostData === true) {
    return null;
  }
  const structural = ledger.url(request.url);
  if (structural === null) return null;
  const origin = new URL(request.url).origin;
  const requestBody = request.postData === undefined ? null : ledger.json(origin, parsedBody);
  const headerValues: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() !== "cookie" && AUTH_LIKE.test(name)) headerValues[name] = String(value);
  }
  return {
    method,
    url: structural.url,
    origin,
    matchPath: structural.matchPath,
    headerNames: Object.keys(headers).map((name) => name.slice(0, 128)),
    headerValues,
    resolved: null,
    requestBody,
    status: 0,
    responseJson: false,
    jsonExpected: requestBody !== null,
  };
};

export const onResponse = (
  pending: PendingExchange | undefined,
  params: Record<string, unknown>,
): void => {
  if (pending === undefined) return;
  const response = params["response"] as { status?: number; mimeType?: string } | undefined;
  pending.status = response?.status ?? 0;
  pending.responseJson = response?.mimeType !== undefined && JSON_MIME.test(response.mimeType);
};

const headerDraft = (name: string, pending: PendingExchange): TapHeader => {
  const lower = name.toLowerCase();
  const hit = pending.resolved?.get(lower);
  return {
    name,
    source:
      hit?.source ??
      (lower === "cookie"
        ? "cookie"
        : AUTH_LIKE.test(name) && !BROWSER_OWNED.has(lower)
          ? "constant"
          : "none"),
    sourceKey: hit?.sourceKey ?? null,
  };
};

const fieldAt = (value: unknown, dottedPath: string): unknown => {
  let current: unknown = value;
  for (const part of dottedPath.split(".")) {
    if (part.endsWith("[]")) {
      const key = part.slice(0, -2);
      const list = key === "" ? current : (current as Record<string, unknown> | null)?.[key];
      current = Array.isArray(list) ? list : undefined;
      continue;
    }
    if (Array.isArray(current)) {
      current = current.map((item) => (item as Record<string, unknown> | null)?.[part]);
      continue;
    }
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
};

const templateMatches = (template: string, path: ReadonlyArray<string>): boolean => {
  const want = template.split(/[?#]/, 1)[0]!.split("/").filter(Boolean);
  if (want.length !== path.length) return false;
  return want.every(
    (segment, index) => /^\{[A-Za-z][A-Za-z0-9]*\}$/.test(segment) || segment === path[index],
  );
};

/** Fold a finished exchange into a structural sample; equals predicates run on the raw body here. */
export const finishExchange = (
  pending: PendingExchange,
  rawResponseBody: unknown,
  watches: ReadonlyArray<NetworkWatch>,
  ledger: StructureLedger = processLedger,
): TapSample | null => {
  const responseBody =
    rawResponseBody === null ? null : ledger.json(pending.origin, rawResponseBody);
  if (responseBody === null && pending.requestBody === null && !pending.jsonExpected) return null;
  const matched = watches
    .filter(
      (watch) =>
        watch.field !== null &&
        watch.equals !== null &&
        watch.equals !== undefined &&
        templateMatches(watch.pathTemplate, pending.matchPath) &&
        JSON.stringify(fieldAt(rawResponseBody, watch.field)) === JSON.stringify(watch.equals),
    )
    .map((watch) => watch.id);
  pending.matchPath = [];
  return {
    method: pending.method,
    url: pending.url,
    requestHeaders: pending.headerNames.map((name) => headerDraft(name, pending)),
    requestBody: pending.requestBody,
    responseStatus: pending.status,
    responseBody,
    ...(matched.length > 0 ? { matched } : {}),
  };
};

export interface NetworkClaim {
  readonly release: () => void;
  readonly ready: Promise<boolean>;
}

export interface TabTapOptions {
  readonly send: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  readonly probeSource: () => string | null;
  readonly watches: () => ReadonlyArray<NetworkWatch>;
  readonly emit: (sample: TapSample) => void;
  /** One counted reference on the Network domain, or null when capture must not start. */
  readonly claimNetwork: () => NetworkClaim | null;
  /** Exchanges dropped unseen (pending eviction); the consumer must surface the count. */
  readonly overflow?: ((dropped: number) => void) | undefined;
  readonly maxPending?: number | undefined;
  readonly ledger?: StructureLedger | undefined;
}

/**
 * The per-tab state machine. Capture runs only while it holds a Network claim: a refused claim
 * never starts it, a failed enable stops it, and turning off releases the claim. Stopping drops
 * every pending exchange and header value and ignores probe answers or bodies from before.
 */
export const makeTabTap = (options: TabTapOptions) => {
  const maxPending = options.maxPending ?? DEFAULT_MAX_PENDING;
  const ledger = options.ledger ?? processLedger;
  const pending = new Map<string, PendingExchange>();
  let enabled = false;
  let claim: NetworkClaim | null = null;
  let refused = 0;
  let failedEnables = 0;
  let generation = 0;

  const forget = (exchange: PendingExchange) => {
    exchange.headerValues = {};
    exchange.resolved = null;
    exchange.matchPath = [];
  };

  const clear = () => {
    for (const exchange of pending.values()) forget(exchange);
    pending.clear();
    generation += 1;
  };

  const stop = () => {
    enabled = false;
    clear();
    const held = claim;
    claim = null;
    held?.release();
  };

  const setEnabled = (on: boolean) => {
    if (on === enabled) return;
    if (!on) return stop();
    const granted = options.claimNetwork();
    if (granted === null) {
      refused += 1;
      return;
    }
    enabled = true;
    generation += 1;
    claim = granted;
    void granted.ready.then((ok) => {
      if (ok || claim !== granted) return;
      failedEnables += 1;
      stop();
    });
  };

  const probe = (requestId: string, exchange: PendingExchange) => {
    const source = options.probeSource();
    const pairs = Object.entries(exchange.headerValues).map(([name, value]) => ({ name, value }));
    if (source === null || pairs.length === 0) return;
    const asked = generation;
    void options
      .send("Runtime.evaluate", {
        expression: `(${source})(${JSON.stringify(pairs)})`,
        returnByValue: true,
      })
      .then((result) => {
        if (asked !== generation || pending.get(requestId) !== exchange) return;
        const value = (result as { result?: { value?: unknown } } | undefined)?.result?.value;
        if (!Array.isArray(value)) return;
        exchange.resolved = new Map(
          (value as ReadonlyArray<{ name: string; source: string; sourceKey: string | null }>).map(
            (entry) => [
              String(entry.name).toLowerCase(),
              { source: String(entry.source), sourceKey: entry.sourceKey ?? null },
            ],
          ),
        );
        exchange.headerValues = {};
      })
      .catch(() => undefined);
  };

  const finish = (requestId: string) => {
    const exchange = pending.get(requestId);
    if (exchange === undefined) return;
    pending.delete(requestId);
    exchange.headerValues = {};
    const asked = generation;
    const emit = (raw: unknown) => {
      if (asked !== generation) return;
      const sample = finishExchange(exchange, raw, options.watches(), ledger);
      exchange.resolved = null;
      if (sample !== null) options.emit(sample);
    };
    if (!exchange.responseJson) {
      emit(null);
      return;
    }
    void options
      .send("Network.getResponseBody", { requestId })
      .then((result) => {
        const body = result as { body?: string; base64Encoded?: boolean } | undefined;
        if (body?.body === undefined || body.base64Encoded === true) return emit(null);
        let parsed: unknown = null;
        try {
          parsed = JSON.parse(body.body);
        } catch {
          parsed = null;
        }
        emit(parsed);
      })
      .catch(() => {
        exchange.resolved = null;
        exchange.matchPath = [];
      });
  };

  const message = (method: string, params: Record<string, unknown>) => {
    if (!enabled || !method.startsWith("Network.")) return;
    if (method.startsWith("Network.webSocket") || method.startsWith("Network.eventSource")) return;
    const requestId = params["requestId"];
    if (typeof requestId !== "string") return;
    if (method === "Network.requestWillBeSent") {
      const exchange = onRequest(params, ledger);
      const previous = pending.get(requestId);
      if (previous !== undefined) {
        forget(previous);
        pending.delete(requestId);
      }
      if (exchange === null) return;
      let evicted = 0;
      while (pending.size >= maxPending) {
        const oldest = pending.keys().next().value!;
        forget(pending.get(oldest)!);
        pending.delete(oldest);
        evicted += 1;
      }
      if (evicted > 0) options.overflow?.(evicted);
      pending.set(requestId, exchange);
      probe(requestId, exchange);
      return;
    }
    if (method === "Network.responseReceived") {
      onResponse(pending.get(requestId), params);
      return;
    }
    if (method === "Network.loadingFinished") {
      finish(requestId);
      return;
    }
    if (method === "Network.loadingFailed") {
      const exchange = pending.get(requestId);
      if (exchange !== undefined) forget(exchange);
      pending.delete(requestId);
    }
  };

  const detach = () => {
    clear();
    enabled = false;
    claim = null;
  };

  const inspect = () => ({
    enabled,
    claimed: claim !== null,
    refused,
    failedEnables,
    pending: pending.size,
    pendingIds: [...pending.keys()],
    headerValues: [...pending.values()].filter(
      (exchange) => Object.keys(exchange.headerValues).length > 0,
    ).length,
    resolved: [...pending.values()].filter((exchange) => exchange.resolved !== null).length,
  });

  return { setEnabled, message, detach, inspect, isEnabled: () => enabled };
};

export type TabTap = ReturnType<typeof makeTabTap>;
