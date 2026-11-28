import { describe, expect, it } from "@effect/vitest";

import { chipHtml, chipLabel, overlayGeometry, ringHtml } from "./LeaseOverlay.ts";
import { OVERLAY_TOKENS } from "./overlayTheme.ts";
import { matchLaunchEntry, parseWindowRef, windowRefOf } from "./types.ts";

describe("overlay html", () => {
  it("draws the carbon ring while working and the canary ring while paused", () => {
    const working = ringHtml(OVERLAY_TOKENS.light, "working", true);
    expect(working).toContain("--ring:var(--wh-carbon)");
    expect(working).toContain("draw 420ms");
    const paused = ringHtml(OVERLAY_TOKENS.dark, "paused", false);
    expect(paused).toContain("--ring:var(--wh-canary)");
    expect(paused).toContain("animation:none");
  });

  it("offers Take over and Stop while working, Hand back and Stop otherwise", () => {
    const working = chipHtml(OVERLAY_TOKENS.light, "working", false);
    expect(working).toContain("Working");
    expect(working).toContain('data-a="takeover"');
    expect(working).not.toContain('data-a="handback"');
    for (const state of ["paused", "human"] as const) {
      const html = chipHtml(OVERLAY_TOKENS.dark, state, false);
      expect(html).toContain('data-a="handback"');
      expect(html).toContain('data-a="stop"');
      expect(html).not.toContain('data-a="takeover"');
    }
    expect(chipLabel("human")).toBe("You have control");
  });
});

describe("overlay geometry", () => {
  it("rings the window and docks the chip above its top-right corner", () => {
    const geo = overlayGeometry({ x: 100, y: 100, width: 400, height: 300 });
    expect(geo.ring).toEqual({ x: 97, y: 97, width: 406, height: 306 });
    expect(geo.chip.x + geo.chip.width).toBe(500);
    expect(geo.chip.y + geo.chip.height).toBeLessThanOrEqual(100);
  });

  it("drops the chip below the window when the window touches the screen top", () => {
    const geo = overlayGeometry({ x: 0, y: 0, width: 40, height: 30 });
    expect(geo.chip.y).toBeGreaterThanOrEqual(30);
    expect(geo.ring.x).toBeLessThanOrEqual(0);
  });
});

describe("window refs and allowlist", () => {
  it("round-trips a window ref", () => {
    const ref = windowRefOf({ id: "0x2f", pid: 42 } as never);
    expect(ref).toBe("win:42:0x2f");
    expect(parseWindowRef(ref)).toEqual({ pid: 42, id: "0x2f" });
    expect(parseWindowRef("bogus")).toBeNull();
  });

  it("matches launch queries by id, label, path and basename", () => {
    const entries = [
      { id: "qb", label: "QuickBooks Desktop", path: "C:\\QB\\QBW32.EXE" },
      { id: "np", label: "Notepad", path: "notepad.exe" },
    ] as never;
    const q = "quickbooks desktop";
    expect(matchLaunchEntry(entries, q)).toMatchObject({ id: "qb" });
    expect(matchLaunchEntry(entries, "qbw32.exe")).toMatchObject({ id: "qb" });
    expect(matchLaunchEntry(entries, "C:\\QB\\QBW32.EXE")).toMatchObject({ id: "qb" });
    expect(matchLaunchEntry(entries, "powershell")).toBeNull();
    expect(matchLaunchEntry(entries, "  ")).toBeNull();
  });
});
