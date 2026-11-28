import { createFileRoute } from "@tanstack/react-router";
import type { BrowserWindowId } from "@t3tools/contracts";

import { LittleArcShell } from "../fork/browser/shell/LittleArcShell";
import "../fork/browser/shell/browserShell.css";

export const Route = createFileRoute("/little/$windowId")({
  component: LittleWindowRoute,
});

function LittleWindowRoute() {
  const { windowId } = Route.useParams();
  return <LittleArcShell windowId={windowId as BrowserWindowId} />;
}
