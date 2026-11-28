import type { SecretTabLock } from "@t3tools/contracts";

export const LOCK_POLL_MS = 5_000;

export const lockHeadline = (count: number): string =>
  count === 1
    ? "Wheelhouse is keeping this tab locked because a password is filled."
    : `Wheelhouse is keeping ${count} tabs locked because a password is filled.`;

export const LOCK_DETAIL =
  "Agents cannot read or script it. Wheelhouse could not confirm the field cleared. Unlock only if you know it is empty.";

export const withoutLock = (
  locks: ReadonlyArray<SecretTabLock>,
  tabId: string,
): ReadonlyArray<SecretTabLock> => locks.filter((lock) => lock.tabId !== tabId);
