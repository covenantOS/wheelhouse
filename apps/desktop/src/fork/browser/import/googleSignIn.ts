/**
 * Google refuses its account pages in user agents it reads as embedded. Guest sessions now present
 * a Chrome user agent (fork/browser/identity/chromeIdentity.ts), so the account pages load like
 * they do in Chrome; this module only recognises the refusal page so the shell can offer the system
 * browser instead of a dead end.
 */

/** @public */
export const GOOGLE_ACCOUNT_HOSTS: ReadonlyArray<string> = [
  "accounts.google.com",
  "accounts.youtube.com",
  "accounts.google.co.uk",
];

export const isGoogleAccountUrl = (url: string): boolean => {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return GOOGLE_ACCOUNT_HOSTS.some(
      (candidate) => host === candidate || host.endsWith(`.${candidate}`),
    );
  } catch {
    return false;
  }
};

/** Google's refusal page, so the shell can offer the system browser instead of a dead end. */
export const isGoogleSignInBlockedPage = (input: {
  readonly url: string;
  readonly title: string;
}): boolean => {
  if (!isGoogleAccountUrl(input.url)) return false;
  return /couldn.t sign you in|browser or app (may not be|isn.t) secure|disallowed_useragent/i.test(
    input.title,
  );
};
