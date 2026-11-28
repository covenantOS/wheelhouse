import { describe, expect, it } from "vite-plus/test";

import type { DownloadPlacement } from "@t3tools/contracts";

import { crumbs, displayName, folderInput, pushPlacement, reasonLabel } from "./model";

const placement = (overrides: Partial<DownloadPlacement> = {}): DownloadPlacement => ({
  path: "C:\\SLP Files\\kincaid-electric\\Panel upgrade\\Invoices\\2026-11-17 invoice-1042.pdf",
  client: "kincaid-electric" as DownloadPlacement["client"],
  project: "Panel upgrade",
  kind: "Invoices",
  reason: "rule",
  origin: "https://app.quickbooks.test" as DownloadPlacement["origin"],
  placedAt: "2026-11-17T12:00:00.000Z" as DownloadPlacement["placedAt"],
  ...overrides,
});

describe("download toast model", () => {
  it("shows crumbs with Personal and General for the unsorted case", () => {
    expect(crumbs(placement()).map((crumb) => crumb.label)).toEqual([
      "Kincaid Electric",
      "Panel upgrade",
      "Invoices",
    ]);
    expect(
      crumbs(placement({ client: null, project: null, kind: "Other" })).map((crumb) => crumb.label),
    ).toEqual(["Personal", "General", "Other"]);
  });

  it("names the file without the sorter's date and explains the placement", () => {
    expect(displayName(placement())).toBe("invoice-1042.pdf");
    expect(
      displayName(
        placement({
          path: "/home/user/Wheelhouse Files/Personal/General/Other/2026-11-17 a b.csv",
        }),
      ),
    ).toBe("a b.csv");
    expect(reasonLabel(placement())).toBe("Your rule");
    expect(reasonLabel(placement({ reason: "default" }))).toBe("No match yet");
  });

  it("keeps the three newest and dedupes by path", () => {
    let list: ReadonlyArray<DownloadPlacement> = [];
    for (const name of ["a", "b", "c", "d"])
      list = pushPlacement(list, placement({ path: `/x/${name}.pdf` }));
    expect(list.map((entry) => entry.path)).toEqual(["/x/d.pdf", "/x/c.pdf", "/x/b.pdf"]);
    expect(pushPlacement(list, placement({ path: "/x/c.pdf" })).map((entry) => entry.path)).toEqual(
      ["/x/c.pdf", "/x/d.pdf", "/x/b.pdf"],
    );
  });

  it("cleans folder input and treats the placeholder names as empty", () => {
    expect(folderInput("  Kincaid / Electric ")).toBe("Kincaid Electric");
    expect(folderInput("Personal")).toBeNull();
    expect(folderInput("General")).toBeNull();
    expect(folderInput("   ")).toBeNull();
  });
});
