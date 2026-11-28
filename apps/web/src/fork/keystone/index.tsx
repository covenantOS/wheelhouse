import type { ForkShellContribution, ForkSlotProps } from "../slots";
import { ApprovalPill } from "./ApprovalPill";
import { KeystoneSidebarHeader } from "./KeystoneSidebarHeader";
import { TeachKeystoneButton } from "./TeachKeystoneButton";

function KeystoneToolbarSlot(_props: ForkSlotProps) {
  return <TeachKeystoneButton />;
}

function KeystoneStatusSlot(_props: ForkSlotProps) {
  return <ApprovalPill />;
}

function KeystonePanelTopSlot(_props: ForkSlotProps) {
  return <KeystoneSidebarHeader />;
}

export const contribution: ForkShellContribution = {
  id: "keystone",
  toolbar: KeystoneToolbarSlot,
  statusStrip: KeystoneStatusSlot,
  panelTop: KeystonePanelTopSlot,
};
