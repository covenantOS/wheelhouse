/**
 * Server-side CDP taps. `ServerBrowser` reports each tab's
 * CDP session here once (one seam call); lanes register taps for the Network domain, recorder
 * frames or DOM subscriptions without another upstream hunk. Taps must not throw.
 */
export interface ServerCdpSession {
  readonly send: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  readonly on: (event: string, listener: (params: unknown) => void) => void;
  readonly off: (event: string, listener: (params: unknown) => void) => void;
}

export interface ServerCdpTabRef {
  readonly threadId: string;
  readonly tabId: string;
}

export interface ServerCdpTap {
  readonly name: string;
  readonly attached: (tab: ServerCdpTabRef, session: ServerCdpSession) => void;
  readonly detached: (tab: ServerCdpTabRef) => void;
}

export type CdpDomain = "Network";

interface DomainHolders {
  readonly tokens: Set<symbol>;
  enabling: Promise<boolean> | null;
}

const claims = new WeakMap<ServerCdpSession, Map<CdpDomain, DomainHolders>>();

export interface ServerCdpDomainClaim {
  readonly release: () => void;
  readonly ready: Promise<boolean>;
}

/**
 * Takes one counted reference on a CDP domain of one session. The first live claim enables the
 * domain and the last release disables it. `ready` resolves false when that enable failed, and
 * the claim is then already gone. Releasing twice does nothing.
 */
export function claimServerCdpDomain(
  session: ServerCdpSession,
  domain: CdpDomain,
  owner: string,
): ServerCdpDomainClaim {
  const byDomain = claims.get(session) ?? new Map<CdpDomain, DomainHolders>();
  claims.set(session, byDomain);
  const holders = byDomain.get(domain) ?? { tokens: new Set<symbol>(), enabling: null };
  byDomain.set(domain, holders);
  const token = Symbol(owner);
  holders.tokens.add(token);
  if (holders.enabling === null)
    holders.enabling = session.send(`${domain}.enable`, {}).then(
      () => true,
      () => false,
    );
  const enabling = holders.enabling;
  const ready = enabling.then((ok) => {
    if (ok) return holders.tokens.has(token);
    holders.tokens.delete(token);
    if (holders.enabling === enabling) holders.enabling = null;
    return false;
  });
  return {
    ready,
    release: () => {
      if (!holders.tokens.delete(token) || holders.tokens.size > 0) return;
      holders.enabling = null;
      void session.send(`${domain}.disable`, {}).catch(() => undefined);
    },
  };
}

const taps = new Map<string, ServerCdpTap>();
const live = new Map<
  string,
  { readonly tab: ServerCdpTabRef; readonly session: ServerCdpSession }
>();

const keyOf = (tab: ServerCdpTabRef) => `${tab.threadId}\u0000${tab.tabId}`;

const safely = (run: () => void) => {
  try {
    run();
  } catch {
    return;
  }
};

/** Registers a tap and attaches it to every live tab; returns the unregister function. */
export function registerServerCdpTap(tap: ServerCdpTap): () => void {
  taps.set(tap.name, tap);
  for (const entry of live.values()) safely(() => tap.attached(entry.tab, entry.session));
  return () => {
    if (taps.get(tap.name) !== tap) return;
    taps.delete(tap.name);
    for (const entry of live.values()) safely(() => tap.detached(entry.tab));
  };
}

/** The seam call from `ServerBrowser` after it opens a tab's CDP session. */
export function serverCdpSessionOpened(
  tab: ServerCdpTabRef,
  session: ServerCdpSession,
  page: { readonly once: (event: "close", listener: () => void) => unknown },
): void {
  const key = keyOf(tab);
  live.set(key, { tab, session });
  for (const tap of taps.values()) safely(() => tap.attached(tab, session));
  page.once("close", () => {
    if (live.get(key)?.session !== session) return;
    live.delete(key);
    for (const tap of taps.values()) safely(() => tap.detached(tab));
  });
}

interface PlaywrightLikeCdpSession {
  readonly send: (method: never, params?: never) => Promise<unknown>;
  readonly on: (event: never, listener: never) => unknown;
  readonly off: (event: never, listener: never) => unknown;
}

/** Wraps Playwright's typed `CDPSession` in the untyped tap surface. */
export function tapSessionOf(cdp: PlaywrightLikeCdpSession): ServerCdpSession {
  const untyped = cdp as unknown as {
    send: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
    on: (event: string, listener: (params: unknown) => void) => void;
    off: (event: string, listener: (params: unknown) => void) => void;
  };
  return {
    send: (method, params) => untyped.send(method, params),
    on: (event, listener) => untyped.on(event, listener),
    off: (event, listener) => untyped.off(event, listener),
  };
}
