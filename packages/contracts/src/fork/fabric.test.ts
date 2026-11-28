import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

const roundTrip = <S extends Schema.ConstraintCodec<unknown, unknown>>(
  schema: S,
  value: unknown,
) => {
  const decoded = Schema.decodeUnknownSync(schema)(value);
  expect(Schema.encodeSync(schema)(decoded)).toEqual(value);
  return decoded;
};

const rejects = (schema: Schema.ConstraintDecoder<unknown>, value: unknown) =>
  expect(() => Schema.decodeUnknownSync(schema)(value)).toThrow();
import { AgentSpawnInput, CompeteInput, Persona, PreludeInput, SheetRunInput } from "./fabric.ts";

describe("fabric", () => {
  it("round-trips preludes, personas and fan-out inputs", () => {
    roundTrip(PreludeInput, {
      persona: "researcher",
      system: "You research.",
      tools: [{ name: "page_map", description: "Map a page", inputSchema: { type: "object" } }],
      memory: [{ name: "AGENTS.md", text: "Rules." }],
    });
    roundTrip(Persona, {
      id: "bookkeeper",
      name: "Bookkeeper",
      description: "Enters bills; money always asks.",
      preludeFile: "fork/preludes/bookkeeper.md",
      tools: ["native_act", "read"],
      models: [
        {
          kind: "act",
          choice: { _tag: "Model", providerInstanceId: "pi", model: "morph/morph-dsv41flash-1017" },
        },
      ],
      policy: { maxRiskWithoutAsking: "submit", alwaysAsk: ["money"], speed: "careful" },
    });
    roundTrip(AgentSpawnInput, {
      parentRunId: "run-1",
      persona: "researcher",
      tasks: [{ brief: "Read tab 3", tabId: null }],
      budgetUsd: null,
      provider: null,
    });
    roundTrip(SheetRunInput, {
      source: { _tag: "GoogleSheet", spreadsheetId: "abc", range: "Sheet1!A1:D40" },
      template: "Check {url}",
      resultColumns: ["status"],
      persona: "researcher",
      concurrency: 8,
    });
    roundTrip(CompeteInput, {
      task: "Find the phone number",
      contenders: [
        { persona: "researcher", choice: { _tag: "NoModel" } },
        {
          persona: "researcher",
          choice: { _tag: "Model", providerInstanceId: "pi", model: "morph/morph-kimik31" },
        },
      ],
      readOnly: true,
    });
  });

  it("needs two contenders and at least one spawn task", () => {
    rejects(CompeteInput, {
      task: "x",
      contenders: [{ persona: "a", choice: { _tag: "NoModel" } }],
      readOnly: true,
    });
    rejects(AgentSpawnInput, {
      parentRunId: "run-1",
      persona: "a",
      tasks: [],
      budgetUsd: null,
      provider: null,
    });
  });
});
