import { expect, it } from "@effect/vitest";

import { advertisedJsonSchema } from "../mcp/advertisedJsonSchema.ts";
import { WHEELHOUSE_TOOL_NAMES } from "./fabric/personas.ts";

const LANE_TOOL_MODULES = [
  "./apps/tools.ts",
  "./business/tools.ts",
  "./human/tools.ts",
  "./runs/tools.ts",
  "./secrets/tools.ts",
  "./files/tools.ts",
  "./otp/tools.ts",
  "./forms/tools.ts",
  "./prefs/tools.ts",
  "./siteTools/tools.ts",
  "./perception/tools.ts",
  "./fixMode/tools.ts",
  "./media/tools.ts",
  "./fabric/tools.ts",
  "./browser/toolkit/tools.ts",
  "./native/tools.ts",
  "./vision/tools.ts",
  "./vision/imageTools.ts",
];

const toolsOf = (value: unknown): Record<string, unknown> | undefined => {
  if (value === null || (typeof value !== "object" && typeof value !== "function"))
    return undefined;
  const tools = (value as { readonly tools?: unknown }).tools;
  return tools !== null && typeof tools === "object"
    ? (tools as Record<string, unknown>)
    : undefined;
};

it("every fork tool advertises an object input schema, or MCP clients reject the whole server", async () => {
  const offenders: Array<string> = [];
  let checked = 0;
  for (const modulePath of LANE_TOOL_MODULES) {
    const exports: Record<string, unknown> = await import(modulePath);
    for (const value of Object.values(exports)) {
      for (const [name, tool] of Object.entries(toolsOf(value) ?? {})) {
        checked += 1;
        const schema = advertisedJsonSchema(tool as Parameters<typeof advertisedJsonSchema>[0]);
        if ((schema as { readonly type?: unknown }).type !== "object") offenders.push(name);
      }
    }
  }
  expect(checked).toBeGreaterThan(50);
  expect(offenders).toEqual([]);
});

it("every fork tool is a Wheelhouse tool, so persona allowlists can hide it", async () => {
  const unknown: Array<string> = [];
  for (const modulePath of LANE_TOOL_MODULES) {
    const exports: Record<string, unknown> = await import(modulePath);
    for (const value of Object.values(exports)) {
      for (const name of Object.keys(toolsOf(value) ?? {})) {
        if (!WHEELHOUSE_TOOL_NAMES.has(name)) unknown.push(name);
      }
    }
  }
  expect([...new Set(unknown)]).toEqual([]);
});
