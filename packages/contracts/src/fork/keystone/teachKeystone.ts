import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "../../baseSchemas.ts";
import { defineArea } from "../areas.ts";
import {
  ActionReceipt,
  PendingApprovalPrompt,
  PolicyActionKind,
  PolicyEvaluationRequest,
  PolicyEvaluationResult,
  PolicyKillSwitchState,
  PolicyMode,
  PolicyRule,
  PolicyStatusSnapshot,
  ReceiptChainVerification,
} from "./policy.ts";

export const KEYSTONE_HTTP_PREFIX = "/api/slp-browser/keystone";
export const DEFAULT_KEYSTONE_BASE_URL = "https://keystonecloud.ai";
export const DEFAULT_KEYSTONE_MCP_URL = "https://keystonecloud.ai/mcp";
export const DEFAULT_KEYSTONE_GATEWAY_URL = "https://keystonecloud.ai/ai/v1";

export const KeystoneExecutionTarget = Schema.Literals(["local", "keystone_computer"]);
export type KeystoneExecutionTarget = typeof KeystoneExecutionTarget.Type;

export const KeystoneRiskLevel = Schema.Literals(["read", "write", "send", "money", "destructive"]);
export type KeystoneRiskLevel = typeof KeystoneRiskLevel.Type;

export const TeachSecretKind = Schema.Literals(["password", "code", "private"]);
export type TeachSecretKind = typeof TeachSecretKind.Type;

export const TeachElementKind = Schema.Literals([
  "button",
  "link",
  "field",
  "select",
  "checkbox",
  "radio",
  "other",
]);
export type TeachElementKind = typeof TeachElementKind.Type;

/** Element fingerprint matching Keystone Cloud's `src/anything/probe.ts` Target shape. */
export const TeachTargetFingerprint = Schema.Struct({
  tag: Schema.String,
  role: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  type: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  placeholder: Schema.optional(Schema.String),
  testId: Schema.optional(Schema.String),
  id: Schema.optional(Schema.String),
  nameAttr: Schema.optional(Schema.String),
  href: Schema.optional(Schema.String),
  near: Schema.optional(Schema.String),
  css: Schema.optional(Schema.String),
});
export type TeachTargetFingerprint = typeof TeachTargetFingerprint.Type;

export const TeachRecordedElement = Schema.Struct({
  target: TeachTargetFingerprint,
  selectors: Schema.Array(Schema.String),
  kind: TeachElementKind,
  commitLike: Schema.Boolean,
  searchLike: Schema.Boolean,
});
export type TeachRecordedElement = typeof TeachRecordedElement.Type;

/** Scrubbed recorded action matching Keystone Cloud's `src/anything/show.ts` ShowEvent shape. */
export const TeachShowEvent = Schema.Struct({
  kind: Schema.Literals(["click", "fill", "select", "check", "press"]),
  el: TeachRecordedElement,
  value: Schema.optional(Schema.String),
  secret: Schema.optional(TeachSecretKind),
  checked: Schema.optional(Schema.Boolean),
  key: Schema.optional(Schema.String),
});
export type TeachShowEvent = typeof TeachShowEvent.Type;

/** Structural network capture: header names and key names only, never raw secrets or cookies. */
export const TeachNetworkSample = Schema.Struct({
  method: TrimmedNonEmptyString,
  pathTemplate: Schema.String,
  status: Schema.NullOr(Schema.Number),
  requestHeaderNames: Schema.Array(Schema.String),
  responseContentType: Schema.NullOr(Schema.String),
  queryKeys: Schema.Array(Schema.String),
  bodyKeys: Schema.Array(Schema.String),
});
export type TeachNetworkSample = typeof TeachNetworkSample.Type;

export const TeachKeystoneParam = Schema.Struct({
  name: TrimmedNonEmptyString,
  type: Schema.Literals(["string", "number", "boolean", "date"]),
  required: Schema.Boolean,
  description: Schema.String,
  example: Schema.optional(Schema.Union([Schema.String, Schema.Number, Schema.Boolean])),
  default: Schema.optional(Schema.Union([Schema.String, Schema.Number, Schema.Boolean])),
});
export type TeachKeystoneParam = typeof TeachKeystoneParam.Type;

const foundFields = {
  target: Schema.optional(TeachTargetFingerprint),
  alts: Schema.optional(Schema.Array(Schema.String)),
  optional: Schema.optional(Schema.Boolean),
};

/** Declarative step data matching Keystone Cloud's `src/anything/script.ts` stepSchema. */
export const TeachKeystoneStep = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("goto"),
    url: Schema.String,
    note: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    op: Schema.Literal("click"),
    selector: Schema.String,
    timeoutMs: Schema.optional(Schema.Number),
    commit: Schema.optional(Schema.Boolean),
    note: Schema.optional(Schema.String),
    ...foundFields,
  }),
  Schema.Struct({
    op: Schema.Literal("fill"),
    selector: Schema.String,
    value: Schema.String,
    timeoutMs: Schema.optional(Schema.Number),
    note: Schema.optional(Schema.String),
    ...foundFields,
  }),
  Schema.Struct({
    op: Schema.Literal("select"),
    selector: Schema.String,
    value: Schema.String,
    timeoutMs: Schema.optional(Schema.Number),
    note: Schema.optional(Schema.String),
    ...foundFields,
  }),
  Schema.Struct({
    op: Schema.Literal("press"),
    selector: Schema.String,
    key: Schema.String,
    timeoutMs: Schema.optional(Schema.Number),
    commit: Schema.optional(Schema.Boolean),
    ...foundFields,
  }),
  Schema.Struct({
    op: Schema.Literal("check"),
    selector: Schema.String,
    checked: Schema.Boolean,
    timeoutMs: Schema.optional(Schema.Number),
    ...foundFields,
  }),
  Schema.Struct({
    op: Schema.Literal("waitFor"),
    selector: Schema.String,
    state: Schema.Literals(["visible", "hidden", "attached"]),
    timeoutMs: Schema.optional(Schema.Number),
    ...foundFields,
  }),
  Schema.Struct({
    op: Schema.Literal("waitForUrl"),
    contains: Schema.String,
    timeoutMs: Schema.optional(Schema.Number),
  }),
  Schema.Struct({
    op: Schema.Literal("expect"),
    selector: Schema.String,
    text: Schema.optional(Schema.String),
    timeoutMs: Schema.optional(Schema.Number),
    note: Schema.optional(Schema.String),
    ...foundFields,
  }),
  Schema.Struct({
    op: Schema.Literal("extract"),
    name: TrimmedNonEmptyString,
    selector: Schema.String,
    fields: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    attr: Schema.optional(Schema.String),
    list: Schema.Boolean,
    limit: Schema.Number,
  }),
]);
export type TeachKeystoneStep = typeof TeachKeystoneStep.Type;

export const TeachKeystoneScript = Schema.Struct({
  version: Schema.Literal(1),
  name: TrimmedNonEmptyString,
  description: Schema.String,
  risk: KeystoneRiskLevel,
  startUrl: Schema.String,
  domains: Schema.Array(Schema.String),
  params: Schema.Array(TeachKeystoneParam),
  steps: Schema.Array(TeachKeystoneStep),
  doc: Schema.String,
  source: Schema.Literals(["shown", "learned"]),
});
export type TeachKeystoneScript = typeof TeachKeystoneScript.Type;

/** Selector repair report matching Keystone Cloud's `src/anything/heal.ts` HealEvent. */
export const TeachHealEvent = Schema.Struct({
  index: Schema.Number,
  op: Schema.String,
  from: Schema.String,
  to: Schema.String,
  how: Schema.Literals(["other_selector", "matched"]),
  score: Schema.optional(Schema.Number),
  say: Schema.String,
  now: Schema.optional(TeachTargetFingerprint),
});
export type TeachHealEvent = typeof TeachHealEvent.Type;

export const TeachKeystoneCaptureBundle = Schema.Struct({
  recordingId: TrimmedNonEmptyString,
  tabId: TrimmedNonEmptyString,
  appName: TrimmedNonEmptyString,
  goal: TrimmedNonEmptyString,
  startUrl: Schema.String,
  origin: Schema.String,
  pageTitle: Schema.String,
  events: Schema.Array(TeachShowEvent),
  networkShapes: Schema.Array(TeachNetworkSample),
  scrubbedCount: Schema.Number,
  capturedAt: IsoDateTime,
});
export type TeachKeystoneCaptureBundle = typeof TeachKeystoneCaptureBundle.Type;

export const KeystoneRemoteEnforcementBinding = Schema.Struct({
  sessionId: Schema.NullOr(TrimmedNonEmptyString),
  policyRevision: TrimmedNonEmptyString,
  allowedOrigins: Schema.Array(TrimmedNonEmptyString),
  operationHash: TrimmedNonEmptyString,
  consumedGrantId: Schema.NullOr(TrimmedNonEmptyString),
});
export type KeystoneRemoteEnforcementBinding = typeof KeystoneRemoteEnforcementBinding.Type;

export const TeachKeystoneRunRequest = Schema.Struct({
  script: TeachKeystoneScript,
  params: Schema.Record(Schema.String, Schema.String),
  target: KeystoneExecutionTarget,
  sessionId: Schema.optional(TrimmedNonEmptyString),
  tabId: Schema.optional(Schema.String),
  allowComputerUseFallback: Schema.optional(Schema.Boolean),
  approvalToken: Schema.optional(TrimmedNonEmptyString),
});
export type TeachKeystoneRunRequest = typeof TeachKeystoneRunRequest.Type;

export const TeachKeystoneRunResult = Schema.Struct({
  ok: Schema.Boolean,
  target: KeystoneExecutionTarget,
  modeUsed: Schema.Literals(["script", "computer_use_fallback"]),
  data: Schema.Record(Schema.String, Schema.Unknown),
  stepsCompleted: Schema.Number,
  healed: Schema.Array(TeachHealEvent),
  selfHealProposed: Schema.Boolean,
  fallbackReason: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
});
export type TeachKeystoneRunResult = typeof TeachKeystoneRunResult.Type;

export const KeystoneCloudConfig = Schema.Struct({
  baseUrl: TrimmedNonEmptyString,
  mcpUrl: TrimmedNonEmptyString,
  gatewayUrl: TrimmedNonEmptyString,
  executionTarget: KeystoneExecutionTarget,
  connected: Schema.Boolean,
  workspaceName: Schema.NullOr(Schema.String),
  browserLabel: Schema.NullOr(Schema.String),
});
export type KeystoneCloudConfig = typeof KeystoneCloudConfig.Type;

export const ActiveTeachSession = Schema.Struct({
  recordingId: TrimmedNonEmptyString,
  tabId: TrimmedNonEmptyString,
  origin: Schema.String,
  goal: Schema.String,
  eventCount: Schema.Number,
});
export type ActiveTeachSession = typeof ActiveTeachSession.Type;

export const KeystoneStatusSnapshot = Schema.Struct({
  cloud: KeystoneCloudConfig,
  policy: PolicyStatusSnapshot,
  activeTeach: Schema.NullOr(ActiveTeachSession),
});
export type KeystoneStatusSnapshot = typeof KeystoneStatusSnapshot.Type;

export const KEYSTONE_AREA = defineArea({
  area: "keystone",
  methods: {
    getStatus: {
      input: Schema.Undefined,
      output: KeystoneStatusSnapshot,
    },
    setExecutionTarget: {
      input: Schema.Struct({ target: KeystoneExecutionTarget }),
      output: KeystoneCloudConfig,
    },
    setCloudConfig: {
      input: Schema.Struct({
        baseUrl: Schema.optional(TrimmedNonEmptyString),
        mcpUrl: Schema.optional(TrimmedNonEmptyString),
        gatewayUrl: Schema.optional(TrimmedNonEmptyString),
      }),
      output: KeystoneCloudConfig,
    },
    pairCloud: {
      input: Schema.Struct({
        endpoint: Schema.optional(TrimmedNonEmptyString),
        token: TrimmedNonEmptyString,
        label: Schema.optional(TrimmedNonEmptyString),
      }),
      output: KeystoneCloudConfig,
    },
    evaluatePolicy: {
      input: PolicyEvaluationRequest,
      output: PolicyEvaluationResult,
    },
    setOriginRule: {
      input: Schema.Struct({
        originPattern: TrimmedNonEmptyString,
        action: Schema.Union([PolicyActionKind, Schema.Literal("*")]),
        mode: PolicyMode,
        reason: Schema.optional(Schema.String),
      }),
      output: PolicyRule,
    },
    triggerKillSwitch: {
      input: Schema.Struct({
        sessionId: Schema.optional(TrimmedNonEmptyString),
        reason: Schema.optional(Schema.String),
      }),
      output: PolicyKillSwitchState,
    },
    resetKillSwitch: {
      input: Schema.Struct({
        sessionId: Schema.optional(TrimmedNonEmptyString),
      }),
      output: PolicyKillSwitchState,
    },
    resolveApproval: {
      input: Schema.Struct({
        id: TrimmedNonEmptyString,
        approved: Schema.Boolean,
      }),
      output: Schema.Struct({
        ok: Schema.Boolean,
        approvalToken: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
      }),
    },
    listReceipts: {
      input: Schema.Struct({ limit: Schema.optional(Schema.Number) }),
      output: Schema.Struct({
        receipts: Schema.Array(ActionReceipt),
        verification: ReceiptChainVerification,
      }),
    },
    verifyReceipts: {
      input: Schema.Undefined,
      output: ReceiptChainVerification,
    },
    startTeach: {
      input: Schema.Struct({
        tabId: Schema.optional(TrimmedNonEmptyString),
        goal: TrimmedNonEmptyString,
      }),
      output: ActiveTeachSession,
    },
    finishTeach: {
      input: Schema.Struct({ recordingId: TrimmedNonEmptyString }),
      output: Schema.Struct({
        bundle: TeachKeystoneCaptureBundle,
        script: TeachKeystoneScript,
        uploaded: Schema.Boolean,
      }),
    },
    runTaughtTool: {
      input: TeachKeystoneRunRequest,
      output: TeachKeystoneRunResult,
    },
  },
  events: {
    statusChanged: Schema.Struct({
      cloud: KeystoneCloudConfig,
      killSwitch: PolicyKillSwitchState,
    }),
    approvalRequested: PendingApprovalPrompt,
    receiptAppended: ActionReceipt,
    teachUpdated: Schema.Struct({
      recordingId: TrimmedNonEmptyString,
      state: Schema.Literals(["recording", "compiled", "idle"]),
      eventCount: Schema.Number,
    }),
  },
});
