import type { WebContents } from "electron";

const BOOTSTRAP_URL = "about:blank";

export interface HeldGuest {
  readonly ready: Promise<void>;
}

const dropBootstrapEntry = (guest: WebContents): boolean => {
  if (guest.isDestroyed()) return true;
  const history = guest.navigationHistory;
  if (history.length() < 2) return false;
  if (history.getEntryAtIndex(0)?.url !== BOOTSTRAP_URL) return true;
  return history.removeEntryAtIndex(0);
};

const warmConnection = (guest: WebContents, url: string) => {
  if (!/^https?:/i.test(url)) return;
  try {
    guest.session.preconnect({ url, numSockets: 1 });
  } catch {
    return;
  }
};

const settleOnce = (guest: WebContents) => {
  const settle = () => {
    if (!dropBootstrapEntry(guest)) return;
    guest.off("did-navigate", settle);
    guest.off("did-stop-loading", settle);
    guest.off("did-fail-load", settle);
  };
  guest.on("did-navigate", settle);
  guest.on("did-stop-loading", settle);
  guest.on("did-fail-load", settle);
};

/**
 * A guest registers on its debugger only once a renderer has committed, so a blank page commits
 * first, `register` runs, and the first real load is held until `ready` settles. A failed
 * registration never blocks the load.
 */
export const holdFirstNavigation = (
  guest: WebContents,
  register: () => Promise<unknown>,
): HeldGuest => {
  const originalLoadURL = guest.loadURL.bind(guest);
  const ready = originalLoadURL(BOOTSTRAP_URL)
    .then(register)
    .then(
      () => undefined,
      () => undefined,
    );

  guest.loadURL = (url, options) => {
    guest.loadURL = originalLoadURL;
    if (url !== BOOTSTRAP_URL) {
      settleOnce(guest);
      warmConnection(guest, url);
    }
    return ready.then(() => (guest.isDestroyed() ? undefined : originalLoadURL(url, options)));
  };
  return { ready };
};
