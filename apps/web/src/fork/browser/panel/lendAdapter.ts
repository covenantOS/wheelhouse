/** The panel's side of the lend handshake: the desktop bridge's `lendTab` and `returnTab`, with errors turned into results. */
import type {
  AgentLease,
  AgentLeaseId,
  LendTabInput,
  SlpBrowserBridge,
  TabLeaseMode,
} from "@t3tools/contracts";

export type PanelLendResult =
  | { readonly _tag: "lent"; readonly lease: AgentLease }
  | { readonly _tag: "unavailable"; readonly reason: string }
  | { readonly _tag: "failed"; readonly reason: string };

export type PanelReturnResult =
  | { readonly _tag: "returned" }
  | { readonly _tag: "unavailable"; readonly reason: string }
  | { readonly _tag: "failed"; readonly reason: string };

function reasonOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Lends a tab to a thread. The lease is read or act, and `fromPanel` tells the desktop the user
 * asked for it, so no approval prompt appears.
 */
export async function requestPanelLend(
  bridge: SlpBrowserBridge | undefined,
  input: {
    readonly itemId: LendTabInput["itemId"];
    readonly thread: LendTabInput["thread"];
    readonly mode: TabLeaseMode;
  },
): Promise<PanelLendResult> {
  if (bridge === undefined) {
    return { _tag: "unavailable", reason: "This build has no Wheelhouse bridge." };
  }
  try {
    const lease = await bridge.lendTab({
      itemId: input.itemId,
      thread: input.thread,
      mode: input.mode,
      fromPanel: true,
    });
    return { _tag: "lent", lease };
  } catch (error) {
    return { _tag: "failed", reason: reasonOf(error) };
  }
}

/** Gives a lent tab back to the user. */
export async function returnPanelLend(
  bridge: SlpBrowserBridge | undefined,
  leaseId: AgentLeaseId,
): Promise<PanelReturnResult> {
  if (bridge === undefined) {
    return { _tag: "unavailable", reason: "This build has no Wheelhouse bridge." };
  }
  try {
    await bridge.returnTab({ leaseId });
    return { _tag: "returned" };
  } catch (error) {
    return { _tag: "failed", reason: reasonOf(error) };
  }
}
