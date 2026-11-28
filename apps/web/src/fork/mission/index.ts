import { MISSION_VIEWS, type BrowserWindowId, type MissionView } from "@t3tools/contracts";

import type { CommandBarProvider, CommandBarProviderResult } from "../browser/commandBar/providers";
import { areaClient } from "../history/areaClient";
import type { ForkShellContribution } from "../slots";

const VIEW_TITLE: Record<MissionView, string> = {
  office: "Office",
  grid: "Grid",
  board: "Board",
  timeline: "Timeline",
  goals: "Goals",
  cache: "Cache and cost",
  bench: "Bench",
};

const words = (text: string) =>
  text
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== "");

const matches = (query: string, title: string) => {
  const needles = words(query);
  const haystack = words(`mission control agents ${title}`);
  return (
    needles.length > 0 &&
    needles.every((needle) => haystack.some((word) => word.startsWith(needle)))
  );
};

async function openMissionControl(view: MissionView | null): Promise<BrowserWindowId> {
  const opened = await areaClient.invoke<BrowserWindowId>("mission", "open", { view });
  if (opened === null) throw new Error("Mission control opens from the Wheelhouse desktop app.");
  return opened;
}

const missionCommandProvider: CommandBarProvider = {
  id: "mission",
  label: "Mission control",
  search: async ({ query }) => {
    const entries: ReadonlyArray<readonly [MissionView | null, string]> = [
      [null, "Mission control"],
      ...MISSION_VIEWS.map((view) => [view, `Mission control: ${VIEW_TITLE[view]}`] as const),
    ];
    return entries
      .filter(([, title]) => matches(query, title))
      .map(([view, title], index): CommandBarProviderResult => ({
        id: `mission-${view ?? "last"}`,
        title,
        subtitle:
          view === null
            ? "Every agent at work, in its own window"
            : "Open mission control on this view",
        score: 1.5 - index / 100,
        run: async () => {
          await openMissionControl(view);
        },
      }));
  },
};

/**
 * mission control opens in its own shell-less window. The
 * command bar is its entry point in browser windows; "mission" or a view name lists it.
 */
export const contribution: ForkShellContribution = {
  id: "mission",
  commandProviders: [missionCommandProvider],
};
