import { describe, expect, it } from "@effect/vitest";

import { AX_DEPTH, WALK_BUDGET, walkAxTree } from "./axWalk.ts";
import { flattenTree } from "./flattenTree.ts";
import { transactionTerms } from "./transactionContext.ts";

interface FakeElement {
  readonly role: string;
  readonly name: string;
  readonly kids: ReadonlyArray<FakeElement>;
  children(): Promise<FakeElement[]>;
}

const el = (role: string, name: string, kids: ReadonlyArray<FakeElement> = []): FakeElement => ({
  role,
  name,
  kids,
  children: async () => [...kids],
});

const describeFake = (node: FakeElement) => ({ role: node.role, name: node.name, states: [] });

const nested = (levels: number, leaf: FakeElement): FakeElement =>
  levels === 0 ? leaf : el("group", `level ${levels}`, [nested(levels - 1, leaf)]);

const dialog = (total: string, levels: number): FakeElement =>
  el("dialog", "Confirm payment", [
    el("button", "Proceed"),
    nested(levels, el("text", `Total: ${total}`)),
  ]);

const proceedRef = (nodes: ReadonlyArray<{ ref: string; name: string }>): string =>
  nodes.find((node) => node.name === "Proceed")?.ref ?? "";

const termsFor = async (root: FakeElement, budget = WALK_BUDGET) => {
  const tree = await walkAxTree(root, AX_DEPTH, { remaining: budget }, describeFake);
  const flat = flattenTree(tree);
  return transactionTerms(flat.nodes, proceedRef(flat.nodes), "en-US", flat.textByRef);
};

describe("accessibility walker completeness", () => {
  it("binds a total inside the depth limit", async () => {
    const terms = await termsFor(dialog("USD 49", 3));
    expect(terms?.raw).toContain("Total: USD 49");
  });

  it("gives no terms for a dialog whose total sits past the depth limit", async () => {
    expect(await termsFor(dialog("USD 49", AX_DEPTH + 4))).toBeNull();
    expect(await termsFor(dialog("USD 9999", AX_DEPTH + 4))).toBeNull();
  });

  it("gives no terms for a dialog cut by the node budget", async () => {
    const wide = el("dialog", "Confirm payment", [
      el("button", "Proceed"),
      ...Array.from({ length: 40 }, (_, index) => el("text", `Line ${index}`)),
      el("text", "Total: USD 49"),
    ]);
    expect(await termsFor(wide, 20)).toBeNull();
  });

  it("is not blocked by an incomplete part of the window outside the dialog", async () => {
    const window = el("window", "App", [
      nested(AX_DEPTH + 4, el("text", "Deep unrelated text")),
      dialog("USD 49", 2),
    ]);
    const terms = await termsFor(window);
    expect(terms?.raw).toContain("Total: USD 49");
  });
});
