import { useSyncExternalStore } from "react";

import type { OtpSiteSettings, SecretTabLock } from "@t3tools/contracts";

import { areaClient } from "../history/areaClient";
import { LOCK_POLL_MS, withoutLock } from "./lockModel";

/**
 * Settings > Agents > Two-factor reads and writes through the `secrets` area bridge. The panel's
 * site list lives in a module store so the first subscriber loads it once and every reader shares
 * the same snapshot.
 */
interface OtpState {
  readonly sites: ReadonlyArray<OtpSiteSettings> | null;
  readonly saving: boolean;
}

let otpState: OtpState = { sites: null, saving: false };
const otpListeners = new Set<() => void>();

const emitOtp = () => {
  for (const listener of otpListeners) listener();
};

const setOtp = (patch: Partial<OtpState>) => {
  otpState = { ...otpState, ...patch };
  emitOtp();
};

const loadOtp = async () => {
  setOtp({
    sites:
      (await areaClient.invoke<ReadonlyArray<OtpSiteSettings>>("secrets", "listOtpSettings")) ?? [],
  });
};

const subscribeOtp = (listener: () => void) => {
  if (otpListeners.size === 0) void loadOtp();
  otpListeners.add(listener);
  return () => {
    otpListeners.delete(listener);
  };
};

export const useOtpSettings = () => {
  const state = useSyncExternalStore(subscribeOtp, () => otpState);

  const save = async (next: OtpSiteSettings) => {
    setOtp({
      saving: true,
      sites: [
        ...(state.sites ?? []).filter((entry) => entry.origin !== next.origin),
        next,
      ].toSorted((a, b) => a.origin.localeCompare(b.origin)),
    });
    await areaClient.invoke("secrets", "updateOtpSettings", next);
    setOtp({ saving: false });
  };

  const importSeeds = async (format: "csv" | "json", text: string): Promise<number | null> => {
    const result = await areaClient.invoke<{ readonly stored: number }>("secrets", "importTotp", {
      format,
      text,
    });
    return result === null ? null : result.stored;
  };

  return { sites: state.sites, save, saving: state.saving, importSeeds };
};

/**
 * The stuck-tab locks the SecretLockStrip offers to clear. The store polls `listTabLocks` while at
 * least one reader is mounted, the same interval the hook used, and stops with the last.
 */
let locks: ReadonlyArray<SecretTabLock> = [];
const lockListeners = new Set<() => void>();
let lockPoll: ReturnType<typeof setInterval> | null = null;

const emitLocks = () => {
  for (const listener of lockListeners) listener();
};

const refreshLocks = async () => {
  const next = await areaClient.invoke<ReadonlyArray<SecretTabLock>>("secrets", "listTabLocks");
  locks = next ?? [];
  emitLocks();
};

const subscribeLocks = (listener: () => void) => {
  lockListeners.add(listener);
  if (lockPoll === null && areaClient.available) {
    void refreshLocks();
    lockPoll = setInterval(() => void refreshLocks(), LOCK_POLL_MS);
  }
  return () => {
    lockListeners.delete(listener);
    if (lockListeners.size === 0 && lockPoll !== null) {
      clearInterval(lockPoll);
      lockPoll = null;
    }
  };
};

export const useSecretLocks = () => {
  const current = useSyncExternalStore(subscribeLocks, () => locks);

  const unlock = async (tabId: string) => {
    locks = withoutLock(locks, tabId);
    emitLocks();
    await areaClient.invoke("secrets", "unlockTab", { tabId });
  };

  return { locks: current, unlock };
};
