import type {
  AgentAction,
  ApprovalRequest,
  ApprovalGrant,
  ListApprovalsResult,
} from "@t3tools/contracts";
import { DEFAULT_APPROVAL_SETTINGS, grantIsLive } from "@t3tools/contracts";

export type ApprovalMode = "ask" | "everything" | "yolo";

export interface ApprovalCard {
  readonly id: string;
  readonly serial: string;
  readonly risk: AgentAction["risk"];
  readonly title: string;
  readonly agent: string;
  readonly site: string;
  readonly body: string | null;
  readonly recipients: ReadonlyArray<string>;
  readonly amount: {
    readonly from: string | null;
    readonly to: string;
    readonly unit: string;
  } | null;
  readonly approveAmount: string | null;
  readonly riskLabel: string;
  readonly request: ApprovalRequest;
}

const serialFor = (id: string) => {
  let value = 0;
  for (const character of id) value = (value * 31 + character.charCodeAt(0)) % 900000;
  return `No. ${String(100000 + value).padStart(6, "0")}`;
};

const originOf = (request: ApprovalRequest) => {
  const target = request.action.target;
  return (
    (target._tag === "Tab" || target._tag === "SiteTool" ? target.origin : null) ?? "This device"
  );
};

const RISK_LABEL: Record<AgentAction["risk"], string> = {
  people: "Message to a person",
  submit: "Form submit",
  money: "Spends money",
  publish: "Publishes",
  destructive: "Deletes",
  account: "Account change",
  input: "Types into a page",
  navigate: "Navigates",
  read: "Reads a page",
};

const riskLabelFor = (action: AgentAction) =>
  action.toolName === "browser_script_write" || action.operation === "evaluate"
    ? "Runs a page script"
    : RISK_LABEL[action.risk];

const agentLabelFor = (agent: string, names: ReadonlyMap<string, string>) => {
  const named = names.get(agent);
  if (named !== undefined && named !== "") return named;
  const key = agent.replace(/^(thread|client):/, "");
  const generated = /^agent-([0-9a-f]{12,})$/.exec(key);
  return generated === null ? key : `Agent ${generated[1]!.slice(0, 6)}`;
};

const summaryTitle = (action: AgentAction, summary: string) =>
  action.toolName.startsWith("browser_")
    ? summary.replace(/\s*\([^()]*\)\s*$/, "").trim() || summary
    : summary;

const formatPreviewAmount = (value: number, currency: string) => {
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(value);
  } catch {
    return `${value} ${currency}`;
  }
};

const titleFor = (action: AgentAction) => {
  const key = `${action.toolName}.${action.operation}`;
  const known: Record<string, string> = {
    "form.submit": "Submit the quote form",
    "review.reply": "Reply to Anh N.'s review",
    "ads.budget": "Raise the daily ad budget",
  };
  if (action.runId === "demo-run" && known[key] !== undefined) return known[key];
  const name = action.operation.replace(/[_.-]+/g, " ");
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} with ${action.toolName.replace(/[_.-]+/g, " ")}`;
};

const nativeTransaction = (
  args: Readonly<Record<string, unknown>>,
): { readonly raw: string; readonly amounts: string[]; readonly details: string } | null => {
  const transaction = args["transaction"];
  if (typeof transaction !== "object" || transaction === null) return null;
  const terms = transaction as Record<string, unknown>;
  if (typeof terms["raw"] !== "string") return null;
  const amounts = Array.isArray(terms["amounts"])
    ? terms["amounts"].filter((value): value is string => typeof value === "string")
    : [];
  const details = [
    typeof terms["payee"] === "string" ? `to ${terms["payee"]}` : null,
    typeof terms["orderId"] === "string" ? `order ${terms["orderId"]}` : null,
  ]
    .filter((value): value is string => value !== null)
    .join(", ");
  return { raw: terms["raw"], amounts, details };
};

export function approvalCard(
  request: ApprovalRequest,
  agentNames: ReadonlyMap<string, string> = new Map(),
): ApprovalCard {
  const args = request.action.argsRedacted;
  const preview = request.action.preview;
  const transaction = nativeTransaction(args);
  const text =
    preview === null
      ? (["body", "message", "text", "reply"]
          .map((key) => args[key])
          .find((value): value is string => typeof value === "string") ?? null)
      : preview.body;
  const amount = args["amount"] ?? args["to"] ?? args["budget"];
  const previewAmount =
    preview?.amount === null || preview?.amount === undefined
      ? null
      : formatPreviewAmount(preview.amount.value, preview.amount.currency);
  const fallbackAmount =
    preview !== null || amount === undefined
      ? null
      : typeof amount === "string" || typeof amount === "number"
        ? String(amount)
        : "Amount hidden";
  const fallbackUnit = typeof args["unit"] === "string" ? args["unit"] : "";
  return {
    id: request.id,
    serial: serialFor(request.id),
    risk: request.action.risk,
    title:
      preview === null ? titleFor(request.action) : summaryTitle(request.action, preview.summary),
    agent: agentLabelFor(request.action.agent, agentNames),
    site:
      request.action.runId === "demo-run" && request.action.toolName === "review"
        ? "Business profile, Harbor Line Electric"
        : request.action.runId === "demo-run" && request.action.toolName === "ads"
          ? "Ads, Gulfside Plumbing"
          : originOf(request).replace(/^https?:\/\//, ""),
    body: transaction?.raw ?? text,
    recipients: preview?.recipients ?? [],
    amount:
      transaction !== null
        ? {
            from: null,
            to: transaction.amounts.length > 0 ? transaction.amounts.join(", ") : "No amount read",
            unit: transaction.details,
          }
        : previewAmount !== null && preview?.amount !== null && preview?.amount !== undefined
          ? {
              from: null,
              to: previewAmount,
              unit: [
                preview.amount.currency,
                preview.amount.payee === null ? null : `to ${preview.amount.payee}`,
              ]
                .filter((value): value is string => value !== null)
                .join(" · "),
            }
          : fallbackAmount === null
            ? null
            : {
                from: typeof args["from"] === "string" ? args["from"] : null,
                to: fallbackAmount,
                unit: fallbackUnit,
              },
    approveAmount:
      transaction !== null
        ? transaction.amounts.join(", ") || null
        : (previewAmount ??
          (fallbackAmount === null
            ? null
            : `${fallbackAmount}${fallbackUnit === "" ? "" : ` ${fallbackUnit}`}`)),
    riskLabel: riskLabelFor(request.action),
    request,
  };
}

export function activeMode(grants: ReadonlyArray<ApprovalGrant>, nowMs = Date.now()): ApprovalMode {
  if (
    grants.some(
      (grant) =>
        grantIsLive(grant, nowMs, null) &&
        grant.coverage._tag === "Mode" &&
        grant.coverage.mode === "yolo",
    )
  )
    return "yolo";
  if (
    grants.some(
      (grant) =>
        grantIsLive(grant, nowMs, null) &&
        grant.coverage._tag === "Mode" &&
        grant.coverage.mode === "allow-everything",
    )
  )
    return "everything";
  return "ask";
}

export const EMPTY_APPROVALS: ListApprovalsResult = {
  grants: [],
  pending: [],
  settings: DEFAULT_APPROVAL_SETTINGS,
};

type DemoTabTarget = Extract<AgentAction["target"], { readonly _tag: "Tab" }>;

const DEMO_ORIGIN = "https://harborlineelectric.com";

const demoAction = (
  agent: string,
  toolName: string,
  operation: string,
  risk: AgentAction["risk"],
  argsRedacted: Record<string, unknown>,
): AgentAction => ({
  stepId: `${operation}-step` as AgentAction["stepId"],
  runId: "demo-run" as NonNullable<AgentAction["runId"]>,
  agent: `thread:${agent}` as AgentAction["agent"],
  toolName,
  operation,
  target: {
    _tag: "Tab",
    tabId: "demo-tab" as DemoTabTarget["tabId"],
    origin: DEMO_ORIGIN as NonNullable<DemoTabTarget["origin"]>,
  },
  risk,
  reversibility: risk === "money" ? "irreversible" : "reversible",
  argsRedacted: argsRedacted as AgentAction["argsRedacted"],
  preview: null,
  declaredOrigins: [DEMO_ORIGIN as AgentAction["declaredOrigins"][number]],
  requestedAt: "2026-11-17T10:42:00.000Z" as AgentAction["requestedAt"],
});

const demoRequest = (
  id: string,
  action: AgentAction,
  recipient: ApprovalRequest["recipient"] = null,
): ApprovalRequest => ({
  id: id as ApprovalRequest["id"],
  action,
  recipient,
  offeredWindows: action.risk === "money" ? [] : ["hour", "day", "run", "always"],
  requestedAt: "2026-11-17T10:41:00.000Z" as ApprovalRequest["requestedAt"],
  expiresAt: "2026-11-17T11:41:00.000Z" as ApprovalRequest["expiresAt"],
});

export const DEMO_APPROVAL_REQUESTS: ReadonlyArray<ApprovalRequest> = [
  demoRequest("req-submit", demoAction("Claude Code on Lewis", "form", "submit", "submit", {})),
  demoRequest(
    "req-reply",
    demoAction("Keystone Assistant", "review", "reply", "people", {
      body: "Thanks, Anh. You're right that we missed the window, and that's on us. We've added a text when a tech is running late. Glad the work held up.",
    }),
    "customer",
  ),
  demoRequest(
    "req-pay",
    demoAction("Codex", "ads", "budget", "money", {
      from: "$40.00",
      amount: "$55.00",
      unit: "a day",
    }),
  ),
];

export function demoBatch(count = 40): ReadonlyArray<ApprovalRequest> {
  return Array.from({ length: count }, (_, index) =>
    demoRequest(
      `req-batch-${index + 1}`,
      demoAction(`Reply desk ${Math.floor(index / 5) + 1}`, "review", "reply", "people", {
        body: `Draft reply ${index + 1}: Thanks for taking the time to tell us. We have shared this with the team.`,
      }),
      "customer",
    ),
  );
}

const SCRIPT_HOST_PATTERN = /^(\*\.)?[A-Za-z0-9.:[\]_-]+$/;
const MAX_SCRIPT_HOSTS = 200;

export interface ScriptHostsDraft {
  readonly hosts: ReadonlyArray<string>;
  readonly invalid: ReadonlyArray<string>;
}

/** Reads the "Scripts allowed" text: one host per line (commas and spaces also separate), `*.` for subdomains. */
export function parseScriptHosts(text: string): ScriptHostsDraft {
  const seen = new Set<string>();
  const hosts: Array<string> = [];
  const invalid: Array<string> = [];
  for (const raw of text.split(/[\s,]+/)) {
    const entry = raw.trim();
    if (entry === "") continue;
    const host = entry.toLowerCase();
    if (!SCRIPT_HOST_PATTERN.test(host) || host.length > 253) invalid.push(entry);
    else if (!seen.has(host)) {
      seen.add(host);
      hosts.push(host);
    }
  }
  if (hosts.length > MAX_SCRIPT_HOSTS) {
    invalid.push(...hosts.splice(MAX_SCRIPT_HOSTS));
  }
  return { hosts, invalid };
}
