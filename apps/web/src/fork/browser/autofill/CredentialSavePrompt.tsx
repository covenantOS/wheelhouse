import type {
  BrowserWindowId,
  CredentialSavePrompt as CredentialSavePromptPayload,
  SlpBrowserBridge,
} from "@t3tools/contracts";
import { KeyRound } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";

type Response = "save" | "never-for-site" | "dismiss";

const hostOf = (origin: string) => {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
};

/** Offers to save the login a page just submitted. The password never reaches this renderer. */
export function CredentialSavePrompt(props: {
  readonly windowId: BrowserWindowId;
  readonly bridge?: SlpBrowserBridge | undefined;
  readonly onError?: (error: unknown) => void;
}) {
  const { windowId, onError } = props;
  const bridge =
    props.bridge ?? (typeof window === "undefined" ? undefined : window.desktopBridge?.slpBrowser);
  const [prompt, setPrompt] = useState<CredentialSavePromptPayload | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to save prompts the desktop raises for this window
  useEffect(() => {
    if (bridge === undefined) return;
    return bridge.onCredentialSavePrompt((next) => {
      if (next.windowId === windowId) setPrompt(next);
    });
  }, [bridge, windowId]);

  if (bridge === undefined || prompt === null) return null;

  const respond = (response: Response) => {
    setPrompt(null);
    void bridge
      .respondToCredentialSavePrompt({ promptId: prompt.promptId, response })
      .catch((error: unknown) => onError?.(error));
  };

  return (
    <div
      role="dialog"
      aria-label="Save password"
      className="pointer-events-auto flex w-80 flex-col gap-3 rounded-lg border bg-popover p-3 text-popover-foreground shadow-lg"
    >
      <div className="flex items-start gap-2">
        <KeyRound className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0">
          <p className="font-medium text-sm">
            {prompt.updatesExisting ? "Update saved password?" : "Save password?"}
          </p>
          <p className="truncate text-muted-foreground text-xs">
            {prompt.username || "No username"} on {hostOf(prompt.origin)}
          </p>
        </div>
      </div>
      <div className="flex justify-end gap-2">
        <Button size="xs" variant="ghost" onClick={() => respond("never-for-site")}>
          Never for this site
        </Button>
        <Button size="xs" variant="outline" onClick={() => respond("dismiss")}>
          Not now
        </Button>
        <Button size="xs" onClick={() => respond("save")}>
          {prompt.updatesExisting ? "Update" : "Save"}
        </Button>
      </div>
    </div>
  );
}
