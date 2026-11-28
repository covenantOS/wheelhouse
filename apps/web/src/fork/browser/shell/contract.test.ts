// @effect-diagnostics-next-line nodeBuiltinImport:off -- Source-scanning this contract test requires Node's filesystem.
import * as NodeFS from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Test file discovery uses platform-safe path operations.
import * as NodePath from "node:path";
import {
  SLP_BROWSER_EVENTS,
  SLP_BROWSER_INVOKE,
  SLP_BROWSER_INVOKE_CHANNELS,
  type SlpBrowserBridge,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { createFakeSlpBrowserBridge } from "./fakeBridge";

function sourceFiles(directory: string): string[] {
  return NodeFS.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = NodePath.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.browser\.test\.|\.test\./.test(entry.name)
      ? [path]
      : [];
  });
}

describe("browser shell bridge contract", () => {
  it("uses only invoke methods and listeners declared by SlpBrowserBridge", () => {
    const shellRoot = import.meta.dirname;
    const roots = [shellRoot, NodePath.resolve(shellRoot, "../commandBar")];
    const calls = new Set<string>();
    const listeners = new Set<string>();
    for (const file of roots.flatMap(sourceFiles)) {
      const source = NodeFS.readFileSync(file, "utf8");
      for (const match of source.matchAll(/\bbridge\.([A-Za-z]\w*)/g))
        calls.add(match[1] as string);
      for (const match of source.matchAll(/\bbridge\.(on[A-Z]\w*)/g))
        listeners.add(match[1] as string);
    }
    const invokeNames = new Set(Object.keys(SLP_BROWSER_INVOKE));
    const listenerNames = new Set(
      Object.keys(SLP_BROWSER_EVENTS).map(
        (name) => `on${name.charAt(0).toUpperCase()}${name.slice(1)}`,
      ),
    );
    expect([...calls].filter((name) => !invokeNames.has(name) && !listenerNames.has(name))).toEqual(
      [],
    );
    expect([...listeners].filter((name) => !listenerNames.has(name))).toEqual([]);
    expect([...calls]).toEqual(
      expect.arrayContaining([
        "getSnapshot",
        "createItem",
        "moveItem",
        "activateItem",
        "searchHistory",
        "searchArchivedItems",
      ]),
    );
    expect([...listeners]).toEqual(
      expect.arrayContaining(["onStoreChanged", "onOpenRequest", "onShellCommand"]),
    );
  });

  it("keeps channel names unique and provides a typed fake bridge", () => {
    const channels = Object.values(SLP_BROWSER_INVOKE_CHANNELS);
    expect(new Set(channels).size).toBe(channels.length);
    const fake = createFakeSlpBrowserBridge();
    const bridge: SlpBrowserBridge = fake.bridge;
    expect(bridge.contractVersion).toBe(1);
    expect(fake.calls).toHaveLength(0);
  });
});
