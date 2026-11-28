import type { AgentBindCommand } from "@t3tools/contracts";

/** Which bind made each guest's current server binding, so a stale release cannot clear a newer one. */
export const makeBindingLedger = () => {
  const boundBy = new Map<string, string>();
  return {
    shouldApply: (command: AgentBindCommand): boolean =>
      command.serverTab !== null ||
      command.releasesBindId === undefined ||
      boundBy.get(command.tabId) === command.releasesBindId,
    record: (command: AgentBindCommand, applied: boolean): void => {
      if (!applied) return;
      if (command.serverTab === null) boundBy.delete(command.tabId);
      else boundBy.set(command.tabId, command.bindId);
    },
    clear: (tabId: string): void => {
      boundBy.delete(tabId);
    },
  };
};

export type BindingLedger = ReturnType<typeof makeBindingLedger>;
