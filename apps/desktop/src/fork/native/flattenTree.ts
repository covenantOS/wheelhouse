/**
 * Flatten a driver's accessibility tree into `NativeNode[]` with `n<i>` refs and a locator path
 * for staleness checks; past `MAX_SNAPSHOT_NODES` the snapshot reports `truncated`.
 */
import type { NativeNode } from "@t3tools/contracts";

import type { AxNode } from "./types.ts";

export const MAX_SNAPSHOT_NODES = 400;

const SKIP_ROLES = new Set(["", "unknown"]);

export interface FlatNode extends NativeNode {
  /** Child-index path from the tree root; the worker re-walks it to resolve the ref. */
  readonly path: ReadonlyArray<number>;
}

export interface Flattened {
  readonly nodes: ReadonlyArray<FlatNode>;
  readonly truncated: boolean;
  readonly textByRef: Readonly<Record<string, string>>;
}

const hasIncompleteSubtree = (node: AxNode): boolean =>
  node.incomplete === true || (node.children ?? []).some(hasIncompleteSubtree);

const fullTreeText = (node: AxNode): string =>
  [
    ...[node.name, node.value ?? ""].map((text) => text.trim()).filter(Boolean),
    ...(node.children ?? []).map(fullTreeText).filter(Boolean),
  ].join("\n");

const nameOf = (node: AxNode): string => node.name?.trim().slice(0, 512) ?? "";

const isInteresting = (node: AxNode): boolean => {
  const role = node.role.trim();
  if (SKIP_ROLES.has(role)) return false;
  return role !== "text" || nameOf(node) !== "" || (node.value ?? "") !== "";
};

export const flattenTree = (root: AxNode, max = MAX_SNAPSHOT_NODES): Flattened => {
  const nodes: FlatNode[] = [];
  const refs = new Map<number, string>();
  const textByRef: Record<string, string> = {};
  let truncated = false;

  const visit = (
    node: AxNode,
    path: ReadonlyArray<number>,
    parentRef: string | null,
  ): string | null => {
    if (truncated) return null;
    let ownRef: string | null = null;
    if (isInteresting(node)) {
      if (nodes.length >= max) {
        truncated = true;
        return null;
      }
      ownRef = `n${nodes.length + 1}`;
      refs.set(nodes.length, ownRef);
      if (
        (node.role.trim().toLowerCase().includes("dialog") || parentRef === null) &&
        !hasIncompleteSubtree(node)
      )
        textByRef[ownRef] = fullTreeText(node);
      nodes.push({
        ref: ownRef as FlatNode["ref"],
        parentRef: (parentRef ?? null) as FlatNode["parentRef"],
        role: node.role.trim().slice(0, 64) as FlatNode["role"],
        name: nameOf(node),
        value: (node.value ?? null) as FlatNode["value"],
        states: node.states.map((s) => s.slice(0, 32) as FlatNode["states"][number]),
        bounds: node.bounds ?? null,
        path,
      });
    }
    const childParent = ownRef ?? parentRef;
    (node.children ?? []).forEach((child, i) => {
      visit(child, [...path, i], childParent);
    });
    return ownRef;
  };

  visit(root, [], null);
  return { nodes, truncated, textByRef };
};

/** Re-resolve a flattened node against a fresh tree walk. */
export const nodeAtPath = (root: AxNode, path: ReadonlyArray<number>): AxNode | null => {
  let node: AxNode = root;
  for (const index of path) {
    const child = node.children?.[index];
    if (child === undefined) return null;
    node = child;
  }
  return node;
};
