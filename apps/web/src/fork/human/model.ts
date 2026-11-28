/**
 * The human-input inbox. One card per ask kind, one sheet for every
 * agent's question, grouped by run.
 */
import type { HumanAsk, HumanAskKind, HumanBatchRow, JsonValue } from "@t3tools/contracts";

export type HumanDeviceKind = "browser" | "t3" | "phone";

export const DEVICE_LABEL: Record<HumanDeviceKind, string> = {
  browser: "Browser",
  t3: "T3 window",
  phone: "Phone",
};

/** One candidate the picker shows: a tab, an element or a file. */
export interface HumanPick {
  readonly id: string;
  readonly label: string;
  readonly detail: string | null;
}

/** A candidate list the agent attached to a pick ask. */
export interface HumanPicks {
  readonly tabs?: ReadonlyArray<HumanPick>;
  readonly elements?: ReadonlyArray<HumanPick>;
  readonly files?: ReadonlyArray<HumanPick>;
}

/** What the server sends for every waiting ask. */
export interface HumanPendingAsk {
  readonly ask: HumanAsk;
  readonly device: HumanDeviceKind;
  readonly escalated: boolean;
  readonly escalatesAt: string;
  readonly expiresAt: string;
  readonly threadId: string | null;
  readonly runId: string | null;
}

export interface HumanCard {
  readonly id: string;
  readonly serial: string;
  readonly question: string;
  readonly agent: string;
  readonly site: string;
  readonly kind: HumanAskKind;
  /** Candidates for the pick kinds. Empty when the agent attached none. */
  readonly picks: ReadonlyArray<HumanPick>;
  /** What the ask answers with if nobody answers it. */
  readonly fallback: string;
  readonly timeoutMs: number;
  readonly urgency: HumanAsk["urgency"];
  readonly device: HumanDeviceKind;
  readonly escalated: boolean;
  readonly escalatesAt: number;
  readonly expiresAt: number;
  readonly askedAt: number;
  readonly runId: string | null;
  readonly threadId: string | null;
  readonly ask: HumanAsk;
}

const serialFor = (id: string) => {
  let value = 0;
  for (const character of id) value = (value * 31 + character.charCodeAt(0)) % 900000;
  return `No. ${String(100000 + value).padStart(6, "0")}`;
};

const agentName = (agent: string) => agent.replace(/^thread:/, "").replace(/^guest:/, "");

/** The site the ask came from, without the scheme. */
const siteOf = (ask: HumanAsk): string => {
  if (ask.origin !== null && ask.origin !== undefined)
    return ask.origin.replace(/^https?:\/\//, "");
  return "This device";
};

/** Picks the agent attached to the ask. */
export const picksOf = (ask: HumanAsk): ReadonlyArray<HumanPick> =>
  (ask.picks ?? []).map((entry) => ({
    id: entry.id,
    label: entry.label,
    detail: entry.detail ?? null,
  }));

/** What the ask falls back to when nobody answers it. */
export const fallbackLabel = (ask: HumanAsk): string => {
  const value = ask.default;
  switch (ask.kind._tag) {
    case "Confirm":
      return value === true ? "Yes" : "No";
    case "Choice": {
      const option = ask.kind.options.find((entry) => entry.id === value);
      return option === undefined ? "The first option" : option.label;
    }
    case "Text":
      return typeof value === "string" && value !== "" ? `"${value}"` : "an empty answer";
    case "Number":
      return String(value ?? 0);
    case "ApproveBatch":
      return "Skip every row";
    case "PickTab":
    case "PickElement":
    case "PickFile":
      return "Nothing picked";
    case "Review":
      return "No review note";
    default:
      return "The empty form";
  }
};

export function humanCard(pending: HumanPendingAsk): HumanCard {
  const ask = pending.ask;
  return {
    id: ask.id,
    serial: serialFor(ask.id),
    question: ask.question,
    agent: agentName(ask.agent),
    site: siteOf(ask),
    kind: ask.kind,
    picks: picksOf(ask),
    fallback: fallbackLabel(ask),
    timeoutMs: ask.timeoutMs,
    urgency: ask.urgency,
    device: pending.device,
    escalated: pending.escalated,
    escalatesAt: Date.parse(pending.escalatesAt),
    expiresAt: Date.parse(pending.expiresAt),
    askedAt: Date.parse(ask.askedAt),
    runId: pending.runId,
    threadId: pending.threadId,
    ask,
  };
}

export interface RunGroup {
  readonly key: string;
  readonly runId: string | null;
  readonly threadId: string | null;
  readonly agent: string;
  readonly cards: ReadonlyArray<HumanCard>;
}

/** The cards grouped by run so an agent's questions sit together. */
export function groupByRun(cards: ReadonlyArray<HumanCard>): ReadonlyArray<RunGroup> {
  const groups = new Map<
    string,
    {
      readonly key: string;
      readonly runId: string | null;
      readonly threadId: string | null;
      readonly agent: string;
      readonly cards: HumanCard[];
    }
  >();
  for (const card of cards) {
    const key = card.runId ?? card.threadId ?? card.id;
    const existing = groups.get(key);
    if (existing === undefined) {
      groups.set(key, {
        key,
        runId: card.runId,
        threadId: card.threadId,
        agent: card.agent,
        cards: [card],
      });
      continue;
    }
    existing.cards.push(card);
  }
  return [...groups.values()];
}

/**
 * A number answer. Codes keep their leading zeros and very long digit strings keep every digit,
 * so those two travel as text; everything else is a number.
 */
export const numberAnswer = (text: string): number | string | null => {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  if (/^0[0-9]+$/.test(trimmed) || /^[0-9]{16,}$/.test(trimmed)) return trimmed;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
};

export interface FormField {
  readonly name: string;
  readonly title: string;
  readonly type: string;
  readonly required: boolean;
}

/** The fields of a flat JSON Schema object, in the order the schema lists them. */
export const formFields = (schema: unknown): ReadonlyArray<FormField> => {
  if (typeof schema !== "object" || schema === null) return [];
  const properties = (schema as { readonly properties?: unknown }).properties;
  if (typeof properties !== "object" || properties === null) return [];
  const requiredList = (schema as { readonly required?: unknown }).required;
  const required = new Set(
    Array.isArray(requiredList)
      ? requiredList.filter((entry): entry is string => typeof entry === "string")
      : [],
  );
  return Object.entries(properties as Record<string, unknown>).map(([name, value]) => {
    const field = (typeof value === "object" && value !== null ? value : {}) as {
      readonly title?: unknown;
      readonly type?: unknown;
    };
    return {
      name,
      title: typeof field.title === "string" ? field.title : name,
      type: typeof field.type === "string" ? field.type : "string",
      required: required.has(name),
    };
  });
};

export const formReady = (
  fields: ReadonlyArray<FormField>,
  values: Readonly<Record<string, string>>,
): boolean => fields.every((field) => !field.required || (values[field.name] ?? "").trim() !== "");

/** The form answer: typed values for number and integer fields, text for the rest, blanks left out. */
export const formAnswer = (
  fields: ReadonlyArray<FormField>,
  values: Readonly<Record<string, string>>,
): Record<string, string | number> => {
  const answer: Record<string, string | number> = {};
  for (const field of fields) {
    const text = (values[field.name] ?? "").trim();
    if (text === "") continue;
    const parsed = Number(text);
    answer[field.name] =
      (field.type === "number" || field.type === "integer") && Number.isFinite(parsed)
        ? parsed
        : text;
  }
  return answer;
};

/** Rows of a batch ask, with the verdict each row will carry. */
export interface BatchRowState {
  readonly row: HumanBatchRow;
  readonly verdict: "approve" | "edit" | "skip";
  readonly edited: string | null;
}

export const initialBatchRows = (kind: HumanAskKind): ReadonlyArray<BatchRowState> => {
  if (kind._tag !== "ApproveBatch") return [];
  return kind.rows.map((row) => ({ row, verdict: "approve", edited: null }));
};

export const RISK_LABEL: Record<string, string> = {
  read: "Reads only",
  navigate: "Moves around",
  input: "Types",
  submit: "Submits a form",
  people: "Reaches a person",
  money: "Spends money",
  publish: "Publishes",
  account: "Account change",
  destructive: "Deletes",
};

const demoAsk = (
  id: string,
  question: string,
  kind: HumanAskKind,
  agent: string,
  options: {
    readonly default?: JsonValue;
    readonly timeoutMs?: number;
    readonly urgency?: HumanAsk["urgency"];
    readonly origin?: string | null;
    readonly picks?: ReadonlyArray<HumanPick>;
  } = {},
): HumanAsk => ({
  id: id as never,
  runId: "run-demo" as never,
  agent: `thread:${agent}` as never,
  question,
  kind,
  default: options.default ?? null,
  timeoutMs: options.timeoutMs ?? 120_000,
  urgency: options.urgency ?? "normal",
  origin: options.origin === undefined ? "https://harborlineelectric.com" : options.origin,
  tabId: "tab-demo" as never,
  askedAt: new Date(Date.now() - 5_000).toISOString() as never,
  ...(options.picks === undefined
    ? {}
    : {
        picks: options.picks.map(({ id, label, detail }) => ({
          id,
          label,
          ...(detail === null ? {} : { detail }),
        })),
      }),
});

const demoPending = (ask: HumanAsk, over: Partial<HumanPendingAsk> = {}): HumanPendingAsk => ({
  ask,
  device: "browser",
  escalated: false,
  escalatesAt: new Date(Date.parse(ask.askedAt) + 60_000).toISOString(),
  expiresAt: new Date(Date.parse(ask.askedAt) + ask.timeoutMs).toISOString(),
  threadId: "thread-demo",
  runId: "run-demo",
  ...over,
});

/** One demo ask per kind, so the sheet can be checked against the whole list. */
export const DEMO_ASKS: ReadonlyArray<HumanPendingAsk> = [
  demoPending(
    demoAsk(
      "ask-confirm",
      "Send the Kincaid invoice for the panel upgrade?",
      { _tag: "Confirm" },
      "Keystone Assistant",
      { default: false },
    ),
  ),
  demoPending(
    demoAsk(
      "ask-choice",
      "Which price book should the quote use?",
      {
        _tag: "Choice",
        options: [
          { id: "residential", label: "Residential 2026" },
          { id: "commercial", label: "Commercial 2026" },
          { id: "service-plan", label: "Service plan rates" },
        ],
        multiple: false,
      },
      "Keystone Assistant",
      { default: "residential" },
    ),
  ),
  demoPending(
    demoAsk(
      "ask-text",
      "What should the review reply say?",
      { _tag: "Text", multiline: true },
      "Claude Code on Lewis",
      { default: "" },
    ),
  ),
  demoPending(
    demoAsk(
      "ask-number",
      "How many hours should I bill for the callback?",
      { _tag: "Number", min: 0, max: 8 },
      "Keystone Assistant",
      { default: 1 },
    ),
  ),
  demoPending(
    demoAsk(
      "ask-pick-tab",
      "Which tab holds the signed change order?",
      { _tag: "PickTab" },
      "Keystone Assistant",
      {
        default: null,
        picks: [
          {
            id: "tab-1",
            label: "Change order, signed",
            detail: "harborlineelectric.com/documents",
          },
          { id: "tab-2", label: "Panel upgrade quote", detail: "harborlineelectric.com/quotes" },
          { id: "tab-3", label: "Invoice 2291", detail: "app.towbook.com/invoices" },
        ],
      },
    ),
  ),
  demoPending(
    demoAsk(
      "ask-pick-element",
      "Which address block is wrong?",
      { _tag: "PickElement", tabId: "tab-2" as never },
      "Keystone Assistant",
      {
        default: null,
        picks: [
          { id: "el-1", label: "Service address, h2", detail: "h2.address-block" },
          {
            id: "el-2",
            label: "Mailing address, section 3",
            detail: "section[data-address='mailing']",
          },
        ],
      },
    ),
  ),
  demoPending(
    demoAsk(
      "ask-pick-file",
      "Which photo should go on the job report?",
      { _tag: "PickFile", extensions: ["jpg", "png"] },
      "Keystone Assistant",
      {
        default: null,
        picks: [
          { id: "file-1", label: "panel-before.jpg", detail: "2.1 MB, taken today" },
          { id: "file-2", label: "panel-after.png", detail: "1.4 MB, taken today" },
        ],
      },
    ),
  ),
  demoPending(
    demoAsk(
      "ask-form",
      "Fill in the job details for the change order?",
      {
        _tag: "Form",
        schema: {
          type: "object",
          properties: {
            jobNumber: { type: "string", title: "Job number" },
            scheduledFor: { type: "string", title: "Scheduled for" },
            technician: { type: "string", title: "Technician" },
          },
          required: ["jobNumber"],
        },
      },
      "Claude Code on Lewis",
      { default: {} },
    ),
  ),
  demoPending(
    demoAsk(
      "ask-review",
      "Check the reply to Anh before it goes out.",
      {
        _tag: "Review",
        view: "diff",
        content: {
          before: "Thanks for your review.",
          after: "Thanks for your review. We have added a text when a tech runs late.",
        },
      },
      "Keystone Assistant",
      { default: null },
    ),
  ),
  demoPending(
    demoAsk(
      "ask-batch",
      "Send these 40 replies?",
      {
        _tag: "ApproveBatch",
        rows: demoBatchRows(40),
      },
      "Keystone Assistant",
      { default: "skip" },
    ),
  ),
];

/** Forty rows for the batch sheet, the same list the review desk works through. */
function demoBatchRows(count: number): ReadonlyArray<HumanBatchRow> {
  return Array.from({ length: count }, (_, index) => ({
    id: `row-${index + 1}`,
    title: `Reply to client ${index + 1}`,
    preview: `Thanks for the update. The tech is booked for ${9 + (index % 8)}:30 next week.`,
    risk: "people" as const,
  }));
}
