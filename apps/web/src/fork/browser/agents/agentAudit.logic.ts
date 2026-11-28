import type { AgentAuditEntry } from "@t3tools/contracts";

const ACTIONS: Record<AgentAuditEntry["operation"], string> = {
  grant: "was let in",
  revoke: "was revoked",
  "lend-request": "asked for a tab",
  lend: "borrowed a tab",
  return: "returned a tab",
  "take-over": "lost control to you",
  "hand-back": "got control back",
  stop: "was stopped",
  "stop-all": "was stopped with all agents",
  handoff: "asked you for help",
  "tool-call": "used",
  "audit-recovery": "audit logging recovered",
};

export const auditLine = (entry: AgentAuditEntry, locale?: string) => {
  const action =
    entry.operation === "tool-call" && entry.toolName !== null
      ? `used ${entry.toolName}`
      : entry.operation === "stop-all" && entry.principalLabel === "You"
        ? "stopped all agents"
        : ACTIONS[entry.operation];
  const outcome =
    entry.result === "ok"
      ? ""
      : entry.result === "unknown"
        ? "outcome unknown, may have taken effect"
        : entry.result === "pending"
          ? "in progress"
          : entry.reason === null
            ? entry.result
            : `${entry.result}: ${entry.reason}`;
  return {
    time: new Date(entry.at).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }),
    action,
    outcome,
    problem: entry.result === "denied" || entry.result === "failed" || entry.result === "unknown",
    count: entry.count ?? 1,
    firstAt: entry.firstAt ?? entry.at,
  };
};

/** Actions the server sent before it last stopped without recording how they ended. */
export const unknownOutcomesCopy = (count: number | undefined) =>
  count === undefined || count === 0
    ? null
    : `${count.toLocaleString()} agent ${count === 1 ? "action" : "actions"} ran when the app last closed and may have taken effect. Check the activity log.`;

export const unsavedStopsCopy = (count: number | undefined) =>
  count === undefined || count === 0
    ? null
    : `${count === 1 ? "A stop" : `${count.toLocaleString()} stops`} took effect now but could not be saved. Wheelhouse keeps retrying. If the app quits first, ${count === 1 ? "that agent stays" : "those agents stay"} paused until you resume ${count === 1 ? "it" : "them"}.`;

export const corruptRecordsCopy = (count: number | undefined) =>
  count === undefined || count === 0
    ? null
    : `${count.toLocaleString()} saved audit ${count === 1 ? "record was" : "records were"} damaged and set aside. Clear the activity log to dismiss this.`;
