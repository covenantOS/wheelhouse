import type { Session } from "electron";

import { installChromeIdentity, type ChromeIdentityOptions } from "./identity/chromeIdentity.ts";

export interface ForkBrowserSessionOptions extends ChromeIdentityOptions {
  readonly autofillPreloadPath: string;
  readonly identityPreloadPath: string;
}

const prepared = new WeakSet<Session>();

/**
 * Prepares one browser session before its first page loads: the Chrome identity every guest tab
 * presents, and the two guest preloads (saved-password autofill and Chrome's `window.chrome`).
 */
export const prepareForkBrowserSession = (
  session: Session,
  options: ForkBrowserSessionOptions,
): void => {
  if (prepared.has(session)) return;
  prepared.add(session);
  installChromeIdentity(session, options);
  session.registerPreloadScript({
    type: "frame",
    id: "slp-browser-autofill",
    filePath: options.autofillPreloadPath,
  });
  session.registerPreloadScript({
    type: "frame",
    id: "slp-browser-identity",
    filePath: options.identityPreloadPath,
  });
};
