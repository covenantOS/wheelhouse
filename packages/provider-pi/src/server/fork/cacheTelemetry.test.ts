import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  assertNotEphemeralMultiTurn,
  forgetPiThread,
  observePiPrelude,
  onPiCacheEvent,
  onPiPreludeChanged,
  piPreludeChanged,
  piPreludeHash,
  reportPiCacheUsage,
  sortMcpConfig,
  sortMcpTools,
  type PiCacheEvent,
  type PiPreludeChange,
} from "./cacheTelemetry.ts";

const THREAD = "thread-cache-1";

afterEach(() => forgetPiThread(THREAD));

describe("pi cache telemetry", () => {
  it("emits one event per request, not one per streaming update", () => {
    const events: PiCacheEvent[] = [];
    const stop = onPiCacheEvent((event) => events.push(event));
    for (const sample of [
      { inputTokens: 4965, cachedInputTokens: 0, outputTokens: 3 },
      { inputTokens: 4965, cachedInputTokens: 0, outputTokens: 9 },
      { inputTokens: 368, cachedInputTokens: 4608, outputTokens: 5 },
      { inputTokens: 368, cachedInputTokens: 4608, outputTokens: 11 },
    ]) {
      reportPiCacheUsage({ threadId: THREAD, model: "morph/morph-dsv41flash-1017", ...sample });
    }
    stop();
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ request: 1, hitRate: 0, prefixTokens: 0 });
    expect(events[1]).toMatchObject({ request: 2, prefixTokens: 4608 });
    expect(events[1]!.hitRate).toBeCloseTo(0.926, 3);
    expect(events[1]!.model).toBe("morph/morph-dsv41flash-1017");
  });

  it("ignores samples with no token counts", () => {
    const events: PiCacheEvent[] = [];
    const stop = onPiCacheEvent((event) => events.push(event));
    reportPiCacheUsage({
      threadId: THREAD,
      inputTokens: undefined,
      cachedInputTokens: undefined,
      outputTokens: 4,
    });
    stop();
    expect(events).toHaveLength(0);
  });

  it("flags a changed prelude once and keeps the thread flagged", () => {
    const changes: PiPreludeChange[] = [];
    const stop = onPiPreludeChanged((change) => changes.push(change));
    const base = { developerMessage: "system text", toolNames: ["a", "b"] };
    expect(observePiPrelude(THREAD, base)).toBeNull();
    expect(observePiPrelude(THREAD, base)).toBeNull();
    expect(piPreludeChanged(THREAD)).toBe(false);
    const shuffled = observePiPrelude(THREAD, { ...base, toolNames: ["b", "a"] });
    expect(shuffled?.type).toBe("cache.prelude_changed");
    expect(shuffled?.expectedHash).toBe(piPreludeHash(base));
    expect(observePiPrelude(THREAD, { ...base, toolNames: ["b", "a"] })).toBeNull();
    const dated = observePiPrelude(THREAD, {
      developerMessage: "system text, 2026-11-17",
      toolNames: ["b", "a"],
    });
    stop();
    expect(dated).not.toBeNull();
    expect(changes).toHaveLength(2);
    expect(piPreludeChanged(THREAD)).toBe(true);
  });

  it("sorts MCP tools and config so injection order never depends on object order", () => {
    expect(
      sortMcpTools([{ name: "z" }, { name: "a" }, { name: "m" }]).map((tool) => tool.name),
    ).toEqual(["a", "m", "z"]);
    const left = sortMcpConfig({
      mcpServers: { t3: { tools: ["b", "a"] }, slp: { tools: [{ name: "y" }, { name: "x" }] } },
    });
    const right = sortMcpConfig({
      mcpServers: { slp: { tools: [{ name: "x" }, { name: "y" }] }, t3: { tools: ["a", "b"] } },
    });
    expect(JSON.stringify(left)).toBe(JSON.stringify(right));
    expect(Object.keys(left.mcpServers)).toEqual(["slp", "t3"]);
  });

  it("refuses an ephemeral run with more than one turn", () => {
    expect(() => assertNotEphemeralMultiTurn({ ephemeral: true, turnCount: 2 })).toThrow(
      /ephemeral/,
    );
    expect(() => assertNotEphemeralMultiTurn({ ephemeral: true, turnCount: 1 })).not.toThrow();
    expect(() => assertNotEphemeralMultiTurn({ ephemeral: false, turnCount: 9 })).not.toThrow();
  });
});
