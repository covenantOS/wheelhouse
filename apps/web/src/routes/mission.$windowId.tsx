import { createFileRoute } from "@tanstack/react-router";
import type { BrowserWindowId } from "@t3tools/contracts";

import { MissionWindowRoot } from "../fork/mission/MissionWindowRoot";

export const Route = createFileRoute("/mission/$windowId")({
  component: MissionWindowRoute,
});

function MissionWindowRoute() {
  const { windowId } = Route.useParams();
  return <MissionWindowRoot windowId={windowId as BrowserWindowId} />;
}
