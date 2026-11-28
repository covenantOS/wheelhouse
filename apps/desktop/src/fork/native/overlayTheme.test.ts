// @effect-diagnostics nodeBuiltinImport:off - the test reads the web design tokens from disk to prove the overlay copy has not drifted.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";

import { OVERLAY_TOKEN_CSS_NAMES, OVERLAY_TOKENS, type OverlayTokens } from "./overlayTheme.ts";

const tokensCss = NodeFS.readFileSync(
  NodePath.join(import.meta.dirname, "../../../../web/src/fork/design/tokens.css"),
  "utf8",
);

const blockOf = (selector: RegExp): string => {
  const match = selector.exec(tokensCss);
  if (match === null) throw new Error(`no block for ${selector}`);
  const start = tokensCss.indexOf("{", match.index);
  return tokensCss.slice(start, tokensCss.indexOf("}", start));
};

const valueIn = (block: string, name: string): string => {
  const match = new RegExp(`${name}:\\s*([^;]+);`).exec(block);
  if (match === null) throw new Error(`${name} missing`);
  return match[1]!.replace(/\s+/g, " ").trim();
};

describe("overlay tokens", () => {
  it("match the Carbon Copy stylesheet in light and dark", () => {
    const light = blockOf(/^:root,\n\.wh \{/m);
    const dark = blockOf(/^\.dark,\n\.dark \.wh,\n\.wh\.dark \{/m);
    for (const key of Object.keys(OVERLAY_TOKEN_CSS_NAMES) as Array<keyof OverlayTokens>) {
      const name = OVERLAY_TOKEN_CSS_NAMES[key];
      expect(OVERLAY_TOKENS.light[key], `light ${name}`).toBe(valueIn(light, name));
      expect(OVERLAY_TOKENS.dark[key], `dark ${name}`).toBe(valueIn(dark, name));
    }
  });
});
