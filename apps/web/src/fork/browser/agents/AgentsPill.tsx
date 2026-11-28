import type { SlpBrowserBridge } from "@t3tools/contracts";
import { Bot } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Kbd, KbdGroup } from "~/components/ui/kbd";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { cn } from "~/lib/utils";

import {
  agentCount,
  agentRows,
  anyDriving,
  rowDisplay,
  stopAllShortcutLabel,
  stoppingCopy,
  type AgentRow,
} from "./agentActivity.logic";
import { defaultAgentBridge, useAgentActivity } from "./agentActivityStore";
import { corruptRecordsCopy, unknownOutcomesCopy, unsavedStopsCopy } from "./agentAudit.logic";
import { AgentAvatar } from "./TabAgentBadge";

const platform = () => (typeof navigator === "undefined" ? "" : navigator.platform);

function AgentRowView(props: {
  readonly row: AgentRow;
  readonly titleFor?: ((row: AgentRow) => string | null) | undefined;
  readonly onStop: () => void;
}) {
  const { row } = props;
  const display = rowDisplay(row);
  const driving = row.kind === "lease" ? row.lease.driving : row.tab.driving;
  const detail =
    props.titleFor?.(row) ??
    (row.kind === "background"
      ? ((row.tab.title || row.tab.origin) ?? null)
      : row.lease.state === "human-control"
        ? "You're in control"
        : row.lease.mode === "read"
          ? "Reading"
          : null);
  return (
    <li className="flex items-center gap-2 py-1.5">
      <AgentAvatar display={display} driving={driving} />
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-sm">{display.label}</p>
        {detail === null ? null : (
          <p className="truncate text-muted-foreground text-xs">{detail}</p>
        )}
      </div>
      <Button size="xs" variant="ghost-destructive" onClick={props.onStop}>
        Stop
      </Button>
    </li>
  );
}

/**
 * The toolbar pill listing every agent at work across spaces, with Stop per row and Stop all. Renders nothing while no agent holds a tab.
 */
export function AgentsPill(props: {
  readonly bridge?: SlpBrowserBridge | undefined;
  readonly titleFor?: (row: AgentRow) => string | null;
  readonly onError?: (error: unknown) => void;
}) {
  const bridge = props.bridge ?? defaultAgentBridge();
  const activity = useAgentActivity(bridge);
  const count = agentCount(activity);
  const auditFailed = activity.audit?.healthy === false;
  const unknownOutcomes = unknownOutcomesCopy(activity.audit?.unknownOutcomes);
  const unsavedStops = unsavedStopsCopy(activity.audit?.unsavedStops);
  const corruptRecords = corruptRecordsCopy(activity.audit?.corruptFallbackRecords);
  if (
    bridge === undefined ||
    (count === 0 &&
      !auditFailed &&
      unknownOutcomes === null &&
      unsavedStops === null &&
      corruptRecords === null)
  )
    return null;
  const fail = (error: unknown) => props.onError?.(error);
  const rows = agentRows(activity);
  const stopping = activity.stopping ?? [];
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            size="xs"
            variant="outline"
            aria-label={auditFailed ? "Agents: audit unavailable" : `Agents: ${count}`}
          >
            <Bot
              className={cn(
                anyDriving(activity) && "text-primary motion-safe:animate-pulse",
                auditFailed && "text-destructive",
              )}
            />
            <span className="tabular-nums">{count}</span>
          </Button>
        }
      />
      <PopoverPopup width="md" padding="compact" align="end">
        {!auditFailed ? null : (
          <p role="alert" className="mb-2 border-b pb-2 text-pretty text-destructive text-xs">
            Agent actions are paused because audit logging is unavailable. Stop still works.
          </p>
        )}
        {unknownOutcomes === null ? null : (
          <p role="alert" className="mb-2 border-b pb-2 text-pretty text-destructive text-xs">
            {unknownOutcomes}
          </p>
        )}
        {unsavedStops === null ? null : (
          <p role="alert" className="mb-2 border-b pb-2 text-pretty text-destructive text-xs">
            {unsavedStops}
          </p>
        )}
        {corruptRecords === null ? null : (
          <p role="alert" className="mb-2 border-b pb-2 text-pretty text-destructive text-xs">
            {corruptRecords}
          </p>
        )}
        {stopping.length === 0 ? null : (
          <section aria-label="Still stopping" className="mb-2 border-b pb-2">
            <p className="font-medium text-muted-foreground text-xs">Still stopping</p>
            <ul>
              {stopping.map((entry) => (
                <li
                  key={`${entry.threadId}:${entry.tabId ?? ""}:${entry.reason}:${entry.since}`}
                  className="flex items-center gap-2 py-1.5"
                >
                  <AgentAvatar display={entry.display} driving={false} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-sm">{entry.display.label}</p>
                    <p className="text-pretty text-muted-foreground text-xs">
                      {stoppingCopy(entry)}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
        <ul className="divide-y">
          {rows.map((row) => (
            <AgentRowView
              key={row.key}
              row={row}
              titleFor={props.titleFor}
              onStop={
                row.kind === "lease"
                  ? () => void bridge.stopLease({ leaseId: row.lease.leaseId }).catch(fail)
                  : () => void bridge.stopAgent({ threadId: row.tab.threadId }).catch(fail)
              }
            />
          ))}
        </ul>
        <div className="mt-2 flex items-center justify-between gap-2 border-t pt-2">
          <KbdGroup>
            {stopAllShortcutLabel(platform()).map((key) => (
              <Kbd key={key}>{key}</Kbd>
            ))}
          </KbdGroup>
          <Button
            size="xs"
            variant="destructive"
            onClick={() => void bridge.stopAllAgents().catch(fail)}
          >
            Stop all
          </Button>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
