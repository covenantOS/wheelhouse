import type { BrowserWindowId } from "@t3tools/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import {
  forkCommandProviders,
  renderForkFolderRows,
  renderForkSlot,
  type ForkFolderRowsProps,
  type ForkShellContribution,
} from "./slots";
import { WAVE2_CONTRIBUTIONS } from "./wave2";

const windowId = "window-1" as BrowserWindowId;

describe("wave 2 shell slots", () => {
  it("renders each lane's component for a slot in order and nothing for empty lanes", () => {
    const contributions: ReadonlyArray<ForkShellContribution> = [
      { id: "empty" },
      { id: "first", appsRail: (props) => <span>rail {props.windowId}</span> },
      { id: "second", appsRail: () => <span>second</span>, rightDock: () => <span>dock</span> },
    ];
    expect(
      renderToStaticMarkup(<nav>{renderForkSlot(contributions, "appsRail", { windowId })}</nav>),
    ).toBe("<nav><span>rail window-1</span><span>second</span></nav>");
    expect(
      renderToStaticMarkup(<div>{renderForkSlot(contributions, "statusStrip", { windowId })}</div>),
    ).toBe("<div></div>");
  });

  it("lists the lanes that fill each slot, in merge order", () => {
    const fillers = (slot: keyof ForkShellContribution) =>
      WAVE2_CONTRIBUTIONS.filter((contribution) => contribution[slot] !== undefined).map(
        (contribution) => contribution.id,
      );
    expect(fillers("appsRail")).toEqual([]);
    expect(fillers("statusStrip")).toEqual([
      "keystone",
      "onboarding",
      "adopt",
      "approvals",
      "secrets",
      "personas",
    ]);
    expect(fillers("rightDock")).toEqual(["tidy", "runs"]);
    expect(fillers("panelTop")).toEqual(["keystone", "boosts", "personas"]);
    expect(fillers("toolbar")).toEqual(["keystone"]);
    expect(fillers("pageOverlay")).toEqual(["approvals", "human", "files", "siteTools"]);
    expect(fillers("folderRows")).toEqual([]);
    expect(new Set(WAVE2_CONTRIBUTIONS.map((contribution) => contribution.id)).size).toBe(
      WAVE2_CONTRIBUTIONS.length,
    );
    expect(forkCommandProviders(WAVE2_CONTRIBUTIONS).map((provider) => provider.id)).toEqual([
      "mission",
      "history",
      "personas",
    ]);
  });

  it("renders folder rows for the folder it is given", () => {
    const contributions: ReadonlyArray<ForkShellContribution> = [
      { id: "rows", folderRows: (props) => <li>{props.folder.title} row</li> },
    ];
    const folder = { id: "folder-1", title: "Leads" } as unknown as ForkFolderRowsProps["folder"];
    expect(
      renderToStaticMarkup(<ul>{renderForkFolderRows(contributions, { windowId, folder })}</ul>),
    ).toBe("<ul><li>Leads row</li></ul>");
  });
});
