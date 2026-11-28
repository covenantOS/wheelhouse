import type { AxNode } from "./types.ts";

export const WALK_BUDGET = 1_200;
export const AX_DEPTH = 24;

export interface WalkBudget {
  remaining: number;
}

export const walkAxTree = async <E extends { children(): Promise<E[]> }>(
  el: E,
  depth: number,
  budget: WalkBudget,
  describe: (el: E) => Omit<AxNode, "children">,
): Promise<AxNode> => {
  budget.remaining -= 1;
  const kids = await el.children();
  const room = depth <= 0 ? 0 : Math.max(0, budget.remaining);
  const children = await Promise.all(
    kids.slice(0, room).map((k) => walkAxTree(k, depth - 1, budget, describe)),
  );
  const incomplete = kids.length > room || children.some((child) => child.incomplete === true);
  return { ...describe(el), children, ...(incomplete ? { incomplete } : {}) };
};
