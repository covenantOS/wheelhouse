import type { BrowserWindowId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { searchCommandBarProviders, type CommandBarProvider } from "./providers";

const context = {
  windowId: "window-1" as BrowserWindowId,
  query: "kincaid",
  signal: new AbortController().signal,
};

const provider = (
  id: string,
  search: CommandBarProvider["search"],
  timeoutMs?: number,
): CommandBarProvider => ({
  id,
  label: id,
  search,
  ...(timeoutMs === undefined ? {} : { timeoutMs }),
});

describe("command bar providers", () => {
  it("merges provider results by score and skips slow or failing providers", async () => {
    const results = await searchCommandBarProviders(
      [
        provider("flow", async () => [
          {
            id: "TTS-0042",
            title: "Fix footer",
            subtitle: "Flow task",
            score: 0.4,
            run: () => undefined,
          },
        ]),
        provider("tempo", async () => [
          { id: "kevin", title: "Kevin", subtitle: "Tempo", score: 0.9, run: () => undefined },
        ]),
        provider("broken", async () => {
          throw new Error("down");
        }),
        provider("slow", () => new Promise(() => undefined), 20),
      ],
      context,
    );
    expect(results.map((result) => `${result.providerId}:${result.id}`)).toEqual([
      "tempo:kevin",
      "flow:TTS-0042",
    ]);
  });
});
