import { createFileRoute } from "@tanstack/react-router";
import type { BrowserWindowId } from "@t3tools/contracts";

import { BrowserWindowRoot } from "../fork/browser/BrowserWindowRoot";
import "../fork/browser/shell/browserShell.css";

export const Route = createFileRoute("/browser/$windowId")({
  component: BrowserWindowRoute,
});

function BrowserWindowRoute() {
  const { windowId } = Route.useParams();
  return <BrowserWindowRoot windowId={windowId as BrowserWindowId} />;
}
