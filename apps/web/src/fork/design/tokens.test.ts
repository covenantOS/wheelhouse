// @effect-diagnostics nodeBuiltinImport:off - a plain test that reads one stylesheet.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { DURATION, SPRING, springToLinear } from "./motion";

const flat = (text: string) => text.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")");
const css = flat(NodeFS.readFileSync(NodePath.join(import.meta.dirname, "tokens.css"), "utf8"));
const kebab = (value: string) => value.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`);

describe("tokens.css", () => {
  it("carries the spring curves the solver produces", () => {
    for (const [name, spec] of Object.entries(SPRING)) {
      const { easing, durationMs } = springToLinear(spec, { samples: 24 });
      expect(css, name).toContain(flat(`--wh-spring-${kebab(name)}: ${easing};`));
      expect(css, name).toContain(`--wh-spring-${kebab(name)}-ms: ${durationMs}ms;`);
    }
  });

  it("carries the named durations", () => {
    const pairs: [string, number][] = [
      ["--wh-dur-row-slide", DURATION.rowSlide],
      ["--wh-dur-peek-expand", DURATION.peekExpand],
      ["--wh-dur-stamp-down", DURATION.stampDown],
      ["--wh-dur-yolo-hold", DURATION.yoloHold],
      ["--wh-dur-ring-lap", DURATION.ringLap],
    ];
    for (const [token, value] of pairs) expect(css).toContain(`${token}: ${value}ms;`);
  });

  it("zeroes movement under reduced motion", () => {
    const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    for (const token of [
      "--wh-spring-space-ms",
      "--wh-dur-peek-expand",
      "--wh-dur-stamp-down",
      "--wh-dur-ring-draw",
    ]) {
      expect(reduced).toContain(`${token}: 0ms;`);
    }
  });
});
