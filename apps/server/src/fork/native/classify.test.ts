import { expect, it } from "@effect/vitest";

import {
  nativeActRisk,
  nativeToolRisk,
  nativeTransactionTerms,
  nativeWindowTarget,
} from "./classify.ts";

it("reads stay read and everything that touches another app is input", () => {
  for (const tool of [
    "native_windows",
    "native_snapshot",
    "native_screenshot",
    "native_release",
    "vision_marks",
  ])
    expect(nativeToolRisk(tool), tool).toBe("read");
  for (const tool of ["native_act", "native_launch", "vision_act"])
    expect(nativeToolRisk(tool), tool).toBe("input");
});

it("raises a press or click by what the control says it does", () => {
  const cases: Array<[string, string]> = [
    ["Pay Bills", "money"],
    ["Refund", "money"],
    ["Send Invoice", "people"],
    ["Email", "people"],
    ["Delete Line", "destructive"],
    ["Void Check", "destructive"],
    ["Sign out", "account"],
    ["Publish", "publish"],
    ["Save & Close", "submit"],
    ["OK", "submit"],
    ["Amount", "input"],
    ["Item Description", "input"],
  ];
  for (const [name, risk] of cases) {
    expect(nativeActRisk("press", name), name).toBe(risk);
    expect(nativeActRisk("click", name), name).toBe(risk);
  }
});

it("fails closed for ambiguous activations in a payment context", () => {
  const context = {
    app: "Checkout.exe",
    title: "Secure checkout",
    ref: "n3",
    nodes: [
      { ref: "n1", parentRef: null, role: "dialog", name: "Payment" },
      { ref: "n2", parentRef: "n1", role: "text", name: "Order total: $49.00" },
      { ref: "n3", parentRef: "n1", role: "button", name: "Place order" },
    ],
  };
  expect(nativeActRisk("press", "Place order", context)).toBe("money");
  expect(
    nativeActRisk("click", "Continue", {
      ...context,
      ref: "n3",
      nodes: context.nodes.map((node) =>
        node.ref === "n3" ? { ...node, name: "Continue" } : node,
      ),
    }),
  ).toBe("money");
  expect(
    nativeActRisk("press", "Continue", {
      ...context,
      app: "Notepad",
      title: "Notes",
      nodes: [{ ref: "n3", parentRef: null, role: "button", name: "Continue" }],
    }),
  ).toBe("input");
});

it("requires terms for generic commits on a transaction surface", () => {
  for (const [title, name] of [
    ["Confirm Payment", "OK"],
    ["Confirm Payment", "Yes"],
    ["Write Checks", "Save & Close"],
    ["Receive Payments", "Done"],
    ["Confirm payment", "Proceed"],
    ["Confirm payment", "Got it"],
    ["Confirm payment", ""],
  ] as const) {
    expect(
      nativeActRisk("press", name, {
        app: "QuickBooks.exe",
        title,
        ref: "n2",
        nodes: [
          { ref: "n1", parentRef: null, role: "dialog", name: title },
          { ref: "n2", parentRef: "n1", role: "button", name },
        ],
      }),
      name,
    ).toBe("money");
  }
});

it("uses explicit money names before roles and treats empty names as unknown commit names", () => {
  const context = {
    app: "Checkout.exe",
    title: "Confirm Payment",
    ref: "n2",
    nodes: [
      { ref: "n1", parentRef: null, role: "dialog", name: "Payment" },
      { ref: "n2", parentRef: "n1", role: "button", name: "" },
      { ref: "n3", parentRef: "n1", role: "listitem", name: "Pay Bills" },
    ],
  };
  expect(nativeActRisk("press", "", context)).toBe("money");
  expect(nativeActRisk("press", null, context)).toBe("money");
  expect(nativeActRisk("press", "Pay Bills", { ...context, ref: "n3" })).toBe("money");
});

it("normalizes amount, payee and order identity for the approval preview", () => {
  expect(
    nativeTransactionTerms({
      app: "Checkout.exe",
      title: "Secure checkout",
      ref: "n4",
      textByRef: {
        n0: "Confirm payment\nPay to:  Acme   Supply \nOrder #PO-1042\nOrder total: $049.00\nAmount due: USD 2.40\nPlace order",
      },
      nodes: [
        { ref: "n0", parentRef: null, role: "dialog", name: "Confirm payment" },
        { ref: "n1", parentRef: "n0", role: "text", name: "Pay to:  Acme   Supply " },
        { ref: "n2", parentRef: "n0", role: "text", name: "Order #PO-1042" },
        { ref: "n3", parentRef: "n0", role: "text", name: "Order total: $049.00" },
        { ref: "n5", parentRef: "n0", role: "text", name: "Amount due: USD 2.40" },
        { ref: "n4", parentRef: "n0", role: "button", name: "Place order" },
      ],
    }),
  ).toMatchObject({
    amounts: ["order total=ambiguous($) 49", "amount due=USD 2.4"],
    payee: "acme supply",
    orderId: "PO-1042",
    locale: "en-US",
  });
});

it("binds readable partial terms and raw text from the committing dialog", () => {
  const terms = nativeTransactionTerms({
    app: "QuickBooks.exe",
    title: "Confirm Payment",
    ref: "n6",
    textByRef: { n3: "Confirm Payment\nPay to: Acme Supply\nTotal\n$9,999.00\nYes" },
    nodes: [
      { ref: "n1", parentRef: null, role: "window", name: "QuickBooks" },
      { ref: "n2", parentRef: "n1", role: "text", name: "Amount: $49.00" },
      { ref: "n3", parentRef: "n1", role: "dialog", name: "Confirm Payment" },
      { ref: "n4", parentRef: "n3", role: "text", name: "Pay to: Acme Supply" },
      { ref: "n5", parentRef: "n3", role: "text", name: "Total", value: "$9,999.00" },
      { ref: "n6", parentRef: "n3", role: "button", name: "Yes" },
    ],
  });
  expect(terms).toMatchObject({
    payee: "acme supply",
    orderId: null,
    amounts: [expect.any(String)],
  });
  expect(terms?.raw).toContain("$9,999.00");
  expect(terms?.raw).not.toContain("$49.00");
  expect(nativeTransactionTerms({ app: "A", title: "Payment", ref: "n6", nodes: [] })).toBeNull();
  expect(
    nativeTransactionTerms({
      app: "A",
      title: "Payment",
      ref: "n2",
      textByRef: { n0: "Confirm Payment\nAnnual subscription renewal\nOK" },
      nodes: [
        { ref: "n0", parentRef: null, role: "dialog", name: "Confirm Payment" },
        { ref: "n1", parentRef: "n0", role: "text", name: "Annual subscription renewal" },
        { ref: "n2", parentRef: "n0", role: "button", name: "OK" },
      ],
    }),
  ).toMatchObject({
    amounts: [],
    payee: null,
    orderId: null,
    raw: expect.stringContaining("Annual"),
  });
});

it("keeps cancellation and bookkeeping navigation outside payment approval", () => {
  const context = {
    app: "QBW32.EXE",
    title: "QuickBooks - Invoice 1042",
    nodes: [
      { ref: "n1", parentRef: null, role: "window", name: "Invoice 1042" },
      { ref: "n2", parentRef: "n1", role: "button", name: "Cancel" },
      { ref: "n3", parentRef: "n1", role: "listitem", name: "Customers" },
    ],
  };
  expect(nativeActRisk("press", "Cancel", { ...context, ref: "n2" })).toBe("input");
  expect(nativeActRisk("click", "Customers", { ...context, ref: "n3" })).toBe("input");
});

it("only press and click commit; typing and setting a value stay input whatever the name", () => {
  for (const action of ["setValue", "typeText", "toggle", "expand", "select", "focus"] as const)
    expect(nativeActRisk(action, "Pay Now"), action).toBe("input");
  expect(nativeActRisk("press", null)).toBe("input");
});

it("targets a native window by its ref and app", () => {
  expect(nativeWindowTarget("win:1:a", "Notepad")).toEqual({
    _tag: "NativeWindow",
    window: "win:1:a",
    app: "Notepad",
  });
});

it("binds the whole dialog, parses split label and value siblings, and refuses unreadable text", () => {
  const nodes = [
    { ref: "n1", parentRef: null, role: "dialog", name: "Confirm Payment" },
    { ref: "n2", parentRef: "n1", role: "text", name: "Total" },
    { ref: "n3", parentRef: "n1", role: "text", name: "USD 49" },
    { ref: "n4", parentRef: "n1", role: "group", name: "Actions" },
    { ref: "n5", parentRef: "n4", role: "button", name: "OK" },
  ];
  const long = `Notice ${"detail ".repeat(1_500)}tail-marker`;
  const text = `Confirm Payment\n${long}\nTotal\nUSD 49\nActions\nOK`;
  const terms = nativeTransactionTerms({
    app: "A",
    title: "Payment",
    ref: "n5",
    textByRef: { n1: text },
    nodes,
  });
  expect(terms?.amounts).toEqual(["total=USD 49"]);
  expect(terms?.raw).toBe(text);
  expect(terms?.hash).toMatch(/^fnv1a64:[0-9a-f]{16}$/);
  const changed = nativeTransactionTerms({
    app: "A",
    title: "Payment",
    ref: "n5",
    textByRef: { n1: text.replace("USD 49", "USD 9999") },
    nodes,
  });
  expect(changed?.hash).not.toBe(terms?.hash);
  expect(nativeTransactionTerms({ app: "A", title: "Payment", ref: "n5", nodes })).toBeNull();
});
