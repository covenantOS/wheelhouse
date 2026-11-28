import {
  computeOperationHash,
  computePolicyRevision,
  fallbackStructuralSelector,
  parsePolicyTargetUrl,
  redactString,
  sanitizeTeachSelector,
  sanitizeUrlStrict,
  SENSITIVE_KEY_PATTERN,
} from "@t3tools/shared/keystonePolicy";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type {
  ActiveTeachSession,
  BrowserHostActionEvent,
  BrowserHostNetworkEvent,
  BrowserHostPortService,
  BrowserHostStepResult,
  ConsumedApprovalGrant,
  IsoDateTime,
  KeystoneRemoteEnforcementBinding,
  KeystoneRiskLevel,
  PendingApprovalPrompt,
  PolicyActionKind,
  PolicyEvaluationRequest,
  PolicyEvaluationResult,
  TeachElementKind,
  TeachHealEvent,
  TeachKeystoneCaptureBundle,
  TeachKeystoneParam,
  TeachKeystoneRunRequest,
  TeachKeystoneRunResult,
  TeachKeystoneScript,
  TeachKeystoneStep,
  TeachNetworkSample,
  TeachSecretKind,
  TeachShowEvent,
} from "@t3tools/contracts";

import type { ActionReceiptStore } from "./actionReceipts.ts";
import type { KeystoneClient } from "./keystoneClient.ts";
import type { PolicyFirewall } from "./policyFirewall.ts";

export class TeachKeystoneError extends Schema.TaggedError<TeachKeystoneError>()(
  "TeachKeystoneError",
  {
    operation: Schema.String,
    message: Schema.String,
  },
) {}

const isTeachKeystoneError = Schema.is(TeachKeystoneError);

const toTeachError = (operation: string) => (cause: unknown) =>
  new TeachKeystoneError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
  });

const SENSITIVE_HEADER_PATTERN =
  /^(authorization|proxy-authorization|cookie|set-cookie|x-csrf-token|x-xsrf-token|csrf-token|xsrf-token|x-api-key|x-auth-token|x-session-token|x-access-token|apikey|api-key)$/i;

const SENSITIVE_QUERY_KEY_PATTERN =
  /(token|code|key|secret|password|passwd|auth|session|sig|signature|jwt|csrf|xsrf|otp|pin)/i;

const SENSITIVE_FIELD_HINT_PATTERN =
  /(password|passwd|passcode|otp|totp|2fa|mfa|verification.?code|security.?code|card.?number|cvv|cvc|ssn|social.?security|secret|api.?key|token)/i;

const SECRET_VALUE_PATTERN =
  /(\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b|\bkb_[A-Za-z0-9]{16,}\b|\b(?:sk_live|sk_test|ghp|xoxb)_[A-Za-z0-9_-]{8,}\b|otpauth:\/\/\S+|\b(?:\d[ -]*?){13,19}\b)/i;

const DESTRUCTIVE_RE = /\b(delete|remove|archive|void|revoke|cancel|close account|deactivate)\b/i;
const MONEY_RE = /\b(pay|purchase|buy|charge|refund|checkout|place order|subscribe|transfer)\b/i;
const SEND_RE = /\b(send|email|text|sms|invite|message|notify|post|publish|share|reply)\b/i;
const COMMIT_RE =
  /^(save|create|submit|confirm|approve|book|update|delete|remove|pay|purchase|buy|send|publish|post|place order)\b/i;

const snakeCase = (raw: string, fallback: string): string => {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40)
    .replace(/_+$/, "");
  if (cleaned.length === 0) return fallback;
  return /^[a-z]/.test(cleaned) ? cleaned : `t_${cleaned}`.slice(0, 40);
};

const uniqueName = (base: string, used: Set<string>): string => {
  let candidate = base;
  for (let i = 2; used.has(candidate); i += 1) {
    candidate = `${base.slice(0, 32)}_${i}`;
  }
  used.add(candidate);
  return candidate;
};

const elementKindOf = (event: BrowserHostActionEvent): TeachElementKind => {
  const tag = event.tag.toLowerCase();
  const type = event.inputType.toLowerCase();
  if (tag === "button" || event.role === "button" || type === "submit") return "button";
  if (tag === "a" || event.role === "link") return "link";
  if (tag === "select") return "select";
  if (type === "checkbox") return "checkbox";
  if (type === "radio") return "radio";
  if (tag === "input" || tag === "textarea") return "field";
  return "other";
};

const detectSecretKind = (event: BrowserHostActionEvent): TeachSecretKind | undefined => {
  if (event.secretKind && event.secretKind.length > 0) return event.secretKind;
  const type = event.inputType.toLowerCase();
  if (type === "password") return "password";
  const hint = `${event.label} ${event.selector}`;
  if (/otp|totp|2fa|mfa|one.?time|passcode|verification.?code/i.test(hint)) return "code";
  if (SENSITIVE_FIELD_HINT_PATTERN.test(hint)) return "private";
  if (event.value !== undefined && SECRET_VALUE_PATTERN.test(event.value)) return "private";
  return undefined;
};

const normalizePathTemplate = (pathname: string): string =>
  pathname
    .split("/")
    .map((segment) => {
      if (/^\d+$/.test(segment)) return "{id}";
      if (/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(segment)) return "{uuid}";
      if (/^[0-9a-f]{20,}$/i.test(segment)) return "{hash}";
      return segment;
    })
    .join("/") || "/";

const SAFE_REQUEST_HEADER_ALLOWLIST: ReadonlySet<string> = new Set([
  "accept",
  "accept-language",
  "content-type",
  "x-requested-with",
]);

const SAFE_NAVIGATION_KEYS: ReadonlySet<string> = new Set([
  "Enter",
  "Tab",
  "Escape",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Space",
  "Backspace",
  "Delete",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

const sanitizeUrlForTeach = (
  rawUrl: string,
): { readonly url: string | null; readonly scrubbed: number } => {
  const sanitized = sanitizeUrlStrict(rawUrl);
  if (sanitized === null) {
    return { url: null, scrubbed: 1 };
  }
  let scrubbed = 0;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.username || parsed.password) scrubbed += 1;
    for (const _entry of parsed.searchParams.entries()) {
      scrubbed += 1;
    }
    if (parsed.hash.length > 0) scrubbed += 1;
  } catch {
    return { url: null, scrubbed: 1 };
  }
  return { url: sanitized, scrubbed };
};

const scrubNetworkEvent = (
  event: BrowserHostNetworkEvent,
): { readonly sample: TeachNetworkSample | null; readonly scrubbed: number } => {
  const parsedTarget = parsePolicyTargetUrl(event.url);
  if (!parsedTarget.ok) {
    return { sample: null, scrubbed: 1 };
  }

  let scrubbed = 0;
  const safeHeaderNames: string[] = [];
  for (const headerName of Object.keys(event.requestHeaders)) {
    const lower = headerName.toLowerCase();
    if (
      SENSITIVE_HEADER_PATTERN.test(lower) ||
      SENSITIVE_KEY_PATTERN.test(lower) ||
      !SAFE_REQUEST_HEADER_ALLOWLIST.has(lower)
    ) {
      scrubbed += 1;
    } else {
      safeHeaderNames.push(lower);
    }
  }
  for (const headerName of Object.keys(event.responseHeaders)) {
    if (SENSITIVE_HEADER_PATTERN.test(headerName) || SENSITIVE_KEY_PATTERN.test(headerName)) {
      scrubbed += 1;
    }
  }

  let pathTemplate = "/";
  const safeQueryKeys: string[] = [];
  try {
    const parsed = new URL(event.url.trim());
    pathTemplate = normalizePathTemplate(parsed.pathname);
    for (const key of parsed.searchParams.keys()) {
      if (SENSITIVE_QUERY_KEY_PATTERN.test(key) || SENSITIVE_KEY_PATTERN.test(key)) {
        scrubbed += 1;
      } else {
        safeQueryKeys.push(key);
      }
    }
  } catch {
    return { sample: null, scrubbed: scrubbed + 1 };
  }

  const safeBodyKeys: string[] = [];
  for (const key of event.bodyKeys) {
    if (
      SENSITIVE_FIELD_HINT_PATTERN.test(key) ||
      SENSITIVE_QUERY_KEY_PATTERN.test(key) ||
      SENSITIVE_KEY_PATTERN.test(key)
    ) {
      scrubbed += 1;
    } else {
      safeBodyKeys.push(key);
    }
  }

  return {
    sample: {
      method: event.method.toUpperCase(),
      pathTemplate,
      status: event.status,
      requestHeaderNames: [...new Set(safeHeaderNames)].toSorted(),
      responseContentType: event.contentType,
      queryKeys: [...new Set(safeQueryKeys)].toSorted(),
      bodyKeys: [...new Set(safeBodyKeys)].toSorted(),
    },
    scrubbed,
  };
};

const scrubActionEvent = (
  event: BrowserHostActionEvent,
): { readonly showEvent: TeachShowEvent | null; readonly scrubbed: number } => {
  if (event.kind === "navigate") {
    return { showEvent: null, scrubbed: 0 };
  }

  const secret = detectSecretKind(event);
  let scrubbed = 0;

  // Parameterize every input value so typed text, OTPs, and raw values never leave the client.
  if (event.value !== undefined && event.value.length > 0) {
    scrubbed += 1;
  }

  let safeKey: string | undefined;
  if (event.key !== undefined) {
    if (SAFE_NAVIGATION_KEYS.has(event.key)) {
      safeKey = event.key;
    } else {
      scrubbed += 1;
    }
  }

  const rawLabel = event.label.trim();
  const safeLabel =
    secret !== undefined || SENSITIVE_KEY_PATTERN.test(rawLabel)
      ? ""
      : redactString(rawLabel).slice(0, 80);
  if (safeLabel !== rawLabel) {
    scrubbed += 1;
  }

  const commitLike = event.commitLike || COMMIT_RE.test(rawLabel);

  const rawTag = event.tag.trim().toLowerCase();
  const safeTag = /^[a-z][a-z0-9-]{0,30}$/.test(rawTag) ? rawTag : "div";
  const rawRole = event.role.trim().toLowerCase();
  const safeRole = /^[a-z][a-z0-9_-]{0,30}$/.test(rawRole) ? rawRole : "";
  const rawInputType = event.inputType.trim().toLowerCase();
  const safeInputType = /^[a-z][a-z0-9_-]{0,30}$/.test(rawInputType) ? rawInputType : "";

  const sanitizedPrimary = sanitizeTeachSelector(event.selector);
  if (event.selector.trim().length > 0 && sanitizedPrimary === null) {
    scrubbed += 1;
  }
  const primarySelector = sanitizedPrimary ?? fallbackStructuralSelector(safeTag, safeRole);

  const safeSelectors: string[] = [primarySelector];
  for (const rawAlt of event.altSelectors) {
    if (rawAlt.trim().length === 0) continue;
    const cleanAlt = sanitizeTeachSelector(rawAlt);
    if (cleanAlt === null) {
      scrubbed += 1;
      continue;
    }
    if (!safeSelectors.includes(cleanAlt) && safeSelectors.length < 6) {
      safeSelectors.push(cleanAlt);
    }
  }

  const showEvent: TeachShowEvent = {
    kind: event.kind,
    el: {
      target: {
        tag: safeTag,
        ...(safeRole ? { role: safeRole } : {}),
        ...(safeLabel ? { name: safeLabel } : {}),
        ...(safeInputType ? { type: safeInputType } : {}),
        css: primarySelector,
      },
      selectors: safeSelectors,
      kind: elementKindOf(event),
      commitLike,
      searchLike: event.searchLike,
    },
    ...(secret !== undefined ? { secret } : {}),
    ...(event.checked !== undefined ? { checked: event.checked } : {}),
    ...(safeKey !== undefined ? { key: safeKey } : {}),
  };

  return { showEvent, scrubbed };
};

export const scrubTeachCapture = (input: {
  readonly recordingId: string;
  readonly tabId: string;
  readonly appName: string;
  readonly goal: string;
  readonly startUrl: string;
  readonly pageTitle: string;
  readonly rawActions: ReadonlyArray<BrowserHostActionEvent>;
  readonly rawNetwork: ReadonlyArray<BrowserHostNetworkEvent>;
}): TeachKeystoneCaptureBundle => {
  const cleanStart = sanitizeUrlForTeach(input.startUrl);
  if (cleanStart.url === null) {
    throw new TeachKeystoneError({
      operation: "scrubTeachCapture",
      message:
        "Teach capture rejected because startUrl is malformed or uses an unsupported scheme.",
    });
  }
  const parsedOrigin = parsePolicyTargetUrl(cleanStart.url);
  if (!parsedOrigin.ok) {
    throw new TeachKeystoneError({
      operation: "scrubTeachCapture",
      message: parsedOrigin.reason,
    });
  }

  let scrubbedCount = cleanStart.scrubbed;

  const events: TeachShowEvent[] = [];
  for (const raw of input.rawActions) {
    const result = scrubActionEvent(raw);
    scrubbedCount += result.scrubbed;
    if (result.showEvent !== null) events.push(result.showEvent);
  }

  const networkShapes: TeachNetworkSample[] = [];
  const seenNetwork = new Set<string>();
  for (const raw of input.rawNetwork) {
    const result = scrubNetworkEvent(raw);
    scrubbedCount += result.scrubbed;
    if (result.sample === null) continue;
    const key = `${result.sample.method} ${result.sample.pathTemplate}`;
    if (!seenNetwork.has(key)) {
      seenNetwork.add(key);
      networkShapes.push(result.sample);
    }
  }

  return {
    recordingId: input.recordingId,
    tabId: input.tabId,
    appName: input.appName,
    goal: redactString(input.goal),
    startUrl: cleanStart.url,
    origin: parsedOrigin.origin,
    pageTitle: redactString(input.pageTitle),
    events,
    networkShapes,
    scrubbedCount,
    capturedAt: DateTime.formatIso(DateTime.nowUnsafe()) as IsoDateTime,
  };
};

const inferRisk = (goal: string, events: ReadonlyArray<TeachShowEvent>): KeystoneRiskLevel => {
  const words = [goal, ...events.map((event) => event.el.target.name ?? "")].join(" ");
  const hasCommit = events.some((event) => event.el.commitLike);
  if (!hasCommit && events.every((event) => event.kind === "click" && event.el.searchLike)) {
    return "read";
  }
  if (MONEY_RE.test(words)) return "money";
  if (DESTRUCTIVE_RE.test(words)) return "destructive";
  if (SEND_RE.test(words)) return "send";
  if (hasCommit || events.some((event) => event.kind === "fill" || event.kind === "select")) {
    return "write";
  }
  return "read";
};

/**
 * Compiles a scrubbed capture bundle into Keystone Cloud's real `API Anything` declarative script
 * contract (`src/anything/script.ts`). Secret fields are omitted rather than stored.
 */
export const compileTeachCapture = (bundle: TeachKeystoneCaptureBundle): TeachKeystoneScript => {
  const cleanStart = sanitizeUrlStrict(bundle.startUrl);
  const parsedStart = cleanStart === null ? null : parsePolicyTargetUrl(cleanStart);
  if (cleanStart === null || parsedStart === null || !parsedStart.ok) {
    throw new TeachKeystoneError({
      operation: "compileTeachCapture",
      message: "Teach capture has no valid http: or https: startUrl.",
    });
  }
  if (bundle.events.length === 0) {
    throw new TeachKeystoneError({
      operation: "compileTeachCapture",
      message: "Teach capture is empty: record at least one browser action before compiling.",
    });
  }

  const usedParams = new Set<string>();
  const params: TeachKeystoneParam[] = [];
  const steps: TeachKeystoneStep[] = [];
  const domain = parsedStart.host;

  for (const event of bundle.events) {
    const [primary = event.el.target.css ?? event.el.target.tag, ...alts] = event.el.selectors;
    if (/javascript:|<script/i.test(primary)) continue;

    const baseTarget = {
      target: event.el.target,
      ...(alts.length > 0 ? { alts } : {}),
    };

    if (event.kind === "fill") {
      if (event.secret !== undefined) {
        continue;
      }
      const paramName = uniqueName(snakeCase(event.el.target.name ?? "value", "value"), usedParams);
      params.push({
        name: paramName,
        type: "string",
        required: true,
        description: event.el.target.name
          ? `Value for ${event.el.target.name}.`
          : "Input value for this field.",
      });
      steps.push({
        op: "fill",
        selector: primary,
        value: `{{param.${paramName}}}`,
        ...baseTarget,
      });
      continue;
    }

    if (event.kind === "select") {
      const paramName = uniqueName(
        snakeCase(event.el.target.name ?? "choice", "choice"),
        usedParams,
      );
      params.push({
        name: paramName,
        type: "string",
        required: true,
        description: event.el.target.name
          ? `Option for ${event.el.target.name}.`
          : "Dropdown choice.",
      });
      steps.push({
        op: "select",
        selector: primary,
        value: `{{param.${paramName}}}`,
        ...baseTarget,
      });
      continue;
    }

    if (event.kind === "check") {
      steps.push({
        op: "check",
        selector: primary,
        checked: event.checked ?? true,
        ...baseTarget,
      });
      continue;
    }

    if (event.kind === "press") {
      steps.push({
        op: "press",
        selector: primary,
        key: event.key && SAFE_NAVIGATION_KEYS.has(event.key) ? event.key : "Enter",
        ...(event.el.commitLike ? { commit: true } : {}),
        ...baseTarget,
      });
      continue;
    }

    steps.push({
      op: "click",
      selector: primary,
      ...(event.el.commitLike ? { commit: true } : {}),
      ...baseTarget,
    });
  }

  const risk = inferRisk(bundle.goal, bundle.events);
  if (risk === "read" && steps.length > 0 && !steps.some((step) => step.op === "extract")) {
    steps.push({
      op: "extract",
      name: "result",
      selector: "main, body",
      list: false,
      limit: 1,
    });
  }
  if (steps.length === 0) {
    throw new TeachKeystoneError({
      operation: "compileTeachCapture",
      message: "Teach capture produced no executable steps after scrubbing.",
    });
  }

  const toolName = `${snakeCase(bundle.appName, "app")}_${snakeCase(bundle.goal, "task")}`.slice(
    0,
    63,
  );

  const docLines = [
    `Taught in Wheelhouse on ${domain}.`,
    `Goal: ${bundle.goal}.`,
    `Observed API shapes: ${bundle.networkShapes.length}.`,
    `Local secrets scrubbed: ${bundle.scrubbedCount}.`,
  ];

  return {
    version: 1,
    name: toolName,
    description: `${bundle.goal} in ${bundle.appName}.`,
    risk,
    startUrl: cleanStart,
    domains: [domain],
    params,
    steps,
    doc: docLines.join(" "),
    source: "shown",
  };
};

export interface ComputerUseFallbackInput {
  readonly script: TeachKeystoneScript;
  readonly params: Readonly<Record<string, string>>;
  readonly tabId: string;
  readonly failedStepIndex: number;
  readonly failureReason: string;
}

export interface ComputerUseFallbackResult {
  readonly ok: boolean;
  readonly data: Record<string, unknown>;
  readonly error?: string;
}

export interface TeachPolicyAuthority {
  readonly evaluatePolicy: (
    request: PolicyEvaluationRequest,
  ) => Effect.Effect<PolicyEvaluationResult, Error>;
  readonly enqueueApproval?: (input: {
    readonly sessionId?: string | null;
    readonly agentId: string;
    readonly origin: string;
    readonly action: PolicyActionKind;
    readonly summary: string;
    readonly targetLabel?: string | null;
    readonly target?: string | null;
    readonly operationHash?: string | null;
    readonly amountLabel?: string | null;
  }) => Effect.Effect<PendingApprovalPrompt, Error>;
  readonly isKillSwitchActive?: (sessionId?: string) => Effect.Effect<boolean, Error>;
  readonly appendReceipt?: (input: {
    readonly sessionId?: string | null;
    readonly agentId: string;
    readonly origin: string;
    readonly action: PolicyActionKind;
    readonly toolName: string;
    readonly decision: "allow" | "approve" | "deny";
    readonly reason: string;
    readonly args?: Readonly<Record<string, unknown>>;
    readonly ok: boolean;
    readonly error?: string | null;
  }) => Effect.Effect<void, Error>;
}

export interface TeachKeystoneBridgeOptions {
  readonly host: BrowserHostPortService;
  readonly firewall: PolicyFirewall;
  readonly receipts: ActionReceiptStore;
  readonly client: KeystoneClient;
  readonly authority?: TeachPolicyAuthority;
  readonly computerUseFallback?: (
    input: ComputerUseFallbackInput,
  ) => Effect.Effect<ComputerUseFallbackResult, never>;
  readonly onSelfHeal?: (input: {
    readonly toolName: string;
    readonly origin: string;
    readonly healed: ReadonlyArray<TeachHealEvent>;
    readonly failureReason?: string;
  }) => Effect.Effect<void, never>;
}

interface RecordingBuffer {
  readonly recordingId: string;
  readonly sessionId: string | null;
  readonly tabId: string;
  readonly origin: string;
  readonly appName: string;
  readonly goal: string;
  readonly startUrl: string;
  readonly pageTitle: string;
  readonly startedAtMs: number;
  readonly actions: Array<BrowserHostActionEvent>;
  aborted: boolean;
  observerFiber: Fiber.Fiber<void, unknown> | null;
}

interface ExecutionHandle {
  readonly sessionId: string | null;
  halted: boolean;
  readonly abortController: AbortController;
}

interface FinishHandle {
  readonly sessionId: string | null;
  halted: boolean;
  readonly abortController: AbortController;
  uploadFiber: Fiber.Fiber<
    { readonly recordingId: string; readonly uploaded: boolean },
    never
  > | null;
}

const createExecutionHandle = (sessionId: string | null): ExecutionHandle => ({
  sessionId,
  halted: false,
  abortController: new AbortController(),
});

const createFinishHandle = (sessionId: string | null): FinishHandle => ({
  sessionId,
  halted: false,
  abortController: new AbortController(),
  uploadFiber: null,
});

const riskToPolicyAction = (risk: KeystoneRiskLevel): PolicyActionKind => {
  switch (risk) {
    case "read":
      return "read";
    case "money":
      return "money";
    case "send":
    case "destructive":
      return "submit";
    case "write":
      return "click";
  }
};

const ACTION_SEVERITY: Readonly<Record<PolicyActionKind, number>> = {
  read: 1,
  teach: 1,
  navigate: 2,
  click: 3,
  fill: 4,
  network: 4,
  script: 5,
  submit: 6,
  secret: 7,
  money: 8,
};

const substituteStepTemplate = (raw: string, params: Readonly<Record<string, string>>): string =>
  raw.replace(/\{\{\s*param\.([a-z][a-z0-9_]*)\s*\}\}/gi, (_m, key: string) => params[key] ?? "");

const stepPolicyDescriptor = (
  step: TeachKeystoneStep,
  fallbackAction: PolicyActionKind,
): { readonly action: PolicyActionKind; readonly targetLabel?: string } => {
  switch (step.op) {
    case "goto":
      return { action: "navigate" };
    case "extract":
    case "waitFor":
    case "waitForUrl":
    case "expect":
      return { action: "read" };
    case "fill":
    case "select": {
      const hint = `${step.target?.name ?? ""} ${step.selector}`;
      const isMoney = MONEY_RE.test(hint);
      const isSecret = SENSITIVE_FIELD_HINT_PATTERN.test(hint) || step.target?.type === "password";
      return {
        action: isMoney ? "money" : isSecret ? "secret" : "fill",
        ...(step.target?.name !== undefined ? { targetLabel: step.target.name } : {}),
      };
    }
    case "click":
    case "press":
    case "check": {
      const hint = `${step.target?.name ?? ""} ${step.selector}`;
      const isCommit = (step.op !== "check" && step.commit === true) || COMMIT_RE.test(hint);
      const isMoney = MONEY_RE.test(hint) || (fallbackAction === "money" && isCommit);
      const action: PolicyActionKind = isMoney
        ? "money"
        : isCommit
          ? "submit"
          : step.op === "check"
            ? "click"
            : fallbackAction === "submit" && isCommit
              ? "submit"
              : "click";
      return {
        action,
        ...(step.target?.name !== undefined ? { targetLabel: step.target.name } : {}),
      };
    }
  }
};

const deriveCanonicalAllowedOrigins = (
  script: Pick<TeachKeystoneScript, "startUrl" | "domains">,
  extraOrigins: ReadonlyArray<string> = [],
): ReadonlyArray<string> => {
  const parsedStart = parsePolicyTargetUrl(script.startUrl);
  const scheme = parsedStart.ok ? parsedStart.scheme : "https:";
  const origins = new Set<string>();
  if (parsedStart.ok) {
    origins.add(parsedStart.origin);
  }
  for (const extra of extraOrigins) {
    const parsedExtra = parsePolicyTargetUrl(extra);
    if (parsedExtra.ok) {
      origins.add(parsedExtra.origin);
    }
  }
  for (const domain of script.domains) {
    const parsedDomain = parsePolicyTargetUrl(`${scheme}//${domain}`);
    if (parsedDomain.ok) {
      origins.add(parsedDomain.origin);
    }
  }
  return [...origins].toSorted();
};

export const computeTeachRunOperationHash = (input: {
  readonly script: TeachKeystoneScript;
  readonly params: Readonly<Record<string, string>>;
  readonly origin: string;
  readonly action: PolicyActionKind;
  readonly target: string;
}): string =>
  computeOperationHash({
    origin: input.origin,
    action: input.action,
    target: input.target,
    payload: {
      scriptName: input.script.name,
      startUrl: input.script.startUrl,
      risk: input.script.risk,
      steps: input.script.steps,
      params: input.params,
      allowedOrigins: deriveCanonicalAllowedOrigins(input.script),
      domains: [
        ...new Set(input.script.domains.map((domain) => domain.trim().toLowerCase())),
      ].toSorted(),
    },
  });

const projectSafeRunArgs = (
  request: TeachKeystoneRunRequest,
  origin: string,
  extra?: Record<string, unknown>,
): Record<string, unknown> => ({
  target: request.target,
  origin,
  scriptName: request.script.name,
  stepCount: request.script.steps.length,
  paramKeys: Object.keys(request.params).toSorted(),
  ...(request.tabId !== undefined ? { tabId: request.tabId } : {}),
  ...(request.sessionId !== undefined ? { sessionId: request.sessionId } : {}),
  ...extra,
});

export class TeachKeystoneBridge {
  private readonly host: BrowserHostPortService;
  private readonly firewall: PolicyFirewall;
  private readonly receipts: ActionReceiptStore;
  private readonly client: KeystoneClient;
  private readonly authority: TeachPolicyAuthority | undefined;
  private readonly computerUseFallback: TeachKeystoneBridgeOptions["computerUseFallback"];
  private readonly onSelfHeal: TeachKeystoneBridgeOptions["onSelfHeal"];
  private readonly activeExecutions = new Set<ExecutionHandle>();
  private readonly activeRecordings = new Map<string, RecordingBuffer>();
  private readonly inFlightFinishes = new Map<string, FinishHandle>();
  private readonly killedRecordingIds = new Set<string>();

  constructor(options: TeachKeystoneBridgeOptions) {
    this.host = options.host;
    this.firewall = options.firewall;
    this.receipts = options.receipts;
    this.client = options.client;
    this.authority = options.authority;
    this.computerUseFallback = options.computerUseFallback;
    this.onSelfHeal = options.onSelfHeal;
  }

  private matchesKillScope(
    targetSessionId: string | null,
    killSessionId: string | undefined,
  ): boolean {
    return (
      killSessionId === undefined || targetSessionId === null || targetSessionId === killSessionId
    );
  }

  private abortRecordingBuffer(buffer: RecordingBuffer): void {
    buffer.aborted = true;
    this.killedRecordingIds.add(buffer.recordingId);
    this.activeRecordings.delete(buffer.recordingId);
    if (buffer.observerFiber !== null) {
      const fiber = buffer.observerFiber;
      buffer.observerFiber = null;
      Effect.runFork(Fiber.interrupt(fiber).pipe(Effect.ignore));
    }
  }

  haltAllExecutions(sessionId?: string): void {
    for (const handle of this.activeExecutions) {
      if (this.matchesKillScope(handle.sessionId, sessionId)) {
        handle.halted = true;
        handle.abortController.abort();
      }
    }
    for (const buffer of Array.from(this.activeRecordings.values())) {
      if (this.matchesKillScope(buffer.sessionId, sessionId)) {
        this.abortRecordingBuffer(buffer);
      }
    }
    for (const [recordingId, handle] of this.inFlightFinishes.entries()) {
      if (this.matchesKillScope(handle.sessionId, sessionId)) {
        handle.halted = true;
        this.killedRecordingIds.add(recordingId);
        handle.abortController.abort();
        if (handle.uploadFiber !== null) {
          const uploadFiber = handle.uploadFiber;
          handle.uploadFiber = null;
          Effect.runFork(Fiber.interrupt(uploadFiber).pipe(Effect.ignore));
        }
      }
    }
  }

  getActiveSession(): ActiveTeachSession | null {
    for (const buffer of this.activeRecordings.values()) {
      if (buffer.aborted) continue;
      return {
        recordingId: buffer.recordingId,
        tabId: buffer.tabId,
        origin: buffer.origin,
        goal: buffer.goal,
        eventCount: buffer.actions.length,
      };
    }
    return null;
  }

  private appendReceiptRecord(
    input: Parameters<ActionReceiptStore["append"]>[0],
  ): Effect.Effect<void> {
    if (this.authority?.appendReceipt !== undefined) {
      return this.authority.appendReceipt(input).pipe(Effect.ignore);
    }
    return Effect.sync(() => {
      this.receipts.append(input);
    });
  }

  private evaluatePolicyStep(
    request: PolicyEvaluationRequest,
  ): Effect.Effect<PolicyEvaluationResult> {
    if (this.authority !== undefined) {
      return this.authority.evaluatePolicy(request).pipe(
        Effect.orElseSucceed((err): PolicyEvaluationResult => ({
          decision: "deny",
          reason: `Policy authority unavailable (fail-closed): ${err.message}`,
          matchedRuleId: "builtin:authority-unavailable",
          hardBlocked: false,
          killSwitchActive: true,
        })),
      );
    }
    return Effect.sync(() => this.firewall.evaluate(request));
  }

  private enqueuePolicyApproval(input: {
    readonly sessionId?: string | null;
    readonly agentId: string;
    readonly origin: string;
    readonly action: PolicyActionKind;
    readonly summary: string;
    readonly targetLabel?: string | null;
    readonly target?: string | null;
    readonly operationHash?: string | null;
  }): Effect.Effect<void> {
    if (this.authority?.enqueueApproval !== undefined) {
      return this.authority.enqueueApproval(input).pipe(Effect.asVoid, Effect.ignore);
    }
    return Effect.sync(() => {
      this.firewall.enqueueApproval(input);
    });
  }

  private isLiveKillSwitchActive(sessionId?: string): Effect.Effect<boolean> {
    const localKs = this.firewall.getKillSwitchState();
    const localActive =
      localKs.globalRevoked ||
      (sessionId !== undefined && localKs.revokedSessions.includes(sessionId));
    if (localActive) return Effect.succeed(true);
    if (this.authority?.isKillSwitchActive === undefined) {
      return Effect.succeed(false);
    }
    return this.authority.isKillSwitchActive(sessionId).pipe(Effect.orElseSucceed(() => true));
  }

  startRecording = Effect.fn("TeachKeystoneBridge.startRecording")(function* (
    this: TeachKeystoneBridge,
    input: {
      readonly tabId?: string | undefined;
      readonly goal: string;
      readonly sessionId?: string | undefined;
    },
  ) {
    if (yield* this.isLiveKillSwitchActive(input.sessionId)) {
      return yield* new TeachKeystoneError({
        operation: "startRecording",
        message: "Blocked because the live kill-switch is active.",
      });
    }

    for (const prior of Array.from(this.activeRecordings.values())) {
      if (prior.observerFiber !== null) {
        yield* Fiber.interrupt(prior.observerFiber).pipe(Effect.ignore);
      }
      this.activeRecordings.delete(prior.recordingId);
    }

    const tab =
      input.tabId !== undefined
        ? ((yield* this.host.listTabs().pipe(Effect.mapError(toTeachError("startRecording")))).find(
            (entry) => entry.tabId === input.tabId,
          ) ?? null)
        : yield* this.host.getActiveTab().pipe(Effect.mapError(toTeachError("startRecording")));

    if (tab === null) {
      return yield* new TeachKeystoneError({
        operation: "startRecording",
        message: "No active tab is available to teach Keystone.",
      });
    }

    const parsedTab = parsePolicyTargetUrl(tab.url);
    const origin = parsedTab.ok ? parsedTab.origin : "invalid-origin";

    const decision = yield* this.evaluatePolicyStep({
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
      agentId: "teach-keystone",
      origin: tab.url,
      action: "teach",
      toolName: "teach_keystone_start",
      target: tab.tabId,
    });
    yield* this.appendReceiptRecord({
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
      agentId: "teach-keystone",
      origin,
      action: "teach",
      toolName: "teach_keystone_start",
      decision: decision.decision,
      reason: decision.reason,
      args: { tabId: tab.tabId },
      ok: decision.decision === "allow",
      error: decision.decision === "allow" ? null : decision.reason,
    });

    if (decision.decision !== "allow") {
      return yield* new TeachKeystoneError({
        operation: "startRecording",
        message: decision.reason,
      });
    }

    const cleanStart = sanitizeUrlStrict(tab.url);
    if (cleanStart === null) {
      return yield* new TeachKeystoneError({
        operation: "startRecording",
        message: "Target tab URL cannot be recorded by Teach Keystone.",
      });
    }

    const recordingId = `teach_${SecureRandom.uuidV4Unsafe().replaceAll("-", "").slice(0, 16)}`;
    const appName = parsedTab.ok
      ? (parsedTab.host.replace(/^www\./, "").split(".")[0] ?? "app")
      : "app";

    const buffer: RecordingBuffer = {
      recordingId,
      sessionId: input.sessionId ?? null,
      tabId: tab.tabId,
      origin,
      appName,
      goal: redactString(input.goal.trim()),
      startUrl: cleanStart,
      pageTitle: redactString(tab.title),
      startedAtMs: DateTime.toEpochMillis(DateTime.nowUnsafe()),
      actions: [],
      aborted: false,
      observerFiber: null,
    };
    this.activeRecordings.set(recordingId, buffer);

    const bridge = this;
    const checkObservedNavigation = Effect.fn("TeachKeystoneBridge.checkObservedNavigation")(
      function* (navUrl: string): Effect.fn.Return<boolean, never> {
        if (buffer.aborted || bridge.killedRecordingIds.has(recordingId)) {
          return false;
        }
        if (yield* bridge.isLiveKillSwitchActive(buffer.sessionId ?? undefined)) {
          bridge.abortRecordingBuffer(buffer);
          return false;
        }
        const navDecision = yield* bridge.evaluatePolicyStep({
          ...(buffer.sessionId !== null ? { sessionId: buffer.sessionId } : {}),
          agentId: "teach-keystone",
          origin: navUrl,
          action: "teach",
          toolName: "teach_keystone_navigate",
          target: tab.tabId,
        });
        if (navDecision.decision !== "allow") {
          bridge.abortRecordingBuffer(buffer);
          return false;
        }
        return !buffer.aborted && !bridge.killedRecordingIds.has(recordingId);
      },
    );

    const fiber = yield* Stream.runForEach(
      this.host.observeActions(tab.tabId, {
        shouldObserveNavigation: checkObservedNavigation,
      }),
      (event) =>
        event.kind === "navigate"
          ? checkObservedNavigation(event.url).pipe(
              Effect.tap((allowed) =>
                allowed
                  ? Effect.sync(() => {
                      if (this.activeRecordings.get(recordingId) === buffer && !buffer.aborted) {
                        this.recordAction(event);
                      }
                    })
                  : Effect.void,
              ),
              Effect.asVoid,
            )
          : Effect.sync(() => {
              if (this.activeRecordings.get(recordingId) === buffer && !buffer.aborted) {
                this.recordAction(event);
              }
            }),
    ).pipe(Effect.ignore, Effect.forkDetach);
    buffer.observerFiber = fiber;

    return this.getActiveSession()!;
  });

  recordAction(event: BrowserHostActionEvent): number {
    for (const buffer of this.activeRecordings.values()) {
      if (buffer.aborted) continue;
      buffer.actions.push(event);
      return buffer.actions.length;
    }
    return 0;
  }

  finishRecording = Effect.fn("TeachKeystoneBridge.finishRecording")(function* (
    this: TeachKeystoneBridge,
    recordingId: string,
  ) {
    if (this.killedRecordingIds.has(recordingId)) {
      return yield* new TeachKeystoneError({
        operation: "finishRecording",
        message: "Teach Keystone recording was halted by the kill-switch or policy guard.",
      });
    }
    const current = this.activeRecordings.get(recordingId) ?? null;
    if (current === null || current.aborted) {
      return yield* new TeachKeystoneError({
        operation: "finishRecording",
        message: "No active Teach Keystone recording matches this id.",
      });
    }
    if (yield* this.isLiveKillSwitchActive(current.sessionId ?? undefined)) {
      this.abortRecordingBuffer(current);
      return yield* new TeachKeystoneError({
        operation: "finishRecording",
        message: "Teach Keystone recording was halted because the live kill-switch is active.",
      });
    }

    this.activeRecordings.delete(recordingId);
    const finishHandle = createFinishHandle(current.sessionId);
    this.inFlightFinishes.set(recordingId, finishHandle);

    try {
      if (current.observerFiber !== null) {
        const fiber = current.observerFiber;
        current.observerFiber = null;
        yield* Fiber.interrupt(fiber).pipe(Effect.ignore);
      }

      if (
        finishHandle.halted ||
        this.killedRecordingIds.has(recordingId) ||
        (yield* this.isLiveKillSwitchActive(current.sessionId ?? undefined))
      ) {
        this.killedRecordingIds.add(recordingId);
        return yield* new TeachKeystoneError({
          operation: "finishRecording",
          message: "Teach Keystone recording was halted before capture compilation.",
        });
      }

      const rawNetworkAll = yield* this.host
        .captureNetworkEvents(current.tabId, { sinceMs: current.startedAtMs })
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<BrowserHostNetworkEvent>));
      const rawNetwork = rawNetworkAll.filter((entry) => {
        const ts = Date.parse(entry.capturedAt);
        return Number.isFinite(ts) && ts >= current.startedAtMs;
      });

      const { bundle, script } = yield* Effect.try({
        try: () => {
          const nextBundle = scrubTeachCapture({
            recordingId: current.recordingId,
            tabId: current.tabId,
            appName: current.appName,
            goal: current.goal,
            startUrl: current.startUrl,
            pageTitle: current.pageTitle,
            rawActions: current.actions,
            rawNetwork,
          });
          return { bundle: nextBundle, script: compileTeachCapture(nextBundle) };
        },
        catch: (cause) =>
          isTeachKeystoneError(cause) ? cause : toTeachError("finishRecording")(cause),
      });

      if (
        finishHandle.halted ||
        this.killedRecordingIds.has(recordingId) ||
        (yield* this.isLiveKillSwitchActive(current.sessionId ?? undefined))
      ) {
        this.killedRecordingIds.add(recordingId);
        return yield* new TeachKeystoneError({
          operation: "finishRecording",
          message: "Teach Keystone upload blocked because the kill-switch became active.",
        });
      }

      const uploadFiber = yield* Effect.tryPromise({
        try: (signal) =>
          this.client.uploadTeachBundle(bundle, script, {
            signal: AbortSignal.any([signal, finishHandle.abortController.signal]),
            ...(current.sessionId !== null ? { sessionId: current.sessionId } : {}),
          }),
        catch: toTeachError("uploadTeachBundle"),
      }).pipe(
        Effect.orElseSucceed(() => ({ recordingId: bundle.recordingId, uploaded: false })),
        Effect.forkChild,
      );
      finishHandle.uploadFiber = uploadFiber;
      const uploadExit = yield* Fiber.await(uploadFiber);
      finishHandle.uploadFiber = null;
      const upload = Exit.isSuccess(uploadExit)
        ? uploadExit.value
        : { recordingId: bundle.recordingId, uploaded: false };

      if (finishHandle.halted || this.killedRecordingIds.has(recordingId)) {
        return yield* new TeachKeystoneError({
          operation: "finishRecording",
          message: "Teach Keystone recording was halted during upload.",
        });
      }

      yield* this.appendReceiptRecord({
        ...(current.sessionId !== null ? { sessionId: current.sessionId } : {}),
        agentId: "teach-keystone",
        origin: bundle.origin,
        action: "teach",
        toolName: script.name,
        decision: "allow",
        reason: `Compiled ${script.steps.length} steps (${bundle.scrubbedCount} local secrets scrubbed).`,
        args: {
          recordingId: bundle.recordingId,
          steps: script.steps.length,
          networkShapes: bundle.networkShapes.length,
          scrubbedCount: bundle.scrubbedCount,
          uploaded: upload.uploaded,
        },
        ok: true,
      });

      return { bundle, script, uploaded: upload.uploaded };
    } finally {
      this.inFlightFinishes.delete(recordingId);
    }
  });

  runTaughtTool = Effect.fn("TeachKeystoneBridge.runTaughtTool")(function* (
    this: TeachKeystoneBridge,
    request: TeachKeystoneRunRequest,
  ): Effect.fn.Return<TeachKeystoneRunResult> {
    const bridge = this;
    const failRun = Effect.fn("TeachKeystoneBridge.failRun")(function* (input: {
      readonly origin: string;
      readonly action: PolicyActionKind;
      readonly decision: "deny" | "approve" | "allow";
      readonly reason: string;
      readonly target: "local" | "keystone_computer";
      readonly stepsCompleted?: number;
      readonly healed?: ReadonlyArray<TeachHealEvent>;
    }) {
      yield* bridge.appendReceiptRecord({
        ...(request.sessionId !== undefined ? { sessionId: request.sessionId } : {}),
        agentId: `teach-runner:${input.target}`,
        origin: input.origin,
        action: input.action,
        toolName: request.script.name,
        decision: input.decision,
        reason: input.reason,
        args: projectSafeRunArgs(request, input.origin, {
          stepsCompleted: input.stepsCompleted ?? 0,
        }),
        ok: false,
        error: input.reason,
      });
      return {
        ok: false,
        target: input.target,
        modeUsed: "script",
        data: {},
        stepsCompleted: input.stepsCompleted ?? 0,
        healed: input.healed ? [...input.healed] : [],
        selfHealProposed: Boolean(input.healed && input.healed.length > 0),
        fallbackReason: null,
        error: input.reason,
      } satisfies TeachKeystoneRunResult;
    });

    const policyAction = riskToPolicyAction(request.script.risk);
    const liveKilled = yield* this.isLiveKillSwitchActive(request.sessionId);
    const parsedScriptStart = parsePolicyTargetUrl(request.script.startUrl);
    const safeScriptOrigin = parsedScriptStart.ok ? parsedScriptStart.origin : "invalid-origin";

    if (liveKilled) {
      return yield* failRun({
        origin: safeScriptOrigin,
        action: policyAction,
        decision: "deny",
        reason: "Blocked because the live kill-switch is active.",
        target: request.target,
      });
    }

    if (!parsedScriptStart.ok) {
      return yield* failRun({
        origin: safeScriptOrigin,
        action: policyAction,
        decision: "deny",
        reason: parsedScriptStart.reason,
        target: request.target,
      });
    }

    for (const domain of request.script.domains) {
      const domainEval = yield* this.evaluatePolicyStep({
        ...(request.sessionId !== undefined ? { sessionId: request.sessionId } : {}),
        agentId: `teach-runner:${request.target}`,
        origin: `${parsedScriptStart.scheme}//${domain}`,
        action: "navigate",
        toolName: request.script.name,
      });
      if (domainEval.decision === "deny") {
        return yield* failRun({
          origin: `${parsedScriptStart.scheme}//${domain}`,
          action: policyAction,
          decision: "deny",
          reason: domainEval.reason,
          target: request.target,
        });
      }
    }

    let resolvedTabId: string | null = null;
    let enforcedOrigin = parsedScriptStart.origin;
    let preflightAuthorizedBlankTab = false;
    if (request.target === "local") {
      const tabs = yield* this.host.listTabs().pipe(Effect.orElseSucceed(() => []));
      const targetTab =
        request.tabId !== undefined
          ? (tabs.find((entry) => entry.tabId === request.tabId) ?? null)
          : yield* this.host.getActiveTab().pipe(Effect.orElseSucceed(() => null));

      if (targetTab === null) {
        return yield* failRun({
          origin: safeScriptOrigin,
          action: policyAction,
          decision: "deny",
          reason:
            request.tabId !== undefined
              ? `Requested tab ${request.tabId} is not open.`
              : "No active tab is open for local execution.",
          target: "local",
        });
      }
      resolvedTabId = targetTab.tabId;

      const parsedLiveTab = parsePolicyTargetUrl(targetTab.url);
      if (parsedLiveTab.ok) {
        enforcedOrigin = parsedLiveTab.origin;
      } else {
        const firstStep = request.script.steps[0];
        const firstGoto =
          targetTab.url === "about:blank" && firstStep?.op === "goto"
            ? parsePolicyTargetUrl(substituteStepTemplate(firstStep.url, request.params))
            : null;
        if (firstGoto === null || !firstGoto.ok) {
          return yield* failRun({
            origin: "invalid-origin",
            action: policyAction,
            decision: "deny",
            reason: parsedLiveTab.reason,
            target: "local",
          });
        }
        enforcedOrigin = firstGoto.origin;
        preflightAuthorizedBlankTab = true;
      }
    }

    const approvalTarget = resolvedTabId ?? request.script.name;
    const canonicalOperationHash = (
      origin: string,
      action: PolicyActionKind,
      target: string,
    ): string =>
      computeTeachRunOperationHash({
        script: request.script,
        params: request.params,
        origin,
        action,
        target,
      });

    const isCoveredByGrant = (
      grant: ConsumedApprovalGrant | null,
      origin: string,
      action: PolicyActionKind,
    ): boolean =>
      grant !== null &&
      grant.origin === origin &&
      ACTION_SEVERITY[action] <= ACTION_SEVERITY[grant.action] &&
      (action !== "money" || grant.action === "money");

    const operationHash = canonicalOperationHash(enforcedOrigin, policyAction, approvalTarget);

    const preflightEval = yield* this.evaluatePolicyStep({
      ...(request.sessionId !== undefined ? { sessionId: request.sessionId } : {}),
      agentId: `teach-runner:${request.target}`,
      origin: enforcedOrigin,
      action: policyAction,
      toolName: request.script.name,
      target: approvalTarget,
      operationHash,
      ...(request.approvalToken !== undefined ? { approvalToken: request.approvalToken } : {}),
    });

    if (preflightEval.decision !== "allow") {
      if (preflightEval.decision === "approve") {
        yield* this.enqueuePolicyApproval({
          sessionId: request.sessionId ?? null,
          agentId: `teach-runner:${request.target}`,
          origin: enforcedOrigin,
          action: policyAction,
          summary: `Run ${request.script.name} on ${enforcedOrigin}`,
          target: approvalTarget,
          operationHash,
        });
      }
      return yield* failRun({
        origin: enforcedOrigin,
        action: policyAction,
        decision: preflightEval.decision,
        reason: preflightEval.reason,
        target: request.target,
      });
    }

    // ONLY trust an explicitly verified and atomically consumed grant returned by the authority.
    let consumedGrant: ConsumedApprovalGrant | null = preflightEval.consumedGrant ?? null;
    let remainingApprovalToken: string | undefined =
      consumedGrant === null ? request.approvalToken : undefined;
    let latestPolicyRevision =
      preflightEval.policyRevision ??
      computePolicyRevision({
        killSwitch: this.firewall.getKillSwitchState(),
        rules: this.firewall.listRules().filter((rule) => !rule.builtIn),
      });
    const allowedOrigins = new Set<string>(
      deriveCanonicalAllowedOrigins(request.script, [enforcedOrigin]),
    );

    // Pre-validate every script step URL/action before local execution or keystone_computer dispatch.
    let plannedOrigin = enforcedOrigin;
    for (const step of request.script.steps) {
      if (step.op === "goto") {
        const rawNextUrl = substituteStepTemplate(step.url, request.params);
        const parsedNext = parsePolicyTargetUrl(rawNextUrl);
        if (!parsedNext.ok) {
          return yield* failRun({
            origin: plannedOrigin,
            action: "navigate",
            decision: "deny",
            reason: parsedNext.reason,
            target: request.target,
          });
        }
        const navOpHash = canonicalOperationHash(parsedNext.origin, "navigate", approvalTarget);
        const navEval = yield* this.evaluatePolicyStep({
          ...(request.sessionId !== undefined ? { sessionId: request.sessionId } : {}),
          agentId: `teach-runner:${request.target}`,
          origin: parsedNext.origin,
          action: "navigate",
          toolName: request.script.name,
          target: approvalTarget,
          operationHash: navOpHash,
          ...(remainingApprovalToken !== undefined
            ? { approvalToken: remainingApprovalToken }
            : {}),
        });
        if (navEval.policyRevision !== undefined) {
          latestPolicyRevision = navEval.policyRevision;
        }
        if (navEval.consumedGrant !== undefined && navEval.consumedGrant !== null) {
          consumedGrant = navEval.consumedGrant;
          remainingApprovalToken = undefined;
        }
        if (navEval.decision === "deny") {
          return yield* failRun({
            origin: parsedNext.origin,
            action: "navigate",
            decision: "deny",
            reason: navEval.reason,
            target: request.target,
          });
        }
        if (
          navEval.decision === "approve" &&
          !isCoveredByGrant(consumedGrant, parsedNext.origin, "navigate")
        ) {
          yield* this.enqueuePolicyApproval({
            sessionId: request.sessionId ?? null,
            agentId: `teach-runner:${request.target}`,
            origin: parsedNext.origin,
            action: "navigate",
            summary: `Navigate ${request.script.name} to ${parsedNext.origin}`,
            target: approvalTarget,
            operationHash: navOpHash,
          });
          return yield* failRun({
            origin: parsedNext.origin,
            action: "navigate",
            decision: "approve",
            reason: navEval.reason,
            target: request.target,
          });
        }
        allowedOrigins.add(parsedNext.origin);
        plannedOrigin = parsedNext.origin;
        continue;
      }

      const desc = stepPolicyDescriptor(step, policyAction);
      const stepOpHash = canonicalOperationHash(plannedOrigin, desc.action, approvalTarget);
      const stepEval = yield* this.evaluatePolicyStep({
        ...(request.sessionId !== undefined ? { sessionId: request.sessionId } : {}),
        agentId: `teach-runner:${request.target}`,
        origin: plannedOrigin,
        action: desc.action,
        ...(desc.targetLabel !== undefined ? { targetLabel: desc.targetLabel } : {}),
        toolName: request.script.name,
        target: approvalTarget,
        operationHash: stepOpHash,
        ...(request.target === "keystone_computer" && remainingApprovalToken !== undefined
          ? { approvalToken: remainingApprovalToken }
          : {}),
      });
      if (stepEval.policyRevision !== undefined) {
        latestPolicyRevision = stepEval.policyRevision;
      }
      if (
        request.target === "keystone_computer" &&
        stepEval.consumedGrant !== undefined &&
        stepEval.consumedGrant !== null
      ) {
        consumedGrant = stepEval.consumedGrant;
        remainingApprovalToken = undefined;
      }
      if (stepEval.decision === "deny") {
        return yield* failRun({
          origin: plannedOrigin,
          action: desc.action,
          decision: "deny",
          reason: stepEval.reason,
          target: request.target,
        });
      }
      if (stepEval.decision === "approve" && request.target === "keystone_computer") {
        if (!isCoveredByGrant(consumedGrant, plannedOrigin, desc.action)) {
          yield* this.enqueuePolicyApproval({
            sessionId: request.sessionId ?? null,
            agentId: "teach-runner:keystone_computer",
            origin: plannedOrigin,
            action: desc.action,
            summary: `Run step ${step.op} of ${request.script.name} on ${plannedOrigin}`,
            target: approvalTarget,
            targetLabel: desc.targetLabel ?? null,
            operationHash: stepOpHash,
          });
          return yield* failRun({
            origin: plannedOrigin,
            action: desc.action,
            decision: "approve",
            reason: stepEval.reason,
            target: "keystone_computer",
          });
        }
      }
    }

    if (request.target === "keystone_computer") {
      if (yield* this.isLiveKillSwitchActive(request.sessionId)) {
        return yield* failRun({
          origin: enforcedOrigin,
          action: policyAction,
          decision: "deny",
          reason: "Blocked before Keystone Computer dispatch because the kill-switch is active.",
          target: "keystone_computer",
        });
      }
      const remoteHandle = createExecutionHandle(request.sessionId ?? null);
      this.activeExecutions.add(remoteHandle);
      const enforcement: KeystoneRemoteEnforcementBinding = {
        sessionId: request.sessionId ?? null,
        policyRevision: latestPolicyRevision,
        allowedOrigins: [...allowedOrigins].toSorted(),
        operationHash: consumedGrant?.operationHash ?? operationHash,
        consumedGrantId: consumedGrant?.grantId ?? null,
      };
      let cloudResult: TeachKeystoneRunResult;
      try {
        cloudResult = yield* Effect.tryPromise({
          try: (signal) =>
            this.client.runOnKeystoneComputer({
              script: request.script,
              params: request.params,
              enforcement,
              signal: AbortSignal.any([signal, remoteHandle.abortController.signal]),
              sessionId: request.sessionId ?? null,
            }),
          catch: toTeachError("runOnKeystoneComputer"),
        }).pipe(
          Effect.orElseSucceed((error): TeachKeystoneRunResult => ({
            ok: false,
            target: "keystone_computer",
            modeUsed: "script",
            data: {},
            stepsCompleted: 0,
            healed: [],
            selfHealProposed: false,
            fallbackReason: null,
            error: error.message,
          })),
        );
      } finally {
        this.activeExecutions.delete(remoteHandle);
      }
      if (remoteHandle.halted || (yield* this.isLiveKillSwitchActive(request.sessionId))) {
        return yield* failRun({
          origin: enforcedOrigin,
          action: policyAction,
          decision: "deny",
          reason: "Halted Keystone Computer dispatch because the kill-switch became active.",
          target: "keystone_computer",
        });
      }
      yield* this.appendReceiptRecord({
        ...(request.sessionId !== undefined ? { sessionId: request.sessionId } : {}),
        agentId: "teach-runner:keystone_computer",
        origin: enforcedOrigin,
        action: policyAction,
        toolName: request.script.name,
        decision: "allow",
        reason: "Dispatched to Keystone Computer after policy verification.",
        args: projectSafeRunArgs(request, enforcedOrigin, {
          policyRevision: enforcement.policyRevision,
          operationHash: enforcement.operationHash,
          ...(enforcement.consumedGrantId !== null
            ? { consumedGrantId: enforcement.consumedGrantId }
            : {}),
        }),
        ok: cloudResult.ok,
        error: cloudResult.error,
      });
      return cloudResult;
    }

    const executionHandle = createExecutionHandle(request.sessionId ?? null);
    this.activeExecutions.add(executionHandle);
    const data: Record<string, unknown> = {};
    const healed: TeachHealEvent[] = [];
    let stepsCompleted = 0;
    let currentOrigin = enforcedOrigin;

    try {
      for (let index = 0; index < request.script.steps.length; index += 1) {
        if (executionHandle.halted || (yield* this.isLiveKillSwitchActive(request.sessionId))) {
          return yield* failRun({
            origin: currentOrigin,
            action: policyAction,
            decision: "deny",
            reason: "Halted mid-run because the live kill-switch became active.",
            target: "local",
            stepsCompleted,
            healed,
          });
        }

        const step = request.script.steps[index]!;
        const liveTabs = yield* this.host.listTabs().pipe(Effect.orElseSucceed(() => []));
        const liveTab = liveTabs.find((entry) => entry.tabId === resolvedTabId!) ?? null;
        if (liveTab === null) {
          return yield* failRun({
            origin: currentOrigin,
            action: policyAction,
            decision: "deny",
            reason: "Target tab closed during script execution.",
            target: "local",
            stepsCompleted,
            healed,
          });
        }

        let stepOrigin = currentOrigin;
        let stepAction: PolicyActionKind;
        let stepTargetLabel: string | undefined;
        let expectedPreOrigin: string;

        if (step.op === "goto") {
          const isInitialBlankGoto =
            index === 0 && preflightAuthorizedBlankTab && liveTab.url === "about:blank";
          if (isInitialBlankGoto) {
            expectedPreOrigin = "about:blank";
          } else {
            const parsedLivePre = parsePolicyTargetUrl(liveTab.url);
            if (!parsedLivePre.ok || parsedLivePre.origin !== currentOrigin) {
              return yield* failRun({
                origin: currentOrigin,
                action: "navigate",
                decision: "deny",
                reason: parsedLivePre.ok
                  ? `Aborted before goto: live tab origin drifted (${parsedLivePre.origin} !== ${currentOrigin}).`
                  : `Aborted before goto: live tab URL rejected (${parsedLivePre.reason}).`,
                target: "local",
                stepsCompleted,
                healed,
              });
            }
            expectedPreOrigin = currentOrigin;
          }
          const nextUrl = substituteStepTemplate(step.url, request.params);
          const parsedNext = parsePolicyTargetUrl(nextUrl);
          if (!parsedNext.ok) {
            return yield* failRun({
              origin: currentOrigin,
              action: "navigate",
              decision: "deny",
              reason: parsedNext.reason,
              target: "local",
              stepsCompleted,
              healed,
            });
          }
          stepOrigin = parsedNext.origin;
          stepAction = "navigate";
        } else {
          const parsedDoc = parsePolicyTargetUrl(liveTab.url);
          if (!parsedDoc.ok) {
            return yield* failRun({
              origin: currentOrigin,
              action: policyAction,
              decision: "deny",
              reason: parsedDoc.reason,
              target: "local",
              stepsCompleted,
              healed,
            });
          }
          stepOrigin = parsedDoc.origin;
          expectedPreOrigin = parsedDoc.origin;
          const desc = stepPolicyDescriptor(step, policyAction);
          stepAction = desc.action;
          stepTargetLabel = desc.targetLabel;
        }

        currentOrigin = stepOrigin;

        const stepOpHash = canonicalOperationHash(stepOrigin, stepAction, resolvedTabId!);
        const stepDecision = yield* this.evaluatePolicyStep({
          ...(request.sessionId !== undefined ? { sessionId: request.sessionId } : {}),
          agentId: "teach-runner:local",
          origin: stepOrigin,
          action: stepAction,
          ...(stepTargetLabel !== undefined ? { targetLabel: stepTargetLabel } : {}),
          toolName: request.script.name,
          target: resolvedTabId!,
          operationHash: stepOpHash,
          ...(remainingApprovalToken !== undefined
            ? { approvalToken: remainingApprovalToken }
            : {}),
        });
        if (stepDecision.consumedGrant !== undefined && stepDecision.consumedGrant !== null) {
          remainingApprovalToken = undefined;
        }

        if (stepDecision.decision === "deny") {
          return yield* failRun({
            origin: stepOrigin,
            action: stepAction,
            decision: "deny",
            reason: stepDecision.reason,
            target: "local",
            stepsCompleted,
            healed,
          });
        }

        if (stepDecision.decision === "approve") {
          if (!isCoveredByGrant(consumedGrant, stepOrigin, stepAction)) {
            yield* this.enqueuePolicyApproval({
              sessionId: request.sessionId ?? null,
              agentId: "teach-runner:local",
              origin: stepOrigin,
              action: stepAction,
              summary: `Step ${index + 1} (${step.op}) of ${request.script.name} on ${stepOrigin}`,
              target: resolvedTabId!,
              targetLabel: stepTargetLabel ?? null,
              operationHash: stepOpHash,
            });
            return yield* failRun({
              origin: stepOrigin,
              action: stepAction,
              decision: "approve",
              reason: stepDecision.reason,
              target: "local",
              stepsCompleted,
              healed,
            });
          }
        }

        const stepResult = yield* this.host
          .executeScriptStep(resolvedTabId!, step, request.params, {
            expectedOrigin: expectedPreOrigin,
          })
          .pipe(
            Effect.orElseSucceed((err): BrowserHostStepResult => ({
              ok: false,
              error: err.message,
            })),
          );

        if (stepResult.healed !== undefined) {
          healed.push({ ...stepResult.healed, index });
        }

        if (executionHandle.halted || (yield* this.isLiveKillSwitchActive(request.sessionId))) {
          return yield* failRun({
            origin: currentOrigin,
            action: stepAction,
            decision: "deny",
            reason: "Halted immediately after step because the live kill-switch became active.",
            target: "local",
            stepsCompleted,
            healed,
          });
        }

        if (!stepResult.ok && stepResult.error?.startsWith("Aborted before ")) {
          return yield* failRun({
            origin: currentOrigin,
            action: stepAction,
            decision: "deny",
            reason: stepResult.error,
            target: "local",
            stepsCompleted,
            healed,
          });
        }

        const afterTabs = yield* this.host.listTabs().pipe(Effect.orElseSucceed(() => []));
        const afterTab = afterTabs.find((entry) => entry.tabId === resolvedTabId!) ?? null;
        const observedUrl = stepResult.currentUrl ?? afterTab?.url ?? null;
        if (observedUrl !== null && observedUrl !== "about:blank") {
          const parsedAfter = parsePolicyTargetUrl(observedUrl);
          if (!parsedAfter.ok) {
            return yield* failRun({
              origin: currentOrigin,
              action: "navigate",
              decision: "deny",
              reason: `Redirect destination rejected: ${parsedAfter.reason}`,
              target: "local",
              stepsCompleted,
              healed,
            });
          }
          if (parsedAfter.origin !== currentOrigin || step.op === "goto") {
            const redirectEval = yield* this.evaluatePolicyStep({
              ...(request.sessionId !== undefined ? { sessionId: request.sessionId } : {}),
              agentId: "teach-runner:local",
              origin: parsedAfter.origin,
              action: "navigate",
              toolName: request.script.name,
              target: resolvedTabId!,
            });
            if (redirectEval.decision === "deny") {
              return yield* failRun({
                origin: parsedAfter.origin,
                action: "navigate",
                decision: "deny",
                reason: `Blocked redirect to ${parsedAfter.origin}: ${redirectEval.reason}`,
                target: "local",
                stepsCompleted,
                healed,
              });
            }
            if (
              redirectEval.decision === "approve" &&
              !isCoveredByGrant(consumedGrant, parsedAfter.origin, "navigate")
            ) {
              return yield* failRun({
                origin: parsedAfter.origin,
                action: "navigate",
                decision: "approve",
                reason: `Redirected to unapproved origin ${parsedAfter.origin}.`,
                target: "local",
                stepsCompleted,
                healed,
              });
            }
            currentOrigin = parsedAfter.origin;
          }
        }

        if (stepResult.ok) {
          stepsCompleted += 1;
          if (step.op === "extract" && stepResult.extracted !== undefined) {
            data[step.name] = stepResult.extracted;
          }
          continue;
        }

        const failureReason = stepResult.error ?? `Step ${index + 1} (${step.op}) failed.`;
        const allowFallback = request.allowComputerUseFallback !== false;

        if (allowFallback && this.computerUseFallback !== undefined) {
          const fallback = yield* this.computerUseFallback({
            script: request.script,
            params: request.params,
            tabId: resolvedTabId!,
            failedStepIndex: index,
            failureReason,
          });
          yield* this.reportSelfHeal(request.script.name, currentOrigin, healed, failureReason);
          yield* this.appendReceiptRecord({
            ...(request.sessionId !== undefined ? { sessionId: request.sessionId } : {}),
            agentId: "teach-runner:local",
            origin: currentOrigin,
            action: policyAction,
            toolName: request.script.name,
            decision: "allow",
            reason: `Script step ${index + 1} fell back to local computer-use.`,
            args: projectSafeRunArgs(request, currentOrigin, { fallbackStep: index }),
            ok: fallback.ok,
            error: fallback.error ?? null,
          });
          return {
            ok: fallback.ok,
            target: "local",
            modeUsed: "computer_use_fallback",
            data: { ...data, ...fallback.data },
            stepsCompleted,
            healed,
            selfHealProposed: true,
            fallbackReason: failureReason,
            error: fallback.error ?? null,
          };
        }

        yield* this.reportSelfHeal(request.script.name, currentOrigin, healed, failureReason);
        return yield* failRun({
          origin: currentOrigin,
          action: policyAction,
          decision: "allow",
          reason: failureReason,
          target: "local",
          stepsCompleted,
          healed,
        });
      }
    } finally {
      this.activeExecutions.delete(executionHandle);
    }

    const selfHealProposed = healed.length > 0;
    if (selfHealProposed) {
      yield* this.reportSelfHeal(request.script.name, currentOrigin, healed);
    }

    yield* this.appendReceiptRecord({
      ...(request.sessionId !== undefined ? { sessionId: request.sessionId } : {}),
      agentId: "teach-runner:local",
      origin: currentOrigin,
      action: policyAction,
      toolName: request.script.name,
      decision: "allow",
      reason: selfHealProposed
        ? `Completed locally with ${healed.length} self-healed step(s).`
        : "Completed locally with deterministic script.",
      args: projectSafeRunArgs(request, currentOrigin, {
        stepsCompleted,
        healedCount: healed.length,
      }),
      ok: true,
    });

    return {
      ok: true,
      target: "local",
      modeUsed: "script",
      data,
      stepsCompleted,
      healed,
      selfHealProposed,
      fallbackReason: null,
      error: null,
    };
  });

  private reportSelfHeal = (
    toolName: string,
    origin: string,
    healed: ReadonlyArray<TeachHealEvent>,
    failureReason?: string,
  ): Effect.Effect<void> => {
    const payload = {
      toolName,
      origin,
      healed,
      ...(failureReason !== undefined ? { failureReason } : {}),
    };
    if (this.onSelfHeal !== undefined) {
      return this.onSelfHeal(payload);
    }
    return Effect.tryPromise({
      try: () => this.client.proposeSelfHeal(payload),
      catch: toTeachError("proposeSelfHeal"),
    }).pipe(Effect.asVoid, Effect.ignore);
  };
}
