/* oxlint-disable shadcn/no-unknown-classes -- Panel classes are defined in the Carbon Copy skin. */
import { ExternalLinkIcon, HistoryIcon, PlusIcon, XIcon } from "lucide-react";
import type { KeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";

import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "~/components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

import type { PanelThreadOption } from "./panelThreads.ts";
import { PanelTopMount } from "../shell/mountPoints";

export interface PanelEnvironmentOption {
  readonly environmentId: string;
  readonly label: string;
}

export interface AgentPanelViewProps {
  readonly width: number;
  readonly threadTitle: string | null;
  readonly threads: ReadonlyArray<PanelThreadOption>;
  readonly activeThreadId: string | null;
  readonly environments: ReadonlyArray<PanelEnvironmentOption>;
  readonly environmentId: string | null;
  readonly chat: ReactNode;
  /** Shown in place of the chat while the panel has no thread: a composer ready to type. */
  readonly draft?: ReactNode;
  readonly footer: ReactNode;
  /** Wave 2 `panelTop` slot: the business card, run checklist and approval chips. */
  readonly top?: ReactNode;
  readonly creatingThread: boolean;
  readonly onSelectThread: (thread: PanelThreadOption) => void;
  readonly onNewThread: () => void;
  readonly onOpenInT3Window: () => void;
  readonly onClose?: (() => void) | undefined;
  /** Optional first step: opens the T3 window, where agents are installed and turned on. */
  readonly onSetUpAgent?: (() => void) | undefined;
  readonly onSelectEnvironment: (environmentId: string) => void;
  readonly onResizeStart: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onResizeStep: (delta: number) => void;
}

const KEYBOARD_STEP = 16;

export function AgentPanelView(props: AgentPanelViewProps) {
  const showEnvironmentPicker = props.environments.length > 1;

  const onResizeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      props.onResizeStep(KEYBOARD_STEP);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      props.onResizeStep(-KEYBOARD_STEP);
    }
  };

  return (
    <div
      data-slp-agent-panel=""
      className="wh slp-agent-panel relative flex h-full min-h-0 flex-col"
      style={{ width: props.width }}
    >
      <div
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label="Resize agent panel"
        aria-valuenow={props.width}
        data-slp-agent-panel-resize=""
        onPointerDown={props.onResizeStart}
        onKeyDown={onResizeKeyDown}
        className="slp-agent-panel-resize absolute inset-y-0 left-0 z-30 w-2 cursor-col-resize touch-none outline-none"
      />
      <header className="slp-agent-panel-header flex shrink-0 items-center gap-1">
        <div className="slp-agent-panel-title flex min-w-0 items-baseline gap-2">
          <h2>Agent</h2>
          {props.threadTitle === null ? null : (
            <span className="truncate">{props.threadTitle}</span>
          )}
        </div>
        <span className="ml-auto" />
        <Menu>
          <Tooltip>
            <TooltipTrigger
              render={
                <MenuTrigger
                  render={
                    <Button variant="ghost" size="icon-xs" aria-label="Threads">
                      <HistoryIcon />
                    </Button>
                  }
                />
              }
            />
            <TooltipPopup side="bottom">Threads</TooltipPopup>
          </Tooltip>
          <MenuPopup align="end" className="min-w-64 max-w-80">
            {props.threads.length === 0 ? (
              <MenuItem disabled>No threads yet</MenuItem>
            ) : (
              <MenuGroup>
                <MenuGroupLabel>Recent</MenuGroupLabel>
                <MenuRadioGroup value={props.activeThreadId ?? ""}>
                  {props.threads.map((thread) => (
                    <MenuRadioItem
                      key={thread.threadId}
                      value={thread.threadId}
                      onClick={() => props.onSelectThread(thread)}
                    >
                      <span className="truncate">{thread.title}</span>
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuGroup>
            )}
            {showEnvironmentPicker ? (
              <MenuGroup>
                <MenuGroupLabel>Machine</MenuGroupLabel>
                <MenuRadioGroup
                  value={props.environmentId ?? ""}
                  onValueChange={(value: string) => props.onSelectEnvironment(value)}
                >
                  {props.environments.map((entry) => (
                    <MenuRadioItem key={entry.environmentId} value={entry.environmentId}>
                      {entry.label}
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuGroup>
            ) : null}
          </MenuPopup>
        </Menu>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="New thread"
                disabled={props.creatingThread}
                onClick={props.onNewThread}
              >
                <PlusIcon />
              </Button>
            }
          />
          <TooltipPopup side="bottom">New thread</TooltipPopup>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="Open in T3 window"
                onClick={props.onOpenInT3Window}
              >
                <ExternalLinkIcon />
              </Button>
            }
          />
          <TooltipPopup side="bottom">Open in T3 window</TooltipPopup>
        </Tooltip>
        {props.onClose === undefined ? null : (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Close agent panel"
                  onClick={props.onClose}
                >
                  <XIcon />
                </Button>
              }
            />
            <TooltipPopup side="bottom">Close (Esc)</TooltipPopup>
          </Tooltip>
        )}
      </header>
      <PanelTopMount>{props.top}</PanelTopMount>

      <div className="flex min-h-0 flex-1 flex-col">
        {props.chat ?? props.draft ?? (
          <div className="slp-agent-panel-empty flex min-h-0 flex-1 flex-col items-center justify-center text-center">
            <p>No thread in this window.</p>
            <Button size="sm" onClick={props.onNewThread} disabled={props.creatingThread}>
              New thread
            </Button>
            {props.onSetUpAgent === undefined ? null : (
              <Button size="sm" variant="ghost" onClick={props.onSetUpAgent}>
                Set up an agent
              </Button>
            )}
          </div>
        )}
      </div>
      <div className="slp-agent-panel-footer shrink-0 empty:hidden">{props.footer}</div>
    </div>
  );
}
