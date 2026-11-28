import type { AgentAuditEntry, SlpBrowserBridge } from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";

import { defaultAgentBridge, useAgentActivity } from "./agentActivityStore";
import {
  auditLine,
  corruptRecordsCopy,
  unknownOutcomesCopy,
  unsavedStopsCopy,
} from "./agentAudit.logic";

/** Settings > Browser > Agents: what agents did, newest first, origins only. */
export function AgentAuditList(props: {
  readonly bridge?: SlpBrowserBridge | undefined;
  readonly onError?: (error: unknown) => void;
}) {
  const bridge = props.bridge ?? defaultAgentBridge();
  const activity = useAgentActivity(bridge);
  const auditFailed = activity.audit?.healthy === false;
  const unknownOutcomes = unknownOutcomesCopy(activity.audit?.unknownOutcomes);
  const unsavedStops = unsavedStopsCopy(activity.audit?.unsavedStops);
  const corruptRecords = corruptRecordsCopy(activity.audit?.corruptFallbackRecords);
  const onError = props.onError;
  const [entries, setEntries] = useState<ReadonlyArray<AgentAuditEntry> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reads the audit log from the desktop bridge once per bridge while mounted.
  useEffect(() => {
    if (bridge === undefined) return;
    let current = true;
    void bridge
      .listAudit({})
      .then((result) => {
        if (current) setEntries(result.entries);
      })
      .catch((error: unknown) => onError?.(error));
    return () => {
      current = false;
    };
  }, [bridge, onError]);
  if (bridge === undefined || (entries === null && !auditFailed)) return null;
  return (
    <section className="flex flex-col gap-2">
      {!auditFailed ? null : (
        <p role="alert" className="text-pretty text-destructive text-sm">
          Agent actions are paused because audit logging is unavailable.
        </p>
      )}
      {unknownOutcomes === null ? null : (
        <p role="alert" className="text-pretty text-destructive text-sm">
          {unknownOutcomes}
        </p>
      )}
      {unsavedStops === null ? null : (
        <p role="alert" className="text-pretty text-destructive text-sm">
          {unsavedStops}
        </p>
      )}
      {corruptRecords === null ? null : (
        <p role="alert" className="text-pretty text-destructive text-sm">
          {corruptRecords}
        </p>
      )}
      <div className="flex items-center justify-between">
        <h3 className="font-medium text-sm">Agent activity</h3>
        <Button
          size="xs"
          variant="ghost"
          disabled={entries === null || entries.length === 0}
          onClick={() =>
            void bridge
              .clearAudit()
              .then(() => setEntries([]))
              .catch((error: unknown) => props.onError?.(error))
          }
        >
          Clear
        </Button>
      </div>
      {entries === null ? null : entries.length === 0 ? (
        <p className="text-muted-foreground text-sm">No agent activity yet.</p>
      ) : (
        <ol className="max-h-80 divide-y overflow-y-auto text-xs">
          {entries.map((entry) => {
            const line = auditLine(entry);
            return (
              <li key={entry.id} className="grid grid-cols-[auto_1fr_auto] gap-2 py-1">
                <time className="text-muted-foreground tabular-nums" dateTime={entry.at}>
                  {line.time}
                </time>
                <span className="truncate">
                  <span className="font-medium">{entry.principalLabel}</span> {line.action}
                  {entry.origin === null ? null : (
                    <span className="text-muted-foreground"> · {entry.origin}</span>
                  )}
                </span>
                <span className={line.problem ? "text-destructive" : "text-muted-foreground"}>
                  {line.outcome}
                  {line.count > 1 ? (
                    <span>
                      {`${line.outcome === "" ? "" : " · "}${line.count.toLocaleString()} times`}
                    </span>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
