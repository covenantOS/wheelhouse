// @effect-diagnostics nodeBuiltinImport:off -- the prelude hash is a synchronous pure function shared by the builder and its callers.
import * as NodeCrypto from "node:crypto";

import type { BuiltPrelude, PersonaId, PreludeInput, PreludeTool } from "@t3tools/contracts";

/** Sorts object keys at every depth; arrays keep their order. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .toSorted()
        .map((key) => [key, sortKeys(record[key])]),
    );
  }
  return value;
}

/** CRLF to LF, no trailing spaces on any line, exactly one final newline. */
export function normalizePreludeText(text: string): string {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""));
  return `${lines.join("\n").replace(/\n+$/, "")}\n`;
}

const byName = <T extends { readonly name: string }>(a: T, b: T) =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

function assertUniqueToolNames(tools: ReadonlyArray<PreludeTool>): void {
  const seen = new Set<string>();
  for (const tool of tools) {
    if (seen.has(tool.name)) throw new Error(`Duplicate prelude tool: ${tool.name}`);
    seen.add(tool.name);
  }
}

/**
 * The deterministic prelude builder:
 * the same input always gives the same bytes and hash, whatever order tools and memory arrive in.
 */
export function buildPrelude(input: PreludeInput): BuiltPrelude {
  assertUniqueToolNames(input.tools);
  const memoryNames = new Set<string>();
  for (const entry of input.memory) {
    if (memoryNames.has(entry.name)) throw new Error(`Duplicate prelude memory: ${entry.name}`);
    memoryNames.add(entry.name);
  }
  const tools = input.tools.toSorted(byName);
  const memory = input.memory.toSorted(byName);
  const sections = [
    normalizePreludeText(input.system),
    "## Tools\n",
    ...tools.map(
      (tool) =>
        `### ${tool.name}\n\n${normalizePreludeText(tool.description)}\n\`\`\`json\n${canonicalJson(tool.inputSchema)}\n\`\`\`\n`,
    ),
    "## Memory\n",
    ...memory.map((entry) => `### ${entry.name}\n\n${normalizePreludeText(entry.text)}`),
  ];
  const text = sections.join("\n");
  return {
    persona: input.persona,
    text,
    hash: NodeCrypto.createHash("sha256").update(text, "utf8").digest("hex"),
    toolNames: tools.map((tool) => tool.name),
  };
}

/** A `fork/preludes/<persona>.md` file as builder input; tools and memory come at session start. */
export function preludeInputFromFile(
  persona: PersonaId,
  fileText: string,
  tools: ReadonlyArray<PreludeTool> = [],
  memory: PreludeInput["memory"] = [],
): PreludeInput {
  return { persona, system: fileText, tools, memory };
}
