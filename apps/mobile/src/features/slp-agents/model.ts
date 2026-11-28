/**
 * The phone's view of the human-input inbox. One card per ask kind,
 * one list per run, and a receipt for every answer.
 */
import type { HumanAsk, HumanAskKind, HumanBatchRow, HumanPhoneRun } from "@t3tools/contracts";

export type HumanDeviceKind = "browser" | "t3" | "phone";

export interface HumanPendingAsk {
  readonly ask: HumanAsk;
  readonly device: HumanDeviceKind;
  readonly escalated: boolean;
  readonly escalatesAt: string;
  readonly expiresAt: string;
  readonly threadId: string | null;
  readonly runId: string | null;
}

export interface HumanReceipt {
  readonly ask: HumanAsk;
  readonly status: "answered" | "timed_out" | "stopped";
  readonly answeredAt: string | null;
  readonly answer: {
    readonly answeredOn: string;
    readonly value: unknown;
    readonly remember: string;
  } | null;
}

export interface HumanPresence {
  readonly device: HumanDeviceKind;
  readonly lastInputAt: number;
}

export const DEVICE_LABEL: Record<HumanDeviceKind, string> = {
  browser: "Browser",
  t3: "T3 window",
  phone: "Phone",
};

export const KIND_LABEL: Record<HumanAskKind["_tag"], string> = {
  Confirm: "Confirm",
  Choice: "Pick one",
  Text: "Type an answer",
  Number: "Type a number",
  PickTab: "Pick a tab",
  PickElement: "Pick an element",
  PickFile: "Pick a file",
  Form: "Fill the form",
  ApproveBatch: "Approve a batch",
  Review: "Review",
};

/** What the ask answers with if nobody answers it. */
export function fallbackLabel(ask: HumanAsk): string {
  switch (ask.kind._tag) {
    case "Confirm":
      return ask.default === true ? "Yes" : "No";
    case "Choice": {
      const option = ask.kind.options.find((entry) => entry.id === ask.default);
      return option === undefined ? "The first option" : option.label;
    }
    case "Text":
      return typeof ask.default === "string" && ask.default !== ""
        ? ask.default
        : "an empty answer";
    case "Number":
      return String(ask.default ?? 0);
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
}

/** The runs the phone shows, newest question first. */
export interface HumanRun {
  readonly runId: string;
  readonly agent: string;
  readonly asks: ReadonlyArray<HumanPendingAsk>;
  readonly tabId: string | null;
  readonly threadId: string | null;
}

export function groupByRun(asks: ReadonlyArray<HumanPendingAsk>): ReadonlyArray<HumanRun> {
  const runs = new Map<string, { runId: string; agent: string; asks: HumanPendingAsk[] }>();
  for (const pending of asks) {
    const key = pending.runId ?? pending.ask.id;
    const existing = runs.get(key);
    if (existing === undefined) {
      runs.set(key, {
        runId: key,
        agent: pending.ask.agent.replace(/^thread:/, "").replace(/^guest:/, ""),
        asks: [pending],
      });
      continue;
    }
    existing.asks.push(pending);
  }
  return [...runs.values()].map((run) => {
    const live = run.asks.find((pending) => pending.ask.tabId !== null);
    return {
      runId: run.runId,
      agent: run.agent,
      asks: run.asks,
      tabId: live?.ask.tabId ?? null,
      threadId: run.asks.find((pending) => pending.threadId !== null)?.threadId ?? null,
    };
  });
}

export type BatchVerdict = "approve" | "edit" | "skip";

export interface BatchRowState {
  readonly row: HumanBatchRow;
  readonly verdict: BatchVerdict;
  readonly edited: string | null;
}

export function initialBatchRows(kind: HumanAskKind): ReadonlyArray<BatchRowState> {
  if (kind._tag !== "ApproveBatch") return [];
  return kind.rows.map((row) => ({ row, verdict: "approve", edited: null }));
}

export function setBatchVerdict(
  rows: ReadonlyArray<BatchRowState>,
  rowId: string,
  verdict: BatchVerdict,
  edited?: string | null,
): ReadonlyArray<BatchRowState> {
  return rows.map((entry) =>
    entry.row.id === rowId
      ? { ...entry, verdict, edited: verdict === "edit" ? (edited ?? entry.edited) : null }
      : entry,
  );
}

export function setAllBatchVerdicts(
  rows: ReadonlyArray<BatchRowState>,
  verdict: BatchVerdict,
): ReadonlyArray<BatchRowState> {
  return rows.map((entry) => ({ ...entry, verdict, edited: null }));
}

export function approvedCount(rows: ReadonlyArray<BatchRowState>): number {
  return rows.filter((entry) => entry.verdict !== "skip").length;
}

/** One candidate the picker shows, from the ask's `picks`. */
export interface HumanPick {
  readonly id: string;
  readonly label: string;
  readonly detail: string | null;
}

export function picksOf(ask: HumanAsk): ReadonlyArray<HumanPick> {
  return (ask.picks ?? []).map((entry) => ({
    id: entry.id,
    label: entry.label,
    detail: entry.detail ?? null,
  }));
}

/** Seconds until the phone takes the ask. */
export function secondsUntilPhone(pending: HumanPendingAsk, nowMs: number): number {
  return Math.max(0, Math.round((Date.parse(pending.escalatesAt) - nowMs) / 1000));
}

/** Seconds until the ask answers itself. */
export function secondsUntilTimeout(pending: HumanPendingAsk, nowMs: number): number {
  return Math.max(0, Math.round((Date.parse(pending.expiresAt) - nowMs) / 1000));
}

export function numberAnswer(text: string): number | string | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  if (/^0[0-9]+$/.test(trimmed) || /^[0-9]{16,}$/.test(trimmed)) return trimmed;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

export interface FormField {
  readonly name: string;
  readonly title: string;
  readonly type: string;
  readonly required: boolean;
}

export function formFields(schema: unknown): ReadonlyArray<FormField> {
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
}

export function formReady(
  fields: ReadonlyArray<FormField>,
  values: Readonly<Record<string, string>>,
): boolean {
  return fields.every((field) => !field.required || (values[field.name] ?? "").trim() !== "");
}

export function formAnswer(
  fields: ReadonlyArray<FormField>,
  values: Readonly<Record<string, string>>,
): Record<string, string | number> {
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
}

export interface AskDraft {
  readonly selected: ReadonlyArray<string>;
  readonly text: string;
  readonly number: string;
  readonly path: string;
  readonly note: string;
  readonly form: Readonly<Record<string, string>>;
}

export const EMPTY_DRAFT: AskDraft = {
  selected: [],
  text: "",
  number: "",
  path: "",
  note: "",
  form: {},
};

export function answerFor(kind: HumanAskKind, draft: AskDraft): unknown {
  switch (kind._tag) {
    case "Confirm":
      return true;
    case "Choice":
      return kind.multiple ? draft.selected : (draft.selected[0] ?? null);
    case "PickTab":
    case "PickElement":
    case "PickFile":
      return draft.path.trim() !== "" ? draft.path.trim() : (draft.selected[0] ?? null);
    case "Text":
      return draft.text;
    case "Number":
      return numberAnswer(draft.number);
    case "Form":
      return formAnswer(formFields(kind.schema), draft.form);
    case "Review":
      return draft.note.trim() === "" ? "approved" : `changes: ${draft.note.trim()}`;
    default:
      return null;
  }
}

export function answerReady(kind: HumanAskKind, draft: AskDraft): boolean {
  switch (kind._tag) {
    case "Choice":
      return draft.selected.length > 0;
    case "PickTab":
    case "PickElement":
    case "PickFile":
      return draft.selected.length > 0 || draft.path.trim() !== "";
    case "Text":
      return draft.text.trim() !== "";
    case "Number":
      return numberAnswer(draft.number) !== null;
    case "Form":
      return formReady(formFields(kind.schema), draft.form);
    default:
      return true;
  }
}

export type PhoneRun = HumanPhoneRun;
