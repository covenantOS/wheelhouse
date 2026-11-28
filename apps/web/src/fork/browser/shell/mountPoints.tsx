/* oxlint-disable shadcn/no-unknown-classes -- Shell mount geometry is defined in browserShell.css. */
import { LayoutList, X } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "~/components/ui/button";

export const AGENT_PANEL_MOUNT_ID = "slp-browser-agent-panel";
const AGENT_INDICATORS_MOUNT_ID = "slp-browser-agent-indicators";

export function AgentPanelMount({ children }: { readonly children?: ReactNode }) {
  return (
    <aside id={AGENT_PANEL_MOUNT_ID} className="slp-agent-panel-mount" aria-label="Agent panel">
      {children}
    </aside>
  );
}

/** Wave 2 slots; each collapses when nothing renders into it. */
export function AppsRailMount({ children }: { readonly children?: ReactNode }) {
  return (
    <nav className="slp-apps-rail-mount" aria-label="Apps">
      {children}
    </nav>
  );
}

export function StatusStripMount({ children }: { readonly children?: ReactNode }) {
  return (
    <div className="slp-status-strip-mount" role="status">
      {children}
    </div>
  );
}

export function RightDockMount(props: {
  readonly children?: ReactNode;
  readonly onClose: () => void;
}) {
  return (
    <aside className="slp-right-dock-mount" aria-label="Dock">
      <header className="slp-dock-header">
        <h2>Dock</h2>
        <Button variant="ghost" size="icon-sm" aria-label="Close dock" onClick={props.onClose}>
          <X />
        </Button>
      </header>
      <div className="slp-dock-body">{props.children}</div>
    </aside>
  );
}

export function DockToggle(props: { readonly open: boolean; readonly onToggle: () => void }) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label="Toggle dock"
      aria-pressed={props.open}
      title="Dock: runs, live folders, docked apps"
      onClick={props.onToggle}
    >
      <LayoutList />
    </Button>
  );
}

export function PanelTopMount({ children }: { readonly children?: ReactNode }) {
  return <div className="slp-panel-top-mount">{children}</div>;
}

export function AgentIndicatorsMount({ children }: { readonly children?: ReactNode }) {
  return (
    <div id={AGENT_INDICATORS_MOUNT_ID} className="slp-agent-indicators-mount">
      {children}
    </div>
  );
}
