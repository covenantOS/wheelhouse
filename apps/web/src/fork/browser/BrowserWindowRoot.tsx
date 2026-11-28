import type { BrowserItem, BrowserItemId, BrowserWindowId } from "@t3tools/contracts";

import { AddProjectToMachineDialogHost } from "~/components/AddProjectToMachineDialog";
import { ConfirmDialogHost } from "~/components/ConfirmDialogHost";
import { CustomSnoozeDialogHost } from "~/components/CustomSnoozeDialog";
import { GuestShareDialogHost } from "~/components/chat/GuestShareControls";
import { UseInAnotherAppDialogHost } from "~/components/mcp/UseInAnotherAppDialog";

import { AgentIndicators, AgentsPill, PageAgentRing, TabAgentBadge } from "./agents";
import { CredentialSavePrompt } from "./autofill/CredentialSavePrompt";
import { AgentPanel } from "./panel";
import { BrowserShell } from "./shell/BrowserShell";
import type { BrowserShellSlots } from "./shell/types";
import {
  forkCommandProviders,
  renderForkFolderRows,
  renderForkPageOverlays,
  renderForkSlot,
} from "../slots";
import { WAVE2_CONTRIBUTIONS } from "../wave2";

const WAVE2_COMMAND_PROVIDERS = forkCommandProviders(WAVE2_CONTRIBUTIONS);

const renderAgentIndicators: NonNullable<BrowserShellSlots["agentIndicators"]> = ({
  windowId,
  activeItemId,
  titleFor,
  reportError,
}) => (
  <div className="flex flex-col items-end gap-2">
    <AgentIndicators activeItemId={activeItemId} titleFor={titleFor} onError={reportError} />
    <CredentialSavePrompt windowId={windowId} onError={reportError} />
  </div>
);

const renderTabBadge = (itemId: BrowserItemId) => <TabAgentBadge itemId={itemId} />;

const renderPageOverlay = (windowId: BrowserWindowId) => (itemId: BrowserItemId) => (
  <>
    <PageAgentRing itemId={itemId} />
    {renderForkPageOverlays(WAVE2_CONTRIBUTIONS, { windowId, itemId })}
  </>
);

const renderFolderRows = (windowId: BrowserWindowId) => (folder: BrowserItem) =>
  renderForkFolderRows(WAVE2_CONTRIBUTIONS, { windowId, folder });

/**
 * Browser window shell + slots (`BrowserShell`). `WAVE2_CONTRIBUTIONS` wires the Keystone sidebar
 * header (`panelTop`), Teach Keystone (`toolbar`), and Policy Firewall approval pill (`statusStrip`).
 */
export function BrowserWindowRoot(props: { readonly windowId: BrowserWindowId }) {
  const { windowId } = props;
  const slotProps = { windowId };
  return (
    <>
      <BrowserShell
        windowId={windowId}
        slots={{
          agentPanel: (
            <AgentPanel
              windowId={windowId}
              top={renderForkSlot(WAVE2_CONTRIBUTIONS, "panelTop", slotProps)}
            />
          ),
          agentIndicators: renderAgentIndicators,
          toolbar: (
            <>
              <AgentsPill />
              {renderForkSlot(WAVE2_CONTRIBUTIONS, "toolbar", slotProps)}
            </>
          ),
          tabBadge: renderTabBadge,
          pageOverlay: renderPageOverlay(windowId),
          folderRows: renderFolderRows(windowId),
          appsRail: renderForkSlot(WAVE2_CONTRIBUTIONS, "appsRail", slotProps),
          statusStrip: renderForkSlot(WAVE2_CONTRIBUTIONS, "statusStrip", slotProps),
          rightDock: renderForkSlot(WAVE2_CONTRIBUTIONS, "rightDock", slotProps),
          commandProviders: WAVE2_COMMAND_PROVIDERS,
        }}
      />
      <ConfirmDialogHost />
      <CustomSnoozeDialogHost />
      <GuestShareDialogHost />
      <AddProjectToMachineDialogHost />
      <UseInAnotherAppDialogHost />
    </>
  );
}
