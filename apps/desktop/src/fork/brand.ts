import brand from "./brand.json" with { type: "json" };

/**
 * Wheelhouse by Keystone identity, kept apart from upstream T3 Code so both install and run side
 * by side: a different userData gives a separate single-instance lock and Chromium profile, and
 * a different home gives a separate server lock. The values live in brand.json so packaging reads
 * the same file outside Electron.
 */
export interface SlpBrand {
  /** appId and Windows AppUserModelId. */
  readonly appId: string;
  readonly devAppId: string;
  readonly productName: string;
  readonly displayBrand: string;
  readonly homepageUrl: string;
  /** Staged package.json name; electron-builder derives the per-user install folder and the app-data cleanup folder from it. */
  readonly packageName: string;
  /** Pinned NSIS install and uninstall registry GUID, never derived from the package name or appId. */
  readonly uninstallGuid: string;
  /** Electron userData folder names under the OS app-data directory. */
  readonly userDataDirName: string;
  readonly devUserDataDirName: string;
  /** T3 home under the user's home directory, instead of `.t3`. */
  readonly homeDirName: string;
  /** electron-builder artifact name template. */
  readonly artifactName: string;
  /** "off" in wave 1: T3's feed would replace the fork with stock T3 Code. */
  readonly updateFeed: string;
  /** The app's own origin and deep-link scheme, instead of `t3code`. */
  readonly scheme: string;
  readonly devScheme: string;
  /** Repo-relative NSIS include that registers the browser capabilities and schemes. */
  readonly nsisInclude: string;
  /** Repo-relative Windows .ico staged as icon.ico for the installer and executable. */
  readonly windowsIconIco: string;
}

export const SLP_BRAND: SlpBrand = brand;
