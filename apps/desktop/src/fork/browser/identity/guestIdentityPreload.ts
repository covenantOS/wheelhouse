// @effect-diagnostics globalTimers:off - A guest preload runs in the page, outside any Effect runtime.
/**
 * Electron exposes `window.chrome` as an empty object. Chrome's own has `app`, `csi` and
 * `loadTimes`, and detectors read the missing members as an embedded browser. This fills in the
 * three members with Chrome's documented shapes, using the page's own navigation timings, and
 * leaves anything already present alone.
 */

interface ChromeApp {
  readonly isInstalled: boolean;
  readonly InstallState: {
    readonly DISABLED: string;
    readonly INSTALLED: string;
    readonly NOT_INSTALLED: string;
  };
  readonly RunningState: {
    readonly CANNOT_RUN: string;
    readonly READY_TO_RUN: string;
    readonly RUNNING: string;
  };
  readonly getDetails: () => null;
  readonly getIsInstalled: () => boolean;
  readonly runningState: () => string;
}

interface ChromeCsi {
  readonly onloadT: number;
  readonly startE: number;
  readonly pageT: number;
  readonly tran: number;
}

interface ChromeLoadTimes {
  readonly requestTime: number;
  readonly startLoadTime: number;
  readonly commitLoadTime: number;
  readonly finishDocumentLoadTime: number;
  readonly finishLoadTime: number;
  readonly firstPaintTime: number;
  readonly firstPaintAfterLoadTime: number;
  readonly navigationType: string;
  readonly wasFetchedViaSpdy: boolean;
  readonly wasNpnNegotiated: boolean;
  readonly npnNegotiatedProtocol: string;
  readonly wasAlternateProtocolAvailable: boolean;
  readonly connectionInfo: string;
}

interface ChromeGlobal {
  app?: ChromeApp;
  csi?: () => ChromeCsi;
  loadTimes?: () => ChromeLoadTimes;
}

const seconds = (milliseconds: number): number => (milliseconds > 0 ? milliseconds / 1000 : 0);

const chromeApp = (): ChromeApp => ({
  isInstalled: false,
  InstallState: { DISABLED: "disabled", INSTALLED: "installed", NOT_INSTALLED: "not_installed" },
  RunningState: { CANNOT_RUN: "cannot_run", READY_TO_RUN: "ready_to_run", RUNNING: "running" },
  getDetails: () => null,
  getIsInstalled: () => false,
  runningState: () => "cannot_run",
});

const chromeCsi = (): ChromeCsi => {
  const timing = performance.timing;
  return {
    onloadT: timing.loadEventEnd,
    startE: timing.navigationStart,
    pageT: seconds(performance.now()),
    tran: 15,
  };
};

const chromeLoadTimes = (): ChromeLoadTimes => {
  const timing = performance.timing;
  const start = timing.navigationStart;
  return {
    requestTime: seconds(start),
    startLoadTime: seconds(start),
    commitLoadTime: seconds(timing.responseStart),
    finishDocumentLoadTime: seconds(timing.domContentLoadedEventEnd),
    finishLoadTime: seconds(timing.loadEventEnd),
    firstPaintTime: seconds(timing.responseStart),
    firstPaintAfterLoadTime: 0,
    navigationType: "Other",
    wasFetchedViaSpdy: true,
    wasNpnNegotiated: true,
    npnNegotiatedProtocol: "h2",
    wasAlternateProtocolAvailable: false,
    connectionInfo: "h2",
  };
};

const install = (): void => {
  const target = window as unknown as { chrome?: ChromeGlobal };
  const chrome: ChromeGlobal = target.chrome ?? {};
  if (typeof chrome.app !== "object" || chrome.app === null) chrome.app = chromeApp();
  if (typeof chrome.csi !== "function") chrome.csi = chromeCsi;
  if (typeof chrome.loadTimes !== "function") chrome.loadTimes = chromeLoadTimes;
  target.chrome = chrome;
};

install();
