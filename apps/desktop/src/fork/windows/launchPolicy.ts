/**
 * Wheelhouse opens directly into its browser window without creating the hidden T3 Code main
 * window at boot. The T3 Code window is created lazily only when explicitly requested (a thread
 * link, Settings, "Open in T3 Code", or if opening the browser window fails on launch).
 */
let browserOwnsLaunch = true;
let focusBrowser: () => boolean = () => false;
let desktopHostReady = false;
let waitHostReady!: Promise<void>;
let resolveHostReady: (() => void) | null = null;

const initHostReadyGate = (): void => {
  desktopHostReady = false;
  waitHostReady = new Promise<void>((resolve) => {
    resolveHostReady = () => {
      desktopHostReady = true;
      resolve();
    };
  });
};

initHostReadyGate();

export const shouldCreateMainWindowOnLaunch = (): boolean => !browserOwnsLaunch;

export const shouldRevealMainWindowOnLaunch = (): boolean => !browserOwnsLaunch;

/** The browser could not open on launch (or tests opt in), so the T3 Code window owns launch. */
export const handLaunchToMainWindow = (): void => {
  browserOwnsLaunch = false;
};

/** Restore default Wheelhouse browser-owned launch policy (used in tests). */
export const claimLaunchForBrowser = (): void => {
  browserOwnsLaunch = true;
};

export const isDesktopHostReady = (): boolean => desktopHostReady;

/** Marks the desktop protocol, IPC handlers, and local backend host ready for browser windows. */
export const markDesktopHostReady = (): void => {
  resolveHostReady?.();
  resolveHostReady = null;
};

/** Resets the desktop host readiness gate (used in tests). */
export const resetDesktopHostReady = (): void => {
  initHostReadyGate();
};

export const awaitDesktopHostReady = (): Promise<void> => waitHostReady;

/** BrowserWindows registers how to bring a browser window forward; false when none is open. */
export const setBrowserActivator = (activate: () => boolean): void => {
  focusBrowser = activate;
};

/** An app activation focuses a browser window when one is open; true when it did. */
export const activateBrowserWindow = (): boolean => browserOwnsLaunch && focusBrowser();
