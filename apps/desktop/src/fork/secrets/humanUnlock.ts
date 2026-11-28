/**
 * Will's one-click unlock of a tab the server cannot clear. The click only opens a native dialog,
 * which no page and no agent can answer; the server's gesture token is requested after Will
 * confirms and spent at once, so a token never waits around for something else to use it.
 */
export interface UnlockSteps {
  readonly confirm: (tabId: string) => Promise<boolean>;
  readonly begin: (tabId: string) => Promise<string | null>;
  readonly finish: (tabId: string, gesture: string) => Promise<boolean>;
}

export const unlockWithHuman = async (steps: UnlockSteps, tabId: string): Promise<boolean> => {
  if (!(await steps.confirm(tabId))) return false;
  const gesture = await steps.begin(tabId);
  if (gesture === null) return false;
  return steps.finish(tabId, gesture);
};
