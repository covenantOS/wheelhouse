import type { HumanAsk, HumanAskKind } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

import { AgentAskCard } from "./AgentAskCard";
import type { HumanPendingAsk } from "./model";

type Children = { children?: ReactNode };

vi.mock("react-native", () => ({
  View: ({ children }: Children) => <div>{children}</div>,
  Pressable: ({ children }: Children) => <div>{children}</div>,
  TextInput: () => <input />,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: Children) => <span>{children}</span>,
  AppTextInput: () => <input />,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label }: { readonly label: string }) => <button type="button">{label}</button>,
}));

const nowMs = 1_800_000_000_000;

const pending = (kind: HumanAskKind, id: string): HumanPendingAsk => ({
  ask: {
    id: id as never,
    runId: "run-1" as never,
    agent: "thread:Hermes" as never,
    question: "Which price book should the quote use?",
    kind,
    default: null,
    timeoutMs: 120_000,
    urgency: "normal",
    origin: "https://harborlineelectric.com" as never,
    tabId: "tab-1" as never,
    askedAt: new Date(nowMs - 5_000).toISOString() as never,
  },
  device: "browser",
  escalated: false,
  escalatesAt: new Date(nowMs + 55_000).toISOString(),
  expiresAt: new Date(nowMs + 115_000).toISOString(),
  threadId: "thread-1",
  runId: "run-1",
});

const kinds: ReadonlyArray<[string, HumanAskKind]> = [
  ["Confirm", { _tag: "Confirm" }],
  [
    "Choice",
    {
      _tag: "Choice",
      options: [
        { id: "a", label: "Residential 2026" },
        { id: "b", label: "Commercial 2026" },
      ],
      multiple: false,
    },
  ],
  ["Text", { _tag: "Text", multiline: true }],
  ["Number", { _tag: "Number", min: 0, max: 8 }],
  ["PickTab", { _tag: "PickTab" }],
  ["PickElement", { _tag: "PickElement", tabId: "tab-1" as never }],
  ["PickFile", { _tag: "PickFile", extensions: ["jpg"] }],
  [
    "Form",
    {
      _tag: "Form",
      schema: {
        type: "object",
        properties: { jobNumber: { type: "string", title: "Job number" } },
        required: ["jobNumber"],
      },
    },
  ],
  [
    "ApproveBatch",
    {
      _tag: "ApproveBatch",
      rows: Array.from({ length: 40 }, (_, index) => ({
        id: `row-${index + 1}`,
        title: `Reply to client ${index + 1}`,
        preview: "Thanks for the update.",
        risk: "people" as const,
      })),
    },
  ],
  [
    "Review",
    {
      _tag: "Review",
      view: "diff",
      content: { before: "Before", after: "After" },
    },
  ],
];

it.each(kinds.map(([tag, kind]) => [tag, kind] as const))("renders the %s kind", (tag, kind) => {
  const markup = renderToStaticMarkup(
    <AgentAskCard pending={pending(kind, `ask-${tag}`)} nowMs={nowMs} onAnswer={() => undefined} />,
  );
  expect(markup).toContain("Which price book should the quote use?");
  expect(markup).toContain("Hermes");
  expect(markup).toContain("Auto-answer:");
  expect(markup).toContain("Phone in ");
});

it("counts the batch rows and offers the send button", () => {
  const kind = kinds.find(([tag]) => tag === "ApproveBatch")?.[1];
  const markup = renderToStaticMarkup(
    <AgentAskCard pending={pending(kind!, "ask-batch")} nowMs={nowMs} onAnswer={() => undefined} />,
  );
  expect(markup).toContain("40 rows");
  expect(markup).toContain("Send 40 of 40");
  expect(markup).toContain("Reply to client 40");
});

it("shows the fallback and the remember choices", () => {
  const ask = {
    ...pending({ _tag: "Confirm" }, "ask-1").ask,
    default: true,
  } as HumanAsk;
  const markup = renderToStaticMarkup(
    <AgentAskCard
      pending={{ ...pending({ _tag: "Confirm" }, "ask-1"), ask }}
      nowMs={nowMs}
      onAnswer={() => undefined}
    />,
  );
  expect(markup).toContain("Auto-answer: Yes");
  expect(markup).toContain("Always for this site");
  expect(markup).toContain("Always for this agent");
});
