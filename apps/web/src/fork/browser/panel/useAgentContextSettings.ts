import type {
  AgentContextSettings,
  AgentProjectBootstrapResult,
  SlpBrowserBridge,
} from "@t3tools/contracts";
import { useEffect, useState } from "react";

export function useAgentContextSettings(bridge: SlpBrowserBridge | undefined): {
  readonly settings: AgentContextSettings | null;
  readonly save: (next: AgentContextSettings) => Promise<AgentProjectBootstrapResult>;
} {
  const [settings, setSettings] = useState<AgentContextSettings | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the saved settings from the desktop bridge, which has no atom
  useEffect(() => {
    if (bridge === undefined) return;
    let cancelled = false;
    void bridge
      .getAgentContextSettings()
      .then((loaded) => {
        if (!cancelled) setSettings(loaded);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [bridge]);

  const save = async (next: AgentContextSettings) => {
    if (bridge === undefined) throw new Error("This build has no Wheelhouse bridge.");
    const saved = await bridge.setAgentContextSettings(next);
    setSettings(saved);
    return await bridge.bootstrapAgentProject();
  };

  return { settings, save };
}
