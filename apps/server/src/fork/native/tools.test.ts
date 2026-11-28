import { expect, it } from "@effect/vitest";

import { advertisedJsonSchema } from "../../mcp/advertisedJsonSchema.ts";
import { WHEELHOUSE_TOOL_NAMES } from "../fabric/personas.ts";
import { VisionImageToolkit } from "../vision/imageTools.ts";
import { VisionToolkit } from "../vision/tools.ts";
import { NativeToolkit } from "./tools.ts";

const toolkits = [NativeToolkit, VisionToolkit, VisionImageToolkit];

const NAMES = [
  "native_act",
  "native_launch",
  "native_plan",
  "native_release",
  "native_screenshot",
  "native_snapshot",
  "native_windows",
  "vision_act",
  "vision_marks",
];

it("advertises exactly the lane's tools, each with an object input schema", () => {
  const names: string[] = [];
  for (const toolkit of toolkits)
    for (const [name, tool] of Object.entries(toolkit.tools)) {
      names.push(name);
      expect((advertisedJsonSchema(tool as never) as { type?: string }).type, name).toBe("object");
    }
  expect(names.toSorted()).toEqual(NAMES);
});

it("every native tool is a known Wheelhouse tool, so persona allowlists can hide it", () => {
  expect(NAMES.filter((name) => !WHEELHOUSE_TOOL_NAMES.has(name))).toEqual([]);
});

it("native_act advertises every action and an optional value", () => {
  const schema = advertisedJsonSchema(NativeToolkit.tools.native_act as never) as {
    properties: Record<string, { enum?: string[] }>;
    required?: string[];
  };
  expect(schema.properties["action"]?.enum?.toSorted()).toEqual(
    ["click", "expand", "focus", "press", "select", "setValue", "toggle", "typeText"].toSorted(),
  );
  expect(schema.required).not.toContain("value");
});

it("vision_act requires the capture number so an old mark cannot be replayed", () => {
  const schema = advertisedJsonSchema(VisionToolkit.tools.vision_act as never) as {
    required?: string[];
  };
  expect(schema.required).toEqual(expect.arrayContaining(["scope", "capture", "mark", "action"]));
});
