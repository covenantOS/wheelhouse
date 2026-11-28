import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import type {
  BrowserStoreSnapshot,
  BrowserThreadRef,
  BrowserWindowId,
  SlpBrowserBridge,
} from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { useComposerDraftStore } from "~/composerDraftStore";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useQuietThreadShell } from "~/state/entities";

import { selectActiveTab, selectActiveTabFavicon } from "./panelBridge.ts";
import { setPanelContextRecords } from "./panelContextRecords.ts";
import { PanelLeaseController } from "./panelLeaseController.ts";
import { planPanelSend, type PanelSendMode, type PanelTabContext } from "./panelSend.ts";
import {
  readPanelStorage,
  readPinnedShare,
  resolveShareThisTab,
  writePinnedShare,
  type PanelShareChoice,
} from "./panelShare.ts";

export interface PanelTabSharing {
  readonly tab: PanelTabContext | null;
  readonly faviconUrl: string | null;
  readonly shareThisTab: boolean;
  readonly mode: PanelSendMode;
  readonly setShare: (share: boolean) => void;
}

export function usePanelTabSharing(input: {
  readonly bridge: SlpBrowserBridge | undefined;
  readonly windowId: BrowserWindowId;
  readonly snapshot: BrowserStoreSnapshot | null;
  readonly thread: BrowserThreadRef | null;
  readonly onLendFailed: (reason: string) => void;
}): PanelTabSharing {
  const { bridge, thread } = input;
  const tab = selectActiveTab(input.snapshot, input.windowId);
  const faviconUrl = selectActiveTabFavicon(input.snapshot, input.windowId);
  const threadRef = thread === null ? null : scopeThreadRef(thread.environmentId, thread.threadId);
  const prompt = useComposerDraftStore((store) =>
    threadRef === null ? "" : (store.getComposerDraft(threadRef)?.prompt ?? ""),
  );
  const threadActive = threadRuntimeIsActive(useQuietThreadShell(threadRef)?.runtime);

  const [choice, setChoice] = useState<PanelShareChoice>(() =>
    readPinnedShare(readPanelStorage()) ? "on" : "auto",
  );
  const [wasActive, setWasActive] = useState(threadActive);
  if (wasActive !== threadActive) {
    setWasActive(threadActive);
    if (threadActive && choice === "off") setChoice("auto");
  }

  const shareThisTab = resolveShareThisTab({ choice, prompt });
  const plan = planPanelSend({ text: prompt, shareThisTab, tab, thread });
  const setShare = (share: boolean) => {
    setChoice(share ? "on" : "off");
    writePinnedShare(readPanelStorage(), share);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the composer-record registry entry in step with the draft until unmount
  useEffect(() => {
    if (thread === null || plan.record === null) return;
    const ref = scopeThreadRef(thread.environmentId, thread.threadId);
    setPanelContextRecords(ref, [plan.record]);
    return () => setPanelContextRecords(ref, []);
  }, [plan.record, thread]);

  const [controller] = useState(() => new PanelLeaseController());
  const onLendFailed = useStableCallback(input.onLendFailed);
  const revoked = choice === "off";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the tab leases held for this thread in step with the draft and the run
  useEffect(() => {
    controller.update({ bridge, want: plan.lend, threadActive, revoked, onLendFailed });
  }, [controller, bridge, plan.lend, threadActive, revoked, onLendFailed]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- returns the held leases when the panel unmounts
  useEffect(() => () => controller.dispose(), [controller]);

  return { tab, faviconUrl, shareThisTab, mode: plan.mode, setShare };
}
