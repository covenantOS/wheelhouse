// @effect-diagnostics nodeBuiltinImport:off -- reads the checked-in fork/preludes files directly.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { PersonaId, type PreludeTool } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildPrelude,
  canonicalJson,
  normalizePreludeText,
  preludeInputFromFile,
} from "./prelude.ts";

const PRELUDE_DIR = NodePath.resolve(import.meta.dirname, "../../../../../fork/preludes");

const TOOLS: ReadonlyArray<PreludeTool> = [
  {
    name: "page_map",
    description: "Map a page.",
    inputSchema: { type: "object", properties: { tabId: { type: "string" } } },
  },
  {
    name: "browser_act",
    description: "Act on a tab.",
    inputSchema: { properties: { ref: { type: "string" } }, type: "object" },
  },
  { name: "human_ask", description: "Ask the user.", inputSchema: { type: "object" } },
];

const personaFiles = () =>
  NodeFS.readdirSync(PRELUDE_DIR)
    .filter((name) => name.endsWith(".md") && name !== "README.md")
    .toSorted();

describe("prelude builder", () => {
  it("finds the persona files in fork/preludes", () => {
    expect(personaFiles()).toContain("default.md");
  });

  it("builds every fork/preludes persona byte-identically across runs", () => {
    for (const file of personaFiles()) {
      const persona = PersonaId.make(file.slice(0, -3));
      const text = NodeFS.readFileSync(NodePath.join(PRELUDE_DIR, file), "utf8");
      const first = buildPrelude(
        preludeInputFromFile(persona, text, TOOLS, [{ name: "AGENTS.md", text: "Rules." }]),
      );
      const second = buildPrelude(
        preludeInputFromFile(persona, text, [...TOOLS].reverse(), [
          { name: "AGENTS.md", text: "Rules." },
        ]),
      );
      expect(Buffer.from(second.text, "utf8").equals(Buffer.from(first.text, "utf8"))).toBe(true);
      expect(second.hash).toBe(first.hash);
      expect(first.toolNames).toEqual(["browser_act", "human_ask", "page_map"]);
    }
  });

  it("ignores line endings, trailing spaces and key order, and notices real changes", () => {
    const persona = PersonaId.make("default");
    const base = buildPrelude(preludeInputFromFile(persona, "Line one\nLine two\n", TOOLS));
    const crlf = buildPrelude(
      preludeInputFromFile(persona, "Line one  \r\nLine two\r\n\r\n", TOOLS),
    );
    expect(crlf.hash).toBe(base.hash);
    const changed = buildPrelude(preludeInputFromFile(persona, "Line one\nLine 2\n", TOOLS));
    expect(changed.hash).not.toBe(base.hash);
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { f: 4, e: 5 }] } })).toBe(
      '{"a":{"c":[3,{"e":5,"f":4}],"d":2},"b":1}',
    );
    expect(normalizePreludeText("x \n\n\n")).toBe("x\n");
  });

  it("refuses duplicate tool names", () => {
    const persona = PersonaId.make("default");
    expect(() => buildPrelude(preludeInputFromFile(persona, "x", [TOOLS[0]!, TOOLS[0]!]))).toThrow(
      /Duplicate/,
    );
  });

  it("refuses duplicate memory names whose order would change the prefix", () => {
    const persona = PersonaId.make("default");
    expect(() =>
      buildPrelude(
        preludeInputFromFile(
          persona,
          "x",
          [],
          [
            { name: "rules", text: "first" },
            { name: "rules", text: "second" },
          ],
        ),
      ),
    ).toThrow(/Duplicate prelude memory/);
  });

  it("never puts a date, run id or host into the prelude", () => {
    for (const file of personaFiles()) {
      const text = NodeFS.readFileSync(NodePath.join(PRELUDE_DIR, file), "utf8");
      expect(text).not.toMatch(/\b20\d\d-\d\d-\d\d\b|DESKTOP-|run_[0-9A-Z]{6,}/);
    }
  });
});
