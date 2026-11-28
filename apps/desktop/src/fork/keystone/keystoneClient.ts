import { parsePolicyTargetUrl } from "@t3tools/shared/keystonePolicy";
import * as Schema from "effect/Schema";
import {
  DEFAULT_KEYSTONE_BASE_URL,
  DEFAULT_KEYSTONE_GATEWAY_URL,
  DEFAULT_KEYSTONE_MCP_URL,
  KeystoneRemoteEnforcementBinding,
  type KeystoneCloudConfig,
  type KeystoneExecutionTarget,
  type TeachHealEvent,
  type TeachKeystoneCaptureBundle,
  type TeachKeystoneRunResult,
  type TeachKeystoneScript,
} from "@t3tools/contracts";

const decodeEnforcementBinding = Schema.decodeUnknownSync(KeystoneRemoteEnforcementBinding);

const originOfUrl = (rawUrl: string): string | null => {
  const parsed = parsePolicyTargetUrl(rawUrl);
  return parsed.ok ? parsed.origin : null;
};

export const parseStrictKeystoneUrl = (raw: string | null | undefined): string | null => {
  if (raw === null || raw === undefined || raw.trim().length === 0) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  const hostname = parsed.hostname.toLowerCase();
  const isLoopback = hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback)) {
    return null;
  }
  if (parsed.hostname.trim().length === 0) return null;
  parsed.username = "";
  parsed.password = "";
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString().replace(/\/+$/, "");
};

export const sanitizeKeystoneUrl = (raw: string | null | undefined, fallback: string): string =>
  parseStrictKeystoneUrl(raw) ?? fallback;

export interface KeystoneClientOptions {
  readonly baseUrl?: string;
  readonly mcpUrl?: string;
  readonly gatewayUrl?: string;
  readonly executionTarget?: KeystoneExecutionTarget;
  readonly browserToken?: string | null;
  readonly workspaceName?: string | null;
  readonly browserLabel?: string | null;
  readonly fetchImpl?: typeof fetch;
}

export interface KeystonePairResponse {
  readonly token: string;
  readonly workspace: string;
  readonly browser: string;
}

export interface KeystoneRecordingUploadResponse {
  readonly recordingId: string;
  readonly uploaded: boolean;
  readonly draftToolName?: string;
}

/**
 * Dependency-free Keystone Cloud client talking to `keystonecloud.ai` (MCP, Gateway, and API
 * Anything browser bridge). Configurable base URL, never embeds secrets in URLs.
 */
export class KeystoneClient {
  private baseUrl: string;
  private mcpUrl: string;
  private gatewayUrl: string;
  private executionTarget: KeystoneExecutionTarget;
  private browserToken: string | null;
  private pairedOrigin: string | null;
  private workspaceName: string | null;
  private browserLabel: string | null;
  private readonly fetchImpl: typeof fetch;
  private liveKillSwitchChecker: ((sessionId?: string) => Promise<boolean> | boolean) | null = null;

  constructor(options: KeystoneClientOptions = {}) {
    this.baseUrl = sanitizeKeystoneUrl(options.baseUrl, DEFAULT_KEYSTONE_BASE_URL);
    this.mcpUrl = sanitizeKeystoneUrl(
      options.mcpUrl,
      options.baseUrl ? `${this.baseUrl}/mcp` : DEFAULT_KEYSTONE_MCP_URL,
    );
    this.gatewayUrl = sanitizeKeystoneUrl(
      options.gatewayUrl,
      options.baseUrl ? `${this.baseUrl}/ai/v1` : DEFAULT_KEYSTONE_GATEWAY_URL,
    );
    this.executionTarget = options.executionTarget ?? "local";
    this.browserToken = options.browserToken ?? null;
    this.pairedOrigin = this.browserToken !== null ? originOfUrl(this.baseUrl) : null;
    this.workspaceName = options.workspaceName ?? null;
    this.browserLabel = options.browserLabel ?? "Wheelhouse";
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  getConfig(): KeystoneCloudConfig {
    const currentOrigin = originOfUrl(this.baseUrl);
    const connected =
      this.browserToken !== null &&
      this.pairedOrigin !== null &&
      currentOrigin !== null &&
      this.pairedOrigin === currentOrigin;
    return {
      baseUrl: this.baseUrl,
      mcpUrl: this.mcpUrl,
      gatewayUrl: this.gatewayUrl,
      executionTarget: this.executionTarget,
      connected,
      workspaceName: connected ? this.workspaceName : null,
      browserLabel: this.browserLabel,
    };
  }

  setExecutionTarget(target: KeystoneExecutionTarget): KeystoneCloudConfig {
    this.executionTarget = target;
    return this.getConfig();
  }

  updateEndpoints(patch: {
    readonly baseUrl?: string | undefined;
    readonly mcpUrl?: string | undefined;
    readonly gatewayUrl?: string | undefined;
  }): KeystoneCloudConfig {
    const previousOrigin = originOfUrl(this.baseUrl);
    if (patch.baseUrl !== undefined) {
      this.baseUrl = sanitizeKeystoneUrl(patch.baseUrl, this.baseUrl);
      if (originOfUrl(this.baseUrl) !== previousOrigin) {
        this.browserToken = null;
        this.pairedOrigin = null;
        this.workspaceName = null;
      }
      if (patch.mcpUrl === undefined) this.mcpUrl = `${this.baseUrl}/mcp`;
      if (patch.gatewayUrl === undefined) this.gatewayUrl = `${this.baseUrl}/ai/v1`;
    }
    if (patch.mcpUrl !== undefined) {
      this.mcpUrl = sanitizeKeystoneUrl(patch.mcpUrl, this.mcpUrl);
    }
    if (patch.gatewayUrl !== undefined) {
      this.gatewayUrl = sanitizeKeystoneUrl(patch.gatewayUrl, this.gatewayUrl);
    }
    return this.getConfig();
  }

  private headers(targetUrl: string): Record<string, string> {
    const out: Record<string, string> = { "content-type": "application/json" };
    const targetOrigin = originOfUrl(targetUrl);
    if (
      this.browserToken !== null &&
      this.pairedOrigin !== null &&
      targetOrigin !== null &&
      targetOrigin === this.pairedOrigin
    ) {
      out.authorization = `Bearer ${this.browserToken}`;
    }
    return out;
  }

  setLiveKillSwitchChecker(
    checker: ((sessionId?: string) => Promise<boolean> | boolean) | null,
  ): void {
    this.liveKillSwitchChecker = checker;
  }

  private async assertLiveClear(
    operation: string,
    signal?: AbortSignal,
    sessionId?: string | null,
  ): Promise<void> {
    if (signal?.aborted) {
      throw new Error(`Keystone Cloud ${operation} aborted because the kill-switch became active.`);
    }
    if (this.liveKillSwitchChecker !== null) {
      const revoked = await this.liveKillSwitchChecker(sessionId ?? undefined);
      if (revoked || signal?.aborted) {
        throw new Error(
          `Keystone Cloud ${operation} blocked because the live kill-switch is active.`,
        );
      }
    }
  }

  private async authenticatedFetch(url: string, init: RequestInit): Promise<Response> {
    const response = await this.fetchImpl(url, {
      ...init,
      redirect: "error",
    });
    if (
      response.redirected ||
      response.type === "opaqueredirect" ||
      (response.status >= 300 && response.status < 400)
    ) {
      throw new Error(
        `Keystone Cloud request rejected unexpected HTTP redirect (status ${response.status}).`,
      );
    }
    return response;
  }

  async pair(
    endpoint: string | undefined,
    token: string,
    label = "Wheelhouse",
  ): Promise<KeystoneCloudConfig> {
    const trimmedToken = token.trim();
    if (trimmedToken.length === 0) {
      throw new Error("Keystone pairing requires a non-empty token.");
    }
    if (endpoint !== undefined) {
      const cleanedEndpoint = parseStrictKeystoneUrl(endpoint);
      if (cleanedEndpoint === null) {
        throw new Error(
          "Keystone Cloud endpoint must use https: (or http://localhost / http://127.0.0.1 for local dev).",
        );
      }
      this.updateEndpoints({ baseUrl: cleanedEndpoint });
    }
    const targetOrigin = originOfUrl(this.baseUrl);
    if (targetOrigin === null) {
      throw new Error("Keystone Cloud base URL has no valid origin.");
    }
    const pairUrl = `${this.baseUrl}/api/anything/browser/pair`;
    const response = await this.authenticatedFetch(pairUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${trimmedToken}`,
      },
      body: JSON.stringify({ token: trimmedToken, label }),
    });
    if (!response.ok) {
      throw new Error(`Keystone pairing failed with status ${response.status}.`);
    }
    const body = (await response.json()) as Partial<KeystonePairResponse>;
    this.browserToken =
      body.token && body.token.trim().length > 0 ? body.token.trim() : trimmedToken;
    this.pairedOrigin = targetOrigin;
    this.workspaceName = body.workspace ?? null;
    this.browserLabel = body.browser ?? label;
    return this.getConfig();
  }

  async pairBrowser(code: string, label = "Wheelhouse"): Promise<KeystonePairResponse> {
    const targetOrigin = originOfUrl(this.baseUrl);
    if (targetOrigin === null) {
      throw new Error("Keystone Cloud base URL has no valid origin.");
    }
    const response = await this.authenticatedFetch(`${this.baseUrl}/api/anything/browser/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, label }),
    });
    if (!response.ok) {
      throw new Error(`Keystone pairing failed with status ${response.status}.`);
    }
    const body = (await response.json()) as KeystonePairResponse;
    this.browserToken = body.token;
    this.pairedOrigin = targetOrigin;
    this.workspaceName = body.workspace;
    this.browserLabel = body.browser;
    return body;
  }

  async uploadTeachBundle(
    bundle: TeachKeystoneCaptureBundle,
    compiled: TeachKeystoneScript,
    options?: {
      readonly signal?: AbortSignal | undefined;
      readonly sessionId?: string | null | undefined;
    },
  ): Promise<KeystoneRecordingUploadResponse> {
    const baseOrigin = originOfUrl(this.baseUrl);
    if (
      this.browserToken === null ||
      this.pairedOrigin === null ||
      baseOrigin === null ||
      this.pairedOrigin !== baseOrigin
    ) {
      return {
        recordingId: bundle.recordingId,
        uploaded: false,
        draftToolName: compiled.name,
      };
    }

    await this.assertLiveClear(
      "uploadTeachBundle(recordings)",
      options?.signal,
      options?.sessionId,
    );
    const startUrlEndpoint = `${this.baseUrl}/api/anything/browser/recordings`;
    const startRes = await this.authenticatedFetch(startUrlEndpoint, {
      method: "POST",
      headers: this.headers(startUrlEndpoint),
      body: JSON.stringify({ app: bundle.appName, goal: bundle.goal }),
      ...(options?.signal !== undefined ? { signal: options.signal } : {}),
    });
    if (!startRes.ok) {
      throw new Error(`Keystone recording start failed with status ${startRes.status}.`);
    }
    const started = (await startRes.json()) as { readonly id?: string };
    const remoteId = started.id?.trim();
    if (!remoteId) {
      throw new Error("Keystone recording start response omitted recording id.");
    }

    await this.assertLiveClear("uploadTeachBundle(events)", options?.signal, options?.sessionId);
    const eventsUrl = `${this.baseUrl}/api/anything/browser/recordings/${encodeURIComponent(remoteId)}/events`;
    const sanitizedEvents = bundle.events.map((event) => ({
      kind: event.kind,
      el: event.el,
      ...(event.secret !== undefined ? { secret: event.secret } : {}),
      ...(event.checked !== undefined ? { checked: event.checked } : {}),
      ...(event.key !== undefined ? { key: event.key } : {}),
    }));
    const eventsRes = await this.authenticatedFetch(eventsUrl, {
      method: "POST",
      headers: this.headers(eventsUrl),
      body: JSON.stringify({ events: sanitizedEvents }),
      ...(options?.signal !== undefined ? { signal: options.signal } : {}),
    });
    if (!eventsRes.ok) {
      throw new Error(`Keystone recording events failed with status ${eventsRes.status}.`);
    }

    await this.assertLiveClear("uploadTeachBundle(finish)", options?.signal, options?.sessionId);
    const finishUrl = `${this.baseUrl}/api/anything/browser/recordings/${encodeURIComponent(remoteId)}/finish`;
    const finishRes = await this.authenticatedFetch(finishUrl, {
      method: "POST",
      headers: this.headers(finishUrl),
      body: JSON.stringify({
        startUrl: bundle.startUrl,
        networkShapes: bundle.networkShapes,
        script: compiled,
      }),
      ...(options?.signal !== undefined ? { signal: options.signal } : {}),
    });
    if (!finishRes.ok) {
      throw new Error(`Keystone recording finish failed with status ${finishRes.status}.`);
    }

    return {
      recordingId: remoteId,
      uploaded: true,
      draftToolName: compiled.name,
    };
  }

  async runOnKeystoneComputer(input: {
    readonly script: TeachKeystoneScript;
    readonly params: Readonly<Record<string, string>>;
    readonly enforcement: KeystoneRemoteEnforcementBinding;
    readonly signal?: AbortSignal | undefined;
    readonly sessionId?: string | null | undefined;
  }): Promise<TeachKeystoneRunResult> {
    const enforcement = decodeEnforcementBinding(input.enforcement);
    const baseOrigin = originOfUrl(this.baseUrl);
    if (
      this.browserToken === null ||
      this.pairedOrigin === null ||
      baseOrigin === null ||
      this.pairedOrigin !== baseOrigin
    ) {
      return {
        ok: false,
        target: "keystone_computer",
        modeUsed: "script",
        data: {},
        stepsCompleted: 0,
        healed: [],
        selfHealProposed: false,
        fallbackReason: null,
        error:
          "Connect Keystone Cloud for this exact endpoint before running on Keystone Computer.",
      };
    }

    await this.assertLiveClear(
      "runOnKeystoneComputer",
      input.signal,
      input.sessionId ?? enforcement.sessionId,
    );
    const runUrl = `${this.baseUrl}/api/anything/run`;
    const response = await this.authenticatedFetch(runUrl, {
      method: "POST",
      headers: this.headers(runUrl),
      body: JSON.stringify({
        runner: "keystone_computer",
        script: input.script,
        params: input.params,
        enforcement,
      }),
      ...(input.signal !== undefined ? { signal: input.signal } : {}),
    });
    if (!response.ok) {
      return {
        ok: false,
        target: "keystone_computer",
        modeUsed: "script",
        data: {},
        stepsCompleted: 0,
        healed: [],
        selfHealProposed: false,
        fallbackReason: null,
        error: `Keystone Computer run failed with status ${response.status}.`,
      };
    }

    const payload = (await response.json()) as Partial<TeachKeystoneRunResult> & {
      readonly ok?: boolean;
      readonly steps?: number;
    };
    return {
      ok: Boolean(payload.ok),
      target: "keystone_computer",
      modeUsed: payload.modeUsed ?? "script",
      data: payload.data ?? {},
      stepsCompleted: payload.stepsCompleted ?? payload.steps ?? input.script.steps.length,
      healed: payload.healed ?? [],
      selfHealProposed: Boolean(payload.selfHealProposed || (payload.healed?.length ?? 0) > 0),
      fallbackReason: payload.fallbackReason ?? null,
      error: payload.error ?? null,
    };
  }

  async proposeSelfHeal(input: {
    readonly toolName: string;
    readonly origin: string;
    readonly healed: ReadonlyArray<TeachHealEvent>;
    readonly failureReason?: string;
    readonly signal?: AbortSignal | undefined;
    readonly sessionId?: string | null | undefined;
  }): Promise<{ readonly accepted: boolean }> {
    const baseOrigin = originOfUrl(this.baseUrl);
    if (
      this.browserToken === null ||
      this.pairedOrigin === null ||
      baseOrigin === null ||
      this.pairedOrigin !== baseOrigin
    ) {
      return { accepted: false };
    }
    await this.assertLiveClear("proposeSelfHeal", input.signal, input.sessionId);
    const healUrl = `${this.baseUrl}/api/anything/heal`;
    const response = await this.authenticatedFetch(healUrl, {
      method: "POST",
      headers: this.headers(healUrl),
      body: JSON.stringify({
        toolName: input.toolName,
        origin: input.origin,
        healed: input.healed,
        ...(input.failureReason !== undefined ? { failureReason: input.failureReason } : {}),
      }),
      ...(input.signal !== undefined ? { signal: input.signal } : {}),
    });
    return { accepted: response.ok };
  }
}
