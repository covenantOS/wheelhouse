import type { KeystoneCloudConfig, KeystoneExecutionTarget } from "@t3tools/contracts";
import { CloudIcon, CpuIcon, LaptopIcon, Link2Icon } from "lucide-react";

import {
  setKeystoneExecutionTarget,
  useKeystoneUiState,
  type KeystoneBridgeStatus,
} from "./client";

export interface KeystoneSidebarHeaderProps {
  readonly cloud?: KeystoneCloudConfig | undefined;
  readonly bridgeStatus?: KeystoneBridgeStatus | undefined;
  readonly error?: string | null | undefined;
  readonly byoSessionLabel?: string | undefined;
  readonly onChangeTarget?: ((target: KeystoneExecutionTarget) => void) | undefined;
}

const displayEndpoint = (rawUrl: string): string => {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`;
  } catch {
    return rawUrl;
  }
};

/**
 * Clean Keystone Cloud connection and local BYO-subscription T3 agent/swarm sidebar header.
 */
export function KeystoneSidebarHeader(props: KeystoneSidebarHeaderProps) {
  const ui = useKeystoneUiState();
  const cloud = props.cloud ?? ui.status.cloud;
  const bridgeStatus =
    props.bridgeStatus ?? (props.cloud !== undefined ? "ready" : ui.bridgeStatus);
  const errorMessage =
    props.error !== undefined ? props.error : props.cloud !== undefined ? null : ui.error;
  const byoSessionLabel = props.byoSessionLabel ?? "BYO subscriptions: T3 Agent and Swarm ready";

  const handleTarget = (target: KeystoneExecutionTarget) => {
    if (props.onChangeTarget !== undefined) {
      props.onChangeTarget(target);
      return;
    }
    void setKeystoneExecutionTarget(target);
  };

  return (
    <section
      aria-label="Keystone Cloud connection"
      data-keystone-sidebar-header=""
      className="flex flex-col gap-2 border-b border-border bg-card/60 px-3 py-2.5 text-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <CloudIcon className="size-3.5 shrink-0 text-foreground" aria-hidden="true" />
          <span className="truncate font-semibold text-foreground">Keystone Cloud</span>
        </div>
        <span
          data-keystone-connection-status={
            bridgeStatus !== "ready" ? bridgeStatus : cloud.connected ? "connected" : "local"
          }
          className={
            bridgeStatus === "error"
              ? "inline-flex items-center gap-1 rounded-full bg-destructive/15 px-2 py-0.5 text-2xs font-medium text-destructive"
              : cloud.connected && bridgeStatus === "ready"
                ? "inline-flex items-center gap-1 rounded-full bg-success/15 px-2 py-0.5 text-2xs font-medium text-success-foreground"
                : "inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-2xs font-medium text-muted-foreground"
          }
        >
          {bridgeStatus === "error"
            ? "Bridge error"
            : bridgeStatus === "unknown"
              ? "Status unknown"
              : cloud.connected
                ? `Connected${cloud.workspaceName ? `: ${cloud.workspaceName}` : ""}`
                : "Local ready"}
        </span>
      </div>
      {errorMessage ? (
        <div role="alert" data-keystone-sidebar-error="" className="text-2xs text-destructive">
          {errorMessage}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
        <span className="inline-flex items-center gap-1 rounded border border-border/70 bg-background px-1.5 py-0.5 font-mono">
          <Link2Icon className="size-2.5" aria-hidden="true" />
          {displayEndpoint(cloud.mcpUrl)}
        </span>
        <span className="inline-flex items-center gap-1 rounded border border-border/70 bg-background px-1.5 py-0.5 font-mono">
          {displayEndpoint(cloud.gatewayUrl)}
        </span>
      </div>

      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex min-w-0 items-center gap-1 truncate text-2xs text-muted-foreground">
          <CpuIcon className="size-3 shrink-0" aria-hidden="true" />
          <span className="truncate">{byoSessionLabel}</span>
        </span>
        <div
          role="group"
          aria-label="Sidebar execution target"
          className="inline-flex shrink-0 items-center rounded border border-border bg-muted/40 p-0.5 text-3xs"
        >
          <button
            type="button"
            aria-pressed={cloud.executionTarget === "local"}
            onClick={() => handleTarget("local")}
            className={
              cloud.executionTarget === "local"
                ? "inline-flex items-center gap-1 rounded bg-background px-1.5 py-0.5 font-medium text-foreground shadow-xs"
                : "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground hover:text-foreground"
            }
          >
            <LaptopIcon className="size-2.5" aria-hidden="true" />
            Local
          </button>
          <button
            type="button"
            aria-pressed={cloud.executionTarget === "keystone_computer"}
            onClick={() => handleTarget("keystone_computer")}
            className={
              cloud.executionTarget === "keystone_computer"
                ? "inline-flex items-center gap-1 rounded bg-background px-1.5 py-0.5 font-medium text-foreground shadow-xs"
                : "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground hover:text-foreground"
            }
          >
            <CloudIcon className="size-2.5" aria-hidden="true" />
            Cloud
          </button>
        </div>
      </div>
    </section>
  );
}
