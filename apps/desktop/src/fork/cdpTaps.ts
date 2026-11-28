import { isPixelCdpMethod, isPixelCdpEvent } from "./secrets/pixelCommands.ts";

/**
 * Desktop CDP taps on the preview manager's single debugger per tab. Taps must not throw or detach
 * it. Pixels never reach a tap: its `send` refuses image commands and it gets no screencast frames
 * (the pixel gate takes them). A shared domain stays enabled while any claim holds it; claims
 * fail closed when interception is off.
 */
export interface DesktopCdpTap {
  readonly name: string;
  readonly attached: (
    webContentsId: number,
    send: (method: string, params?: Record<string, unknown>) => Promise<unknown>,
  ) => void;
  readonly message: (
    webContentsId: number,
    method: string,
    params: Record<string, unknown>,
  ) => void;
  readonly detached: (webContentsId: number) => void;
}

export type CdpDomain = "Network";

export type CdpClaimRefusal = "no-debugger" | "not-intercepting";

export interface CdpDomainClaim {
  readonly release: () => void;
  readonly ready: Promise<boolean>;
}

export type CdpClaimResult =
  | ({ readonly ok: true } & CdpDomainClaim)
  | { readonly ok: false; readonly reason: CdpClaimRefusal };

type Send = (method: string, params?: Record<string, unknown>) => Promise<unknown>;
type SendCommand = (
  method: string,
  params?: Record<string, unknown>,
  sessionId?: string,
) => Promise<unknown>;

interface DomainState {
  readonly tokens: Map<symbol, { readonly owner: string; readonly client: boolean }>;
  readonly clientTokens: Array<symbol>;
  enabling: Promise<boolean> | null;
}

interface LiveDebugger {
  readonly raw: Send;
  readonly send: Send;
  readonly domains: Map<CdpDomain, DomainState>;
  readonly intercepting: () => boolean;
  readonly restore: () => void;
}

const CLIENT_OWNER = "cdp-client";
const DOMAIN_COMMAND = /^(Network)\.(enable|disable)$/;

interface PixelSink {
  readonly frame: (webContentsId: number, params: Record<string, unknown>) => void;
  readonly detached: (webContentsId: number) => void;
}

const taps = new Map<string, DesktopCdpTap>();
let pixelSink: PixelSink | null = null;
const live = new Map<number, LiveDebugger>();
const refusals = new Map<CdpClaimRefusal, number>();

const refusePixels: Send = (method) =>
  Promise.reject(
    new Error(`${method} is not available to taps: pixels go through the pixel gate.`),
  );

const guardPixels =
  (send: Send): Send =>
  (method, params) =>
    isPixelCdpMethod(method) ? refusePixels(method) : send(method, params);

const safely = (run: () => void) => {
  try {
    run();
  } catch {
    return;
  }
};

const quietly = (sent: Promise<unknown>) => {
  void sent.catch(() => undefined);
};

const domainOf = (entry: LiveDebugger, domain: CdpDomain): DomainState => {
  let state = entry.domains.get(domain);
  if (state === undefined) {
    state = { tokens: new Map(), clientTokens: [], enabling: null };
    entry.domains.set(domain, state);
  }
  return state;
};

const forgetToken = (state: DomainState, token: symbol): boolean => {
  if (!state.tokens.delete(token)) return false;
  const index = state.clientTokens.indexOf(token);
  if (index >= 0) state.clientTokens.splice(index, 1);
  return true;
};

const releaseToken = (entry: LiveDebugger, domain: CdpDomain, token: symbol) => {
  const state = entry.domains.get(domain);
  if (state === undefined || !forgetToken(state, token) || state.tokens.size > 0) return;
  state.enabling = null;
  quietly(entry.raw(`${domain}.disable`, {}));
};

const settleEnable = (state: DomainState, enabling: Promise<boolean>, token: symbol) =>
  enabling.then((ok) => {
    if (ok) return state.tokens.has(token);
    forgetToken(state, token);
    if (state.enabling === enabling) state.enabling = null;
    return false;
  });

const refuse = (reason: CdpClaimRefusal): CdpClaimResult => {
  refusals.set(reason, (refusals.get(reason) ?? 0) + 1);
  return { ok: false, reason };
};

/**
 * Takes one counted reference on a CDP domain. The first live claim enables the domain and the
 * last release disables it. `ready` resolves false when that enable failed, and the claim is then
 * already gone. A refusal means the tap must not start.
 */
export function claimCdpDomain(
  webContentsId: number,
  domain: CdpDomain,
  owner: string,
): CdpClaimResult {
  const entry = live.get(webContentsId);
  if (entry === undefined) return refuse("no-debugger");
  if (!entry.intercepting()) return refuse("not-intercepting");
  const state = domainOf(entry, domain);
  const token = Symbol(owner);
  state.tokens.set(token, { owner, client: false });
  if (state.enabling === null)
    state.enabling = entry.raw(`${domain}.enable`, {}).then(
      () => true,
      () => false,
    );
  let released = false;
  return {
    ok: true,
    ready: settleEnable(state, state.enabling, token),
    release: () => {
      if (released) return;
      released = true;
      if (live.get(webContentsId) !== entry) return;
      releaseToken(entry, domain, token);
    },
  };
}

/** Claims held per domain and claims refused since start, for inspection and tests. */
export function cdpDomainStatus(webContentsId: number) {
  const entry = live.get(webContentsId);
  const network = entry?.domains.get("Network");
  return {
    attached: entry !== undefined,
    intercepting: entry?.intercepting() ?? false,
    networkClaims: network?.tokens.size ?? 0,
    networkClientClaims: network?.clientTokens.length ?? 0,
    refusals: Object.fromEntries(refusals) as Partial<Record<CdpClaimRefusal, number>>,
  };
}

const interceptDomainCommands = (
  webContentsId: number,
  debuggee: Electron.Debugger,
): LiveDebugger => {
  const target = debuggee as unknown as { sendCommand: SendCommand };
  const hadOwn = Object.hasOwn(target, "sendCommand");
  const original = target.sendCommand;
  const call: SendCommand = (method, params, sessionId) =>
    sessionId === undefined
      ? original.call(debuggee, method, params)
      : original.call(debuggee, method, params, sessionId);
  const domains = new Map<CdpDomain, DomainState>();
  let installed = false;
  const entry: LiveDebugger = {
    raw: (method: string, params?: Record<string, unknown>) => call(method, params),
    send: guardPixels((method, params) => intercepted(method, params)),
    domains,
    intercepting: () => installed && target.sendCommand === intercepted,
    restore: () => {
      if (target.sendCommand !== intercepted) return;
      if (hadOwn) target.sendCommand = original;
      else delete (target as { sendCommand?: SendCommand }).sendCommand;
    },
  };
  const clientEnable = (domain: CdpDomain, method: string, params?: Record<string, unknown>) => {
    const state = domainOf(entry, domain);
    const token = Symbol(CLIENT_OWNER);
    state.tokens.set(token, { owner: CLIENT_OWNER, client: true });
    state.clientTokens.push(token);
    const sent = call(method, params);
    if (state.enabling === null) {
      const enabling = sent.then(
        () => true,
        () => false,
      );
      state.enabling = enabling;
      void enabling.then((ok) => {
        if (!ok && state.enabling === enabling) state.enabling = null;
      });
    }
    return sent.catch((error: unknown) => {
      forgetToken(state, token);
      throw error;
    });
  };
  const clientDisable = (domain: CdpDomain, method: string, params?: Record<string, unknown>) => {
    const state = domainOf(entry, domain);
    const token = state.clientTokens.shift();
    if (token !== undefined) state.tokens.delete(token);
    if (state.tokens.size > 0) return Promise.resolve({});
    state.enabling = null;
    return call(method, params);
  };
  const intercepted: SendCommand = (method, params, sessionId) => {
    const command = sessionId === undefined ? DOMAIN_COMMAND.exec(method) : null;
    if (command === null || live.get(webContentsId)?.domains !== domains)
      return call(method, params, sessionId);
    const domain = command[1] as CdpDomain;
    return command[2] === "enable"
      ? clientEnable(domain, method, params)
      : clientDisable(domain, method, params);
  };
  try {
    target.sendCommand = intercepted;
    installed = target.sendCommand === intercepted;
  } catch {
    installed = false;
  }
  if (!installed) return { ...entry, send: guardPixels(entry.raw), restore: () => undefined };
  return entry;
};

/** The pixel gate's raw sender for a live debugger, or null. Nothing else may import this. */
export function rawCdpSender(webContentsId: number): Send | null {
  return live.get(webContentsId)?.raw ?? null;
}

/** The pixel gate's seat on the debugger's events. Nothing else may import this. */
export function registerPixelSink(sink: PixelSink): () => void {
  pixelSink = sink;
  return () => {
    if (pixelSink === sink) pixelSink = null;
  };
}

/** Registers a tap and attaches it to every live debugger; returns the unregister function. */
export function registerDesktopCdpTap(tap: DesktopCdpTap): () => void {
  taps.set(tap.name, tap);
  for (const [id, entry] of live) safely(() => tap.attached(id, entry.send));
  return () => {
    if (taps.get(tap.name) !== tap) return;
    taps.delete(tap.name);
    for (const id of live.keys()) safely(() => tap.detached(id));
  };
}

export function desktopCdpAttached(webContentsId: number, debuggee: Electron.Debugger): void {
  live.get(webContentsId)?.restore();
  const entry = interceptDomainCommands(webContentsId, debuggee);
  live.set(webContentsId, entry);
  for (const tap of taps.values()) safely(() => tap.attached(webContentsId, entry.send));
}

export function desktopCdpMessage(
  webContentsId: number,
  method: string,
  params: Record<string, unknown>,
): void {
  if (isPixelCdpEvent(method)) {
    const sink = pixelSink;
    if (sink !== null) safely(() => sink.frame(webContentsId, params));
    return;
  }
  if (taps.size === 0) return;
  for (const tap of taps.values()) safely(() => tap.message(webContentsId, method, params));
}

export function desktopCdpDetached(webContentsId: number): void {
  const entry = live.get(webContentsId);
  if (entry === undefined) return;
  live.delete(webContentsId);
  const sink = pixelSink;
  if (sink !== null) safely(() => sink.detached(webContentsId));
  entry.restore();
  for (const tap of taps.values()) safely(() => tap.detached(webContentsId));
}
