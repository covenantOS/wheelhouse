/**
 * Guest tabs must look like the Chromium underneath them. Electron's own user agent carries
 * `Electron/44` and the app name, and Google reads that as an embedded browser: a plain search
 * answers with an image CAPTCHA. Everything here is derived from `process.versions.chrome`, so the
 * user agent, the client hints and `navigator.userAgentData` all name the same Chromium version.
 */

export interface ChromeIdentityOptions {
  readonly platform: NodeJS.Platform;
  readonly chromiumVersion: string;
  /** The `Accept-Language` value, which also becomes `navigator.languages`. */
  readonly acceptLanguages: string;
}

const UA_PLATFORM_TOKEN: Readonly<Record<string, string>> = {
  darwin: "Macintosh; Intel Mac OS X 10_15_7",
  win32: "Windows NT 10.0; Win64; x64",
  linux: "X11; Linux x86_64",
};

const chromiumMajor = (chromiumVersion: string): string => {
  const major = chromiumVersion.split(".")[0]?.trim();
  return major !== undefined && /^\d+$/.test(major) ? major : "0";
};

/** Chrome's own user agent shape: `Chrome/<major>.0.0.0`, no Electron or app token. */
export const chromeUserAgent = (platform: NodeJS.Platform, chromiumVersion: string): string => {
  const token = UA_PLATFORM_TOKEN[platform] ?? UA_PLATFORM_TOKEN.linux;
  return `Mozilla/5.0 (${token}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromiumMajor(chromiumVersion)}.0.0.0 Safari/537.36`;
};

/**
 * The language list Chrome sends: the full tag plus its base language. Electron turns this list
 * into `Accept-Language` itself (`en-US,en;q=0.9`), so the q-values must not be here.
 */
export const chromeAcceptLanguages = (locale: string): string => {
  const tag = locale.trim();
  if (tag.length === 0) return "en-US,en";
  const base = tag.split("-")[0] ?? tag;
  return base === tag ? tag : `${tag},${base}`;
};

export interface ChromeIdentitySession {
  readonly setUserAgent: (userAgent: string, acceptLanguages?: string) => void;
}

/**
 * One call per browser session, before its first page loads. `setUserAgent` changes the header and
 * `navigator.userAgent` together; a header that disagrees with the page is what Turnstile rejects.
 * No request listener: Chromium builds the client hints from its own version, so they already
 * agree with a Chrome user agent.
 */
export const installChromeIdentity = (
  session: ChromeIdentitySession,
  options: ChromeIdentityOptions,
): void => {
  session.setUserAgent(
    chromeUserAgent(options.platform, options.chromiumVersion),
    options.acceptLanguages,
  );
};

/**
 * The browser's default user agent, which Chromium uses for requests no window started: a service
 * worker's own fetches, prefetches, background sync. `session.setUserAgent` does not reach those,
 * so without this a guest's service worker would still name Electron.
 */
export const installDefaultChromeIdentity = (
  app: { userAgentFallback: string },
  options: Pick<ChromeIdentityOptions, "platform" | "chromiumVersion">,
): void => {
  app.userAgentFallback = chromeUserAgent(options.platform, options.chromiumVersion);
};

/** Puts one of the app's own windows back on the user agent it had before the default changed. */
export const keepAppUserAgent = (
  contents: { readonly setUserAgent: (userAgent: string) => void },
  appUserAgent: string,
): void => {
  contents.setUserAgent(appUserAgent);
};

/**
 * Blink's automation flag, off for the whole app. This is the only app-wide part of the identity:
 * the app's own windows keep Electron's user agent, so anything that recognises the desktop app by
 * user agent still can.
 */
export const disableAutomationControlled = (app: {
  readonly commandLine: {
    readonly hasSwitch: (name: string) => boolean;
    readonly getSwitchValue: (name: string) => string;
    readonly appendSwitch: (name: string, value?: string) => void;
  };
}): void => {
  const disabled = app.commandLine.hasSwitch(DISABLE_BLINK_FEATURES_SWITCH)
    ? app.commandLine.getSwitchValue(DISABLE_BLINK_FEATURES_SWITCH)
    : "";
  const features = disabled
    .split(",")
    .map((feature) => feature.trim())
    .filter((feature) => feature.length > 0);
  if (!features.includes(AUTOMATION_CONTROLLED_FEATURE)) {
    features.push(AUTOMATION_CONTROLLED_FEATURE);
  }
  app.commandLine.appendSwitch(DISABLE_BLINK_FEATURES_SWITCH, features.join(","));
};

/**
 * `AutomationControlled` is a Blink runtime feature, so it belongs in `--disable-blink-features`;
 * `--disable-features` does not reach it. Chromium keeps only the last value of either switch.
 */
export const DISABLE_BLINK_FEATURES_SWITCH = "disable-blink-features";

/** Blink's automation flag, which is what `navigator.webdriver` reflects. */
export const AUTOMATION_CONTROLLED_FEATURE = "AutomationControlled";
