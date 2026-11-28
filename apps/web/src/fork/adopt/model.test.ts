import { describe, expect, it } from "vite-plus/test";

import { adoptedSummary, linkSteps, pendingChanges, reentryLine, type AdoptItem } from "./model";

const item = (status: AdoptItem["status"]): AdoptItem => ({
  key: status,
  kind: "provider-instance",
  label: status,
  detail: "",
  status,
});

describe("adopt model", () => {
  it("counts only the items a run would write", () => {
    expect(
      pendingChanges([
        item("add"),
        item("update"),
        item("overwrite"),
        item("unchanged"),
        item("conflict"),
      ]),
    ).toBe(3);
  });

  it("describes where a secret has to be entered again without any value", () => {
    expect(
      reentryLine({
        itemKey: "provider:pi",
        label: "pi",
        field: "MORPH_API_KEY",
        kind: "environment",
      }),
    ).toBe("pi: environment variable MORPH_API_KEY");
    expect(
      reentryLine({
        itemKey: "provider:kiro",
        label: "kiro",
        field: "KIRO_ACCESS",
        kind: "secret-reference",
        secretProvider: "onepassword",
      }),
    ).toContain("onepassword");
  });

  it("summarizes a run in plain words", () => {
    expect(
      adoptedSummary({
        written: ["provider:a", "provider:b", "favorites"],
        skippedConflicts: ["provider:c"],
        reentry: [{ itemKey: "x", label: "x", field: "y", kind: "config" }],
      }),
    ).toBe(
      "Brought over 2 agents from T3 Code. 1 key to enter again. 1 left alone because you changed it here.",
    );
  });

  it("puts the discovered T3 address in the link steps", () => {
    const steps = linkSteps({
      origin: "http://127.0.0.1:3773",
      running: true,
      serverVersion: null,
    });
    expect(steps.map((step) => step.title)).toContain("For Lewis");
    expect(steps[1]?.body).toContain("http://127.0.0.1:3773");
    expect(linkSteps(null)[1]?.body).toContain("its address");
  });
});
