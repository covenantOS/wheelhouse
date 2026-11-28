import type { ApprovalRequest } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { approvalCard } from "./model";

const dialog =
  "Confirm payment\nPay to: Acme Supply\nInvoice # INV-1001\nTotal: USD 9,999.00\nProceed\nCancel";

const nativePayment = {
  id: "approval-1",
  action: {
    stepId: "step-1",
    runId: null,
    agent: "thread:bookkeeper",
    toolName: "native",
    operation: "press",
    target: { _tag: "Native", app: "QBW32.EXE" },
    risk: "money",
    reversibility: "irreversible",
    argsRedacted: {
      ref: "e12",
      transaction: {
        hash: "fnv1a64:0011",
        amounts: ["USD 9999.00"],
        payee: "Acme Supply",
        orderId: "INV-1001",
        locale: "en-US",
        raw: dialog,
      },
    },
    preview: null,
    declaredOrigins: [],
    requestedAt: "2026-11-17T19:00:00.000Z",
  },
  recipient: null,
  offeredWindows: [],
  requestedAt: "2026-11-17T19:00:00.000Z",
  expiresAt: "2026-11-17T19:05:00.000Z",
} as unknown as ApprovalRequest;

describe("approvalCard for a native payment", () => {
  it("shows the whole payment dialog and the bound terms", () => {
    const card = approvalCard(nativePayment);
    expect(card.body).toBe(dialog);
    expect(card.amount).toEqual({
      from: null,
      to: "USD 9999.00",
      unit: "to Acme Supply, order INV-1001",
    });
    expect(card.approveAmount).toBe("USD 9999.00");
  });
});

const withPreview = (
  risk: "money" | "people",
  preview: NonNullable<ApprovalRequest["action"]["preview"]>,
): ApprovalRequest =>
  ({
    ...nativePayment,
    id: `approval-${risk}`,
    action: {
      ...nativePayment.action,
      risk,
      toolName: risk === "money" ? "browser_act" : "review",
      operation: risk === "money" ? "click" : "reply",
      target: { _tag: "Tab", tabId: "tab-1", origin: "https://example.com" },
      argsRedacted: {
        amount: 999,
        unit: "EUR",
        body: "Stale arguments must not replace the reviewed preview",
      },
      preview,
    },
  }) as unknown as ApprovalRequest;

describe("approvalCard previews", () => {
  it("uses the reviewed money summary, amount and payee instead of raw arguments", () => {
    const card = approvalCard(
      withPreview("money", {
        summary: 'Click "Pay $42.00" on shop.example.com',
        recipients: [],
        body: null,
        amount: { value: 42, currency: "USD", payee: "Acme Supply" },
        target: null,
      }),
    );

    expect(card.title).toBe('Click "Pay $42.00" on shop.example.com');
    expect(card.amount).toEqual({
      from: null,
      to: "$42.00",
      unit: "USD · to Acme Supply",
    });
    expect(card.approveAmount).toBe("$42.00");
    expect(card.body).toBeNull();
  });

  it("shows the reviewed recipients and message body", () => {
    const card = approvalCard(
      withPreview("people", {
        summary: "Reply to Anh's review",
        recipients: ["Anh N.", "Service team"],
        body: "Thanks for letting us know.",
        amount: null,
        target: null,
      }),
    );

    expect(card.title).toBe("Reply to Anh's review");
    expect(card.recipients).toEqual(["Anh N.", "Service team"]);
    expect(card.body).toBe("Thanks for letting us know.");
    expect(card.amount).toBeNull();
  });

  it("labels a page script without claiming that it deletes data", () => {
    const request = {
      ...nativePayment,
      action: {
        ...nativePayment.action,
        toolName: "browser_script_write",
        operation: "evaluate",
        risk: "destructive",
      },
    } as ApprovalRequest;
    expect(approvalCard(request).riskLabel).toBe("Runs a page script");
  });
  it("keeps the native transaction terms when a preview summary is present", () => {
    const request = {
      ...nativePayment,
      action: {
        ...nativePayment.action,
        preview: {
          summary: "Press Proceed in QuickBooks",
          recipients: [],
          body: null,
          amount: { value: 1, currency: "USD", payee: null },
          target: null,
        },
      },
    } as unknown as ApprovalRequest;
    const card = approvalCard(request);
    expect(card.title).toBe("Press Proceed in QuickBooks");
    expect(card.body).toBe(dialog);
    expect(card.amount?.to).toBe("USD 9999.00");
    expect(card.approveAmount).toBe("USD 9999.00");
  });

  it("falls back to the arguments only when there is no preview", () => {
    const request = {
      ...nativePayment,
      action: {
        ...nativePayment.action,
        agent: "client:agent-dd15b1c2815447c6be7fe24f0aae6f89",
        argsRedacted: { amount: 75, unit: "USD" },
      },
    } as unknown as ApprovalRequest;
    const card = approvalCard(request);
    expect(card.amount).toEqual({ from: null, to: "75", unit: "USD" });
    expect(card.approveAmount).toBe("75 USD");
    expect(card.agent).toBe("Agent dd15b1");
    expect(card.riskLabel).toBe("Spends money");
  });
  it("drops the reason bracket that the page-commit summary carries", () => {
    const card = approvalCard(
      withPreview("money", {
        summary: 'Click "Pay $42.00" on shop.example ("Pay $42.00" spends money)',
        recipients: [],
        body: null,
        amount: { value: 42, currency: "USD", payee: null },
        target: null,
      }),
    );
    expect(card.title).toBe('Click "Pay $42.00" on shop.example');
  });

  it("keeps a bracket in a summary that did not come from a page commit", () => {
    const request = withPreview("people", {
      summary: "Reply to Anh's review (5 stars)",
      recipients: [],
      body: null,
      amount: null,
      target: null,
    });
    expect(approvalCard(request).title).toBe("Reply to Anh's review (5 stars)");
  });

  it("names the agent from the run's display name", () => {
    const request = {
      ...nativePayment,
      action: { ...nativePayment.action, agent: "client:agent-0da944aabbccddeeff" },
    } as unknown as ApprovalRequest;
    const names = new Map([["client:agent-0da944aabbccddeeff", "E2E Agent 2"]]);
    expect(approvalCard(request, names).agent).toBe("E2E Agent 2");
    expect(approvalCard(request).agent).toBe("Agent 0da944");
  });
});
