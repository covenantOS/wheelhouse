import type { NativeActResult, NativeBounds, NativeLaunchEntry } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import type { AxNode, RawWindow, WorkerCommand, WorkerDriver, WorkerEvent } from "./types.ts";
import { OVERLAY_TITLE_RING, windowRefOf } from "./types.ts";
import { flattenTree } from "./flattenTree.ts";
import { transactionTerms } from "./transactionContext.ts";
import { createWorkerCore } from "./workerCore.ts";

const OWN_PID = 4242;

const WIN: RawWindow = {
  id: "h1",
  pid: 100,
  app: "notepad",
  title: "Untitled - Notepad",
  bounds: { x: 0, y: 0, width: 400, height: 300 },
  elevated: false,
};
const REF = windowRefOf(WIN);

const TREE: AxNode = {
  role: "window",
  name: "Untitled",
  states: [],
  children: [
    {
      role: "button",
      name: "Save",
      states: ["enabled"],
      bounds: { x: 10, y: 10, width: 50, height: 20 },
    },
    {
      role: "edit",
      name: "Text",
      value: "hello",
      states: ["editable"],
      bounds: { x: 10, y: 40, width: 200, height: 20 },
    },
    {
      role: "unknown",
      name: "",
      states: [],
      children: [
        {
          role: "button",
          name: "Deep",
          states: [],
          bounds: { x: 10, y: 70, width: 30, height: 20 },
        },
      ],
    },
  ],
};

interface FakeDriver extends WorkerDriver {
  readonly calls: Array<{ kind: string; detail: unknown }>;
  windows_: RawWindow[];
  treeThrows: boolean;
  tree_: AxNode;
  tick: number;
  foreground: number | null;
  patternThrows: boolean;
  afterType: ((text: string) => void) | null;
  bumpAfterReads: number;
}

const mkDriver = (windows: RawWindow[]): FakeDriver => {
  const calls: FakeDriver["calls"] = [];
  const driver: FakeDriver = {
    calls,
    windows_: [...windows],
    treeThrows: false,
    tree_: TREE,
    tick: 1000,
    foreground: 100,
    patternThrows: false,
    afterType: null,
    bumpAfterReads: 0,
    platform: "win32",
    windows: async () => [...driver.windows_],
    boundsOf: async (id) => driver.windows_.find((w) => w.id === id)?.bounds ?? null,
    tree: async () => {
      if (driver.treeThrows) throw new Error("no tree");
      return driver.tree_;
    },
    readNode: async (_id, path) => (JSON.stringify(path) === "[1]" ? "hello" : null),
    pattern: async (_id, path, action, value) => {
      if (driver.patternThrows && action === "focus") throw new Error("focus unsupported");
      calls.push({ kind: "pattern", detail: { path, action, value } });
      return "pattern-done";
    },
    activate: async (id) => {
      calls.push({ kind: "activate", detail: id });
    },
    inputClick: async (x, y, dbl) => {
      calls.push({ kind: "click", detail: { x, y, dbl } });
      driver.tick += 1;
    },
    inputType: async (text) => {
      calls.push({ kind: "type", detail: text });
      driver.tick += 1;
      driver.afterType?.(text);
    },
    screenshot: async (rect: NativeBounds) => ({
      width: Math.max(1, Math.round(rect.width)),
      height: Math.max(1, Math.round(rect.height)),
      pixels: new Uint8Array(
        Math.max(1, Math.round(rect.width)) * Math.max(1, Math.round(rect.height)) * 4,
      ),
      origin: { x: rect.x, y: rect.y },
    }),
    launch: async (path) => {
      const w: RawWindow = {
        id: `new-${path}`,
        pid: 500,
        app: path,
        title: path,
        bounds: { x: 0, y: 0, width: 100, height: 100 },
        elevated: false,
      };
      driver.windows_.push(w);
      calls.push({ kind: "launch", detail: path });
      return { pid: 500 };
    },
    foregroundPid: async () => driver.foreground,
    lastInputTick: async () => {
      if (driver.bumpAfterReads > 0 && --driver.bumpAfterReads === 0) driver.tick += 5;
      return driver.tick;
    },
    writePng: async (file) => {
      calls.push({ kind: "png", detail: file });
      return file;
    },
  };
  return driver;
};

const ENTRIES: NativeLaunchEntry[] = [
  { id: "notepad", label: "Notepad", path: "notepad.exe" },
  { id: "qb", label: "QuickBooks Desktop", path: "C:\\QB\\QBW32.EXE" },
] as unknown as NativeLaunchEntry[];

const events: WorkerEvent[] = [];

const mkCore = (driver = mkDriver([WIN]), entries = ENTRIES, locale = "en-US") => {
  events.length = 0;
  let clock = 0;
  return createWorkerCore({
    driver,
    allowlist: { entries: () => entries },
    emit: (event) => events.push(event),
    visionDir: "/tmp/wh-vision-test",
    ownPid: OWN_PID,
    typeChunk: 4,
    launchWaitMs: 50,
    locale: () => locale,
    now: () => (clock += 1),
  });
};

let commandCounter = 0;
const cmd = (payload: WorkerCommand["payload"]): WorkerCommand => ({
  id: `c-${++commandCounter}`,
  payload,
});

const dialogTextHash = (text: string): string => {
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < text.length; index++) {
    hash ^= BigInt(text.charCodeAt(index));
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return `fnv1a64:${hash.toString(16).padStart(16, "0")}`;
};

const CHECKOUT_TEXT =
  "Payment\nPay to: Acme Supply\nOrder #PO-1042\nOrder total: $49.00\nPlace order";

const CHECKOUT_TERMS = {
  hash: dialogTextHash(CHECKOUT_TEXT),
  amounts: ["order total=ambiguous($) 49"],
  payee: "acme supply",
  orderId: "PO-1042",
  locale: "en-US",
  raw: CHECKOUT_TEXT,
};

describe("worker core", () => {
  it("lists windows as NativeWindow refs", async () => {
    const core = mkCore();
    const windows = (await core.handle(cmd({ op: "windows" }))) as Array<{ ref: string }>;
    expect(windows).toEqual([
      expect.objectContaining({ ref: REF, app: "notepad", elevated: false }),
    ]);
  });

  it("snapshots a flattened UIA tree and mints refs", async () => {
    const core = mkCore();
    const snap = (await core.handle(cmd({ op: "snapshot", window: REF }))) as {
      nodes: Array<{ ref: string; parentRef: string | null; role: string; name: string }>;
      generation: number;
    };
    expect(snap.generation).toBe(1);
    expect(snap.nodes.map((n) => n.role)).toEqual(["window", "button", "edit", "button"]);
    expect(snap.nodes[3]).toMatchObject({ role: "button", name: "Deep" });
    expect(snap.nodes[3]!.parentRef).toBe("n1");
  });

  it("runs pattern actions without the input mutex", async () => {
    const driver = mkDriver([WIN]);
    const core = mkCore(driver);
    const snap = (await core.handle(cmd({ op: "snapshot", window: REF }))) as {
      generation: number;
    };
    const result = (await core.handle(
      cmd({
        op: "act",
        input: { window: REF, ref: "n3", action: "setValue", value: "typed" },
        generation: snap.generation,
      }),
    )) as NativeActResult;
    expect(result).toEqual({ _tag: "Done", value: "pattern-done" });
    expect(driver.calls.map((c) => c.kind)).toEqual(["pattern"]);
    expect(driver.calls[0]!.detail).toEqual({ path: [1], action: "setValue", value: "typed" });
  });

  it("activates and sends real input for click through the mutex", async () => {
    const driver = mkDriver([WIN]);
    const core = mkCore(driver);
    const snap = (await core.handle(cmd({ op: "snapshot", window: REF }))) as {
      generation: number;
    };
    const result = (await core.handle(
      cmd({
        op: "act",
        input: { window: REF, ref: "n2", action: "click", value: null },
        generation: snap.generation,
      }),
    )) as NativeActResult;
    expect(result._tag).toBe("Done");
    expect(driver.calls.map((c) => c.kind)).toEqual(["activate", "click"]);
    expect(driver.calls[1]!.detail).toEqual({ x: 35, y: 20, dbl: false });
  });

  it("rechecks transaction context and refuses an activation without its money approval", async () => {
    const checkout = { ...WIN, app: "checkout.exe", title: "Secure checkout" };
    const driver = mkDriver([checkout]);
    driver.tree_ = {
      role: "dialog",
      name: "Payment",
      states: [],
      children: [
        { role: "text", name: "Pay to: Acme Supply", states: [] },
        { role: "text", name: "Order #PO-1042", states: [] },
        { role: "text", name: "Order total: $49.00", states: [] },
        {
          role: "button",
          name: "Place order",
          states: ["enabled"],
          bounds: { x: 10, y: 10, width: 80, height: 20 },
        },
      ],
    };
    const core = mkCore(driver);
    const ref = windowRefOf(checkout);
    const snap = (await core.handle(cmd({ op: "snapshot", window: ref }))) as {
      generation: number;
    };
    const result = (await core.handle(
      cmd({
        op: "act",
        input: { window: ref, ref: "n5", action: "press", value: null },
        generation: snap.generation,
      }),
    )) as NativeActResult;
    expect(result).toMatchObject({ _tag: "Refused", code: "not-allowed" });
    expect(driver.calls.find((call) => call.kind === "pattern")).toBeUndefined();
    const approved = (await core.handle(
      cmd({
        op: "act",
        input: { window: ref, ref: "n5", action: "press", value: null },
        generation: snap.generation,
        moneyApproval: {
          actionId: "action-place-order-1",
          window: ref,
          ref: "n5",
          action: "press",
          terms: CHECKOUT_TERMS,
        },
      }),
    )) as NativeActResult;
    expect(approved._tag).toBe("Done");
    expect(driver.calls.filter((call) => call.kind === "pattern")).toHaveLength(1);
  });

  it("refuses an approved order when its amount changes before execution", async () => {
    const checkout = { ...WIN, app: "checkout.exe", title: "Secure checkout" };
    const driver = mkDriver([checkout]);
    const tree = (amount: string, payee = "Pay to: Acme Supply"): AxNode => ({
      role: "dialog",
      name: "Payment",
      states: [],
      children: [
        { role: "text", name: payee, states: [] },
        { role: "text", name: "Order #PO-1042", states: [] },
        { role: "text", name: `Order total: ${amount}`, states: [] },
        {
          role: "button",
          name: "Place order",
          states: ["enabled"],
          bounds: { x: 10, y: 10, width: 80, height: 20 },
        },
      ],
    });
    driver.tree_ = tree("$49.00");
    const core = mkCore(driver);
    const ref = windowRefOf(checkout);
    const snap = (await core.handle(cmd({ op: "snapshot", window: ref }))) as {
      generation: number;
    };
    driver.tree_ = tree("$9,999.00");
    const result = (await core.handle(
      cmd({
        op: "act",
        input: { window: ref, ref: "n5", action: "press", value: null },
        generation: snap.generation,
        moneyApproval: {
          actionId: "action-place-order-1",
          window: ref,
          ref: "n5",
          action: "press",
          terms: CHECKOUT_TERMS,
        },
      }),
    )) as NativeActResult;
    expect(result).toMatchObject({ _tag: "Refused", code: "not-allowed" });
    expect(driver.calls.find((call) => call.kind === "pattern")).toBeUndefined();
    driver.tree_ = tree("$49.00", "Payment recipient unavailable");
    const unreadable = (await core.handle(
      cmd({
        op: "act",
        input: { window: ref, ref: "n5", action: "press", value: null },
        generation: snap.generation,
        moneyApproval: {
          actionId: "action-place-order-1",
          window: ref,
          ref: "n5",
          action: "press",
          terms: CHECKOUT_TERMS,
        },
      }),
    )) as NativeActResult;
    expect(unreadable).toMatchObject({ _tag: "Refused", code: "not-allowed" });
    expect(driver.calls.find((call) => call.kind === "pattern")).toBeUndefined();
  });

  it("uses locale grouping and keeps order identity case-sensitive", async () => {
    const checkout = { ...WIN, app: "checkout.exe", title: "Confirm Payment" };
    const driver = mkDriver([checkout]);
    driver.tree_ = {
      role: "dialog",
      name: "Payment",
      states: [],
      children: [
        { role: "text", name: "Order id: Ab3X", states: [] },
        { role: "text", name: "Total: €1.000", states: [] },
        {
          role: "button",
          name: "Yes",
          states: ["enabled"],
          bounds: { x: 10, y: 10, width: 80, height: 20 },
        },
      ],
    };
    const core = mkCore(driver, ENTRIES, "de-DE");
    const ref = windowRefOf(checkout);
    const snap = (await core.handle(cmd({ op: "snapshot", window: ref }))) as {
      generation: number;
    };
    const text = "Payment\nOrder id: Ab3X\nTotal: €1.000\nYes";
    const terms = {
      hash: dialogTextHash(text),
      amounts: ["total=EUR 1000"],
      payee: null,
      orderId: "Ab3X",
      locale: "de-DE",
      raw: text,
    };
    const first = (await core.handle(
      cmd({
        op: "act",
        input: { window: ref, ref: "n4", action: "press", value: null },
        generation: snap.generation,
        moneyApproval: {
          actionId: "action-german",
          window: ref,
          ref: "n4",
          action: "press",
          terms,
        },
      }),
    )) as NativeActResult;
    expect(first).toMatchObject({ _tag: "Done" });
    const second = (await core.handle(
      cmd({
        op: "act",
        input: { window: ref, ref: "n4", action: "press", value: null },
        generation: snap.generation,
        moneyApproval: {
          actionId: "action-german-case-change",
          window: ref,
          ref: "n4",
          action: "press",
          terms: { ...terms, orderId: "ab3x" },
        },
      }),
    )) as NativeActResult;
    expect(second).toMatchObject({ _tag: "Refused", code: "not-allowed" });
    expect(driver.calls.filter((call) => call.kind === "pattern")).toHaveLength(1);
  });

  it("refuses an unapproved Proceed on a payment dialog", async () => {
    const checkout = { ...WIN, app: "checkout.exe", title: "Confirm payment" };
    const driver = mkDriver([checkout]);
    driver.tree_ = {
      role: "dialog",
      name: "Confirm payment",
      states: [],
      children: [
        { role: "text", name: "Total: USD 49", states: [] },
        {
          role: "button",
          name: "Proceed",
          states: ["enabled"],
          bounds: { x: 10, y: 10, width: 80, height: 20 },
        },
      ],
    };
    const core = mkCore(driver);
    const ref = windowRefOf(checkout);
    const snap = (await core.handle(cmd({ op: "snapshot", window: ref }))) as {
      generation: number;
    };
    const result = (await core.handle(
      cmd({
        op: "act",
        input: { window: ref, ref: "n3", action: "press", value: null },
        generation: snap.generation,
      }),
    )) as NativeActResult;
    expect(result).toMatchObject({ _tag: "Refused", code: "not-allowed" });
    expect(driver.calls.find((call) => call.kind === "pattern")).toBeUndefined();
  });

  it("refuses a payment dialog the tree walker could not read to the end", async () => {
    const checkout = { ...WIN, app: "checkout.exe", title: "Confirm payment" };
    const driver = mkDriver([checkout]);
    driver.tree_ = {
      role: "dialog",
      name: "Confirm payment",
      states: [],
      children: [
        { role: "group", name: "Details", states: [], incomplete: true, children: [] },
        {
          role: "button",
          name: "Proceed",
          states: ["enabled"],
          bounds: { x: 10, y: 10, width: 80, height: 20 },
        },
      ],
    };
    const core = mkCore(driver);
    const ref = windowRefOf(checkout);
    const snap = (await core.handle(cmd({ op: "snapshot", window: ref }))) as {
      generation: number;
    };
    const result = (await core.handle(
      cmd({
        op: "act",
        input: { window: ref, ref: "n3", action: "press", value: null },
        generation: snap.generation,
      }),
    )) as NativeActResult;
    expect(result).toMatchObject({ _tag: "Refused", code: "not-allowed" });
    expect(driver.calls.find((call) => call.kind === "pattern")).toBeUndefined();
  });

  it("binds the entire dialog outside the commit control's Actions group", async () => {
    const checkout = { ...WIN, app: "checkout.exe", title: "Confirm payment" };
    const driver = mkDriver([checkout]);
    const tree = (total: string): AxNode => ({
      role: "dialog",
      name: "Payment",
      states: [],
      children: [
        { role: "text", name: `Total: ${total}`, states: [] },
        {
          role: "group",
          name: "Actions",
          states: [],
          children: [
            {
              role: "button",
              name: "OK",
              states: ["enabled"],
              bounds: { x: 10, y: 10, width: 80, height: 20 },
            },
          ],
        },
      ],
    });
    driver.tree_ = tree("USD 49");
    const core = mkCore(driver);
    const ref = windowRefOf(checkout);
    const snap = (await core.handle(cmd({ op: "snapshot", window: ref }))) as {
      generation: number;
    };
    const flat = flattenTree(driver.tree_);
    const approvalTerms = transactionTerms(flat.nodes, "n4", "en-US", flat.textByRef);
    if (approvalTerms === null) throw new Error("Payment dialog is unreadable");
    const approved = (await core.handle(
      cmd({
        op: "act",
        input: { window: ref, ref: "n4", action: "press", value: null },
        generation: snap.generation,
        moneyApproval: {
          actionId: "action-dialog-ok",
          window: ref,
          ref: "n4",
          action: "press",
          terms: approvalTerms,
        },
      }),
    )) as NativeActResult;
    expect(approved).toMatchObject({ _tag: "Done" });
    driver.tree_ = tree("USD 9999");
    const changed = (await core.handle(
      cmd({
        op: "act",
        input: { window: ref, ref: "n4", action: "press", value: null },
        generation: snap.generation,
        moneyApproval: {
          actionId: "action-dialog-ok",
          window: ref,
          ref: "n4",
          action: "press",
          terms: approvalTerms,
        },
      }),
    )) as NativeActResult;
    expect(changed).toMatchObject({ _tag: "Refused", code: "not-allowed" });
    expect(approvalTerms.amounts).toHaveLength(1);
    expect(approvalTerms.raw).toContain("Total: USD 49");
    expect(driver.calls.filter((call) => call.kind === "pattern")).toHaveLength(1);
  });

  it("keeps untruncated dialog identity and parses separate total siblings", () => {
    const flat = flattenTree({
      role: "dialog",
      name: "Confirm Payment",
      states: [],
      children: [
        { role: "text", name: "Notice: " + "detail ".repeat(1_500) + "tail-marker", states: [] },
        { role: "text", name: "Total", states: [] },
        { role: "text", name: "USD 49", states: [] },
        {
          role: "group",
          name: "Actions",
          states: [],
          children: [{ role: "button", name: "OK", states: ["enabled"] }],
        },
      ],
    });
    const terms = transactionTerms(flat.nodes, "n6", "en-US", flat.textByRef);
    if (terms === null) throw new Error("Payment dialog is unreadable");
    expect(terms.amounts).toEqual(["total=USD 49"]);
    expect(terms.raw.length).toBeGreaterThan(8_192);
    expect(terms.raw).toContain("tail-marker");
    expect(terms.hash).toMatch(/^fnv1a64:[0-9a-f]{16}$/);
    expect(terms.hash).toBe(dialogTextHash(terms.raw));
  });

  it("refuses refs minted by an older snapshot", async () => {
    const core = mkCore();
    await core.handle(cmd({ op: "snapshot", window: REF }));
    const fresh = (await core.handle(cmd({ op: "snapshot", window: REF }))) as {
      generation: number;
    };
    const stale = (await core.handle(
      cmd({
        op: "act",
        input: { window: REF, ref: "n2", action: "press", value: null },
        generation: fresh.generation - 1,
      }),
    )) as NativeActResult;
    expect(stale).toMatchObject({ _tag: "Refused", code: "node-gone" });
    const unknown = (await core.handle(
      cmd({
        op: "act",
        input: { window: REF, ref: "n99", action: "press", value: null },
        generation: fresh.generation,
      }),
    )) as NativeActResult;
    expect(unknown).toMatchObject({ _tag: "Refused", code: "node-gone" });
  });

  it("refuses elevated windows before touching the tree", async () => {
    const driver = mkDriver([{ ...WIN, id: "elev", pid: 900, app: "regedit", elevated: true }]);
    const core = mkCore(driver);
    const ref = windowRefOf(driver.windows_[0]!);
    const snap = (await core.handle(cmd({ op: "snapshot", window: ref }))) as NativeActResult;
    expect(snap).toMatchObject({ _tag: "Refused", code: "elevated-app" });
    expect(driver.calls.find((c) => c.kind === "pattern")).toBeUndefined();
  });

  it("refuses input while the human is active, resumes on hand-back", async () => {
    const driver = mkDriver([WIN]);
    const core = mkCore(driver);
    const snap = (await core.handle(cmd({ op: "snapshot", window: REF }))) as {
      generation: number;
    };
    core.guard.pause();
    const paused = (await core.handle(
      cmd({
        op: "act",
        input: { window: REF, ref: "n2", action: "click", value: null },
        generation: snap.generation,
      }),
    )) as NativeActResult;
    expect(paused).toMatchObject({ _tag: "Refused", code: "human-active" });
    // Pattern actions still work during a pause, they send no OS input.
    const pattern = (await core.handle(
      cmd({
        op: "act",
        input: { window: REF, ref: "n2", action: "press", value: null },
        generation: snap.generation,
      }),
    )) as NativeActResult;
    expect(pattern._tag).toBe("Done");
    await core.handle(cmd({ op: "resume" }));
    const after = (await core.handle(
      cmd({
        op: "act",
        input: { window: REF, ref: "n2", action: "click", value: null },
        generation: snap.generation,
      }),
    )) as NativeActResult;
    expect(after._tag).toBe("Done");
  });

  it("launches only allowlisted apps and returns the new window", async () => {
    const driver = mkDriver([WIN]);
    const core = mkCore(driver);
    const ok = (await core.handle(cmd({ op: "launch", query: "notepad" }))) as {
      window: { app: string };
    };
    expect(ok.window.app).toBe("notepad.exe");
    const no = (await core.handle(cmd({ op: "launch", query: "powershell" }))) as NativeActResult;
    expect(no).toMatchObject({ _tag: "Refused", code: "not-allowed" });
  });

  it("reads node values for postcondition checks", async () => {
    const core = mkCore();
    const snap = (await core.handle(cmd({ op: "snapshot", window: REF }))) as {
      generation: number;
    };
    const read = (await core.handle(
      cmd({ op: "read", window: REF, ref: "n3", generation: snap.generation }),
    )) as NativeActResult;
    expect(read).toEqual({ _tag: "Done", value: "hello" });
  });

  it("falls back to grid marks when the tree yields none, and clicks a mark", async () => {
    const driver = mkDriver([WIN]);
    driver.treeThrows = true;
    const core = mkCore(driver);
    const marks = (await core.handle(
      cmd({
        op: "visionMarks",
        scope: { window: REF, box: { x: 0, y: 0, width: 48, height: 24 } },
      }),
    )) as { capture: number; marks: Array<{ id: number; source: string; box: NativeBounds }> };
    expect(marks.marks).toHaveLength(2);
    expect(marks.marks[0]).toMatchObject({ id: 1, source: "grid" });
    const act = (await core.handle(
      cmd({
        op: "visionAct",
        scope: { window: REF, box: { x: 0, y: 0, width: 48, height: 24 } },
        capture: marks.capture,
        mark: 2,
        action: "click",
        text: null,
      }),
    )) as NativeActResult;
    expect(act._tag).toBe("Done");
    expect(driver.calls.find((c) => c.kind === "click")?.detail).toEqual({
      x: 36,
      y: 12,
      dbl: false,
    });
  });

  it("invalidates marks after the window moves", async () => {
    const driver = mkDriver([WIN]);
    const core = mkCore(driver);
    const first = (await core.handle(cmd({ op: "visionMarks", scope: { window: REF } }))) as {
      capture: number;
    };
    driver.windows_[0] = { ...WIN, bounds: { ...WIN.bounds, x: 50 } };
    const act = (await core.handle(
      cmd({
        op: "visionAct",
        scope: { window: REF },
        capture: first.capture,
        mark: 1,
        action: "click",
        text: null,
      }),
    )) as NativeActResult;
    expect(act).toMatchObject({
      _tag: "Refused",
      code: "node-gone",
      message: expect.stringContaining("moved or resized"),
    });
  });

  it("stop refuses every op afterwards", async () => {
    const core = mkCore();
    await core.handle(cmd({ op: "stop" }));
    const snap = (await core.handle(cmd({ op: "snapshot", window: REF }))) as NativeActResult;
    expect(snap).toMatchObject({ _tag: "Refused", code: "stopped" });
    const launch = (await core.handle(cmd({ op: "launch", query: "notepad" }))) as NativeActResult;
    expect(launch).toMatchObject({ _tag: "Refused", code: "stopped" });
    expect(await core.handle(cmd({ op: "windows" }))).toHaveLength(1);
  });

  it("refuses Wheelhouse's own windows and hides them from the list", async () => {
    const own: RawWindow = {
      ...WIN,
      id: "own",
      pid: OWN_PID,
      app: "Wheelhouse",
      title: "Wheelhouse",
    };
    const driver = mkDriver([WIN, own]);
    const core = mkCore(driver);
    const windows = (await core.handle(cmd({ op: "windows" }))) as Array<{ app: string }>;
    expect(windows.map((w) => w.app)).toEqual(["notepad"]);
    const snap = await core.handle(cmd({ op: "snapshot", window: windowRefOf(own) }));
    expect(snap).toMatchObject({ _tag: "Refused", code: "not-allowed" });
  });

  it("withholds a capture when a Wheelhouse window covers the area, but ignores the lease ring", async () => {
    const ring: RawWindow = {
      ...WIN,
      id: "ring",
      pid: OWN_PID,
      app: "Wheelhouse",
      title: OVERLAY_TITLE_RING,
      bounds: { x: -3, y: -3, width: 406, height: 306 },
    };
    const driver = mkDriver([WIN, ring]);
    const core = mkCore(driver);
    const shot = (await core.handle(cmd({ op: "screenshot", window: REF }))) as {
      imagePath: string;
    };
    expect(shot.imagePath).toContain("native-");
    const cover: RawWindow = {
      ...ring,
      id: "cover",
      title: "Wheelhouse",
      bounds: { x: 100, y: 100, width: 300, height: 200 },
    };
    driver.windows_.push(cover);
    const blocked = await core.handle(cmd({ op: "screenshot", window: REF }));
    expect(blocked).toMatchObject({ _tag: "Refused", code: "not-allowed" });
    const marks = await core.handle(cmd({ op: "visionMarks", scope: { window: REF } }));
    expect(marks).toMatchObject({ _tag: "Refused", code: "not-allowed" });
  });

  it("focuses the node, then types in chunks the human cannot interleave with", async () => {
    const driver = mkDriver([WIN]);
    const core = mkCore(driver);
    const snap = (await core.handle(cmd({ op: "snapshot", window: REF }))) as {
      generation: number;
    };
    const result = (await core.handle(
      cmd({
        op: "act",
        input: { window: REF, ref: "n3", action: "typeText", value: "0123456789" },
        generation: snap.generation,
      }),
    )) as NativeActResult;
    expect(result._tag).toBe("Done");
    expect(driver.calls.map((c) => c.kind)).toEqual([
      "activate",
      "pattern",
      "type",
      "type",
      "type",
    ]);
    expect(driver.calls.filter((c) => c.kind === "type").map((c) => c.detail)).toEqual([
      "0123",
      "4567",
      "89",
    ]);
    expect(events).toEqual([]);
  });

  it("clicks the node's centre when focus is unsupported", async () => {
    const driver = mkDriver([WIN]);
    driver.patternThrows = true;
    const core = mkCore(driver);
    const snap = (await core.handle(cmd({ op: "snapshot", window: REF }))) as {
      generation: number;
    };
    await core.handle(
      cmd({
        op: "act",
        input: { window: REF, ref: "n3", action: "typeText", value: "ab" },
        generation: snap.generation,
      }),
    );
    expect(driver.calls.map((c) => c.kind)).toEqual(["activate", "click", "type"]);
    expect(driver.calls[1]!.detail).toEqual({ x: 110, y: 50, dbl: false });
  });

  it("stops typing the moment a human touches the keyboard mid-sequence", async () => {
    const driver = mkDriver([WIN]);
    driver.afterType = (text) => {
      if (text === "0123") driver.bumpAfterReads = 2;
    };
    const core = mkCore(driver);
    const snap = (await core.handle(cmd({ op: "snapshot", window: REF }))) as {
      generation: number;
    };
    const result = (await core.handle(
      cmd({
        op: "act",
        input: { window: REF, ref: "n3", action: "typeText", value: "0123456789" },
        generation: snap.generation,
      }),
    )) as NativeActResult;
    expect(result).toMatchObject({
      _tag: "Refused",
      code: "human-active",
      message: expect.stringContaining("Typed 4 of 10"),
    });
    expect(driver.calls.filter((c) => c.kind === "type")).toHaveLength(1);
    expect(events).toEqual([{ kind: "input" }]);
    expect(core.guard.isPaused).toBe(true);
    const next = (await core.handle(
      cmd({
        op: "act",
        input: { window: REF, ref: "n2", action: "click", value: null },
        generation: snap.generation,
      }),
    )) as NativeActResult;
    expect(next).toMatchObject({ _tag: "Refused", code: "human-active" });
  });

  it("pauses when the foreground moves to another app between inputs, and resumes cleanly", async () => {
    const driver = mkDriver([WIN]);
    driver.afterType = (text) => {
      if (text === "0123") driver.foreground = 777;
    };
    const core = mkCore(driver);
    const snap = (await core.handle(cmd({ op: "snapshot", window: REF }))) as {
      generation: number;
    };
    const typed = (await core.handle(
      cmd({
        op: "act",
        input: { window: REF, ref: "n3", action: "typeText", value: "01234567" },
        generation: snap.generation,
      }),
    )) as NativeActResult;
    expect(typed).toMatchObject({ _tag: "Refused", code: "human-active" });
    driver.foreground = 100;
    await core.handle(cmd({ op: "resume" }));
    const again = (await core.handle(
      cmd({
        op: "act",
        input: { window: REF, ref: "n2", action: "click", value: null },
        generation: snap.generation,
      }),
    )) as NativeActResult;
    expect(again._tag).toBe("Done");
  });

  it("an explicit pause from Take over refuses input until resume", async () => {
    const driver = mkDriver([WIN]);
    const core = mkCore(driver);
    const snap = (await core.handle(cmd({ op: "snapshot", window: REF }))) as {
      generation: number;
    };
    await core.handle(cmd({ op: "pause" }));
    const click = {
      op: "act" as const,
      input: { window: REF, ref: "n2", action: "click" as const, value: null },
      generation: snap.generation,
    };
    expect(await core.handle(cmd(click))).toMatchObject({ code: "human-active" });
    await core.handle(cmd({ op: "resume" }));
    expect(await core.handle(cmd(click))).toMatchObject({ _tag: "Done" });
  });

  it("marks a canvas by filling the area the tree does not cover, partial edge cells included", async () => {
    const driver = mkDriver([{ ...WIN, bounds: { x: 0, y: 0, width: 100, height: 60 } }]);
    driver.tree_ = {
      role: "window",
      name: "Fixture",
      states: [],
      children: [
        {
          role: "button",
          name: "Close",
          states: [],
          bounds: { x: 76, y: 0, width: 24, height: 24 },
        },
      ],
    };
    const core = mkCore(driver);
    const result = (await core.handle(cmd({ op: "visionMarks", scope: { window: REF } }))) as {
      capture: number;
      marks: Array<{ id: number; source: string; box: NativeBounds }>;
    };
    const sources = new Set(result.marks.map((m) => m.source));
    expect(sources).toEqual(new Set(["ax", "grid"]));
    const edge = result.marks.find((m) => m.source === "grid" && m.box.width === 4);
    expect(edge?.box).toMatchObject({ x: 96, width: 4 });
    expect(result.marks.find((m) => m.box.y === 48)?.box.height).toBe(12);
    const act = (await core.handle(
      cmd({
        op: "visionAct",
        scope: { window: REF },
        capture: result.capture,
        mark: edge!.id,
        action: "click",
        text: null,
      }),
    )) as NativeActResult;
    expect(act._tag).toBe("Done");
    expect(driver.calls.find((c) => c.kind === "click")?.detail).toEqual({
      x: edge!.box.x + 2,
      y: edge!.box.y + edge!.box.height / 2,
      dbl: false,
    });
  });

  it("refuses marks from an older capture once a new capture exists", async () => {
    const core = mkCore();
    const scope = { window: REF };
    const first = (await core.handle(cmd({ op: "visionMarks", scope }))) as { capture: number };
    const second = (await core.handle(cmd({ op: "visionMarks", scope }))) as { capture: number };
    expect(second.capture).toBeGreaterThan(first.capture);
    const stale = (await core.handle(
      cmd({ op: "visionAct", scope, capture: first.capture, mark: 1, action: "click", text: null }),
    )) as NativeActResult;
    expect(stale).toMatchObject({
      _tag: "Refused",
      code: "node-gone",
      message: expect.stringContaining("older capture"),
    });
  });

  it("refuses vision input in an elevated window", async () => {
    const driver = mkDriver([{ ...WIN, elevated: true }]);
    const core = mkCore(driver);
    const marks = await core.handle(cmd({ op: "visionMarks", scope: { window: REF } }));
    expect(marks).toMatchObject({ _tag: "Refused", code: "elevated-app" });
    expect(driver.calls).toEqual([]);
  });

  it("finds a launched app's window by name when the spawned pid hands off to another process", async () => {
    const driver = mkDriver([WIN]);
    (driver as { launch: WorkerDriver["launch"] }).launch = async () => {
      driver.windows_.push({
        ...WIN,
        id: "packaged",
        pid: 777,
        app: "Notepad",
        title: "Untitled - Notepad",
      });
      return { pid: 501 };
    };
    const core = mkCore(driver);
    const launched = (await core.handle(cmd({ op: "launch", query: "notepad" }))) as {
      window: { pid: number };
    };
    expect(launched.window.pid).toBe(777);
  });
});
