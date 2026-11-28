import { describe, expect, it } from "@effect/vitest";

import { flattenTree, nodeAtPath, MAX_SNAPSHOT_NODES } from "./flattenTree.ts";
import type { AxNode } from "./types.ts";

const tree: AxNode = {
  role: "window",
  name: "App",
  states: ["focusable"],
  bounds: { x: 0, y: 0, width: 800, height: 600 },
  children: [
    {
      role: "menubar",
      name: "",
      states: [],
      children: [{ role: "menuitem", name: "File", states: [] }],
    },
    {
      role: "unknown",
      name: "",
      states: [],
      children: [
        {
          role: "button",
          name: "OK",
          states: ["enabled"],
          bounds: { x: 10, y: 10, width: 40, height: 20 },
        },
      ],
    },
    { role: "text", name: "", states: [] },
  ],
};

describe("flattenTree", () => {
  it("flattens in order, skipping dead containers but keeping their children", () => {
    const { nodes, truncated } = flattenTree(tree);
    expect(truncated).toBe(false);
    expect(nodes.map((n) => `${n.role}:${n.name}`)).toEqual([
      "window:App",
      "menubar:",
      "menuitem:File",
      "button:OK",
    ]);
    expect(nodes[2]!.parentRef).toBe("n2");
    // The unknown wrapper is skipped, the button hangs directly off the window.
    expect(nodes[3]!.parentRef).toBe("n1");
    expect(nodes[3]!.path).toEqual([1, 0]);
  });

  it("marks truncation past the cap", () => {
    const deep: AxNode = {
      role: "window",
      name: "x",
      states: [],
      children: Array.from({ length: 5 }, (_, i) => ({
        role: "button",
        name: `b${i}`,
        states: [],
      })),
    };
    const { nodes, truncated } = flattenTree(deep, 3);
    expect(nodes).toHaveLength(3);
    expect(truncated).toBe(true);
  });

  it("nodeAtPath re-resolves the same node", () => {
    expect(nodeAtPath(tree, [1, 0])?.name).toBe("OK");
    expect(nodeAtPath(tree, [9, 0])).toBeNull();
    expect(MAX_SNAPSHOT_NODES).toBe(400);
  });
});
