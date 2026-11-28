import { describe, expect, it } from "vite-plus/test";

import { createFakeBrowserSnapshot } from "../shell/fakeBridge";
import { rankCommandBarResults } from "./ranking";

const snapshot = createFakeBrowserSnapshot();
const windowId = snapshot.windows[0]?.id;
if (!windowId) throw new Error("Fake window missing");

describe("browser command bar ranking", () => {
  it("puts the Google search first for plain text, matches after it and Ask agent last", () => {
    const results = rankCommandBarResults({
      snapshot,
      windowId,
      query: "GitHub",
      mode: "new-tab",
      history: [
        {
          url: "https://github.com/trending",
          title: "Trending repositories",
          lastVisitedAt: "2026-11-16T15:00:00.000Z",
          visitCount: 100,
          typedCount: 0,
        },
      ],
    });
    expect(results[0]).toMatchObject({
      action: "search",
      title: "Search Google for GitHub",
      url: "https://www.google.com/search?q=GitHub",
    });
    expect(results[1]).toMatchObject({ source: "favorite", title: "GitHub" });
    expect(results.at(-1)).toMatchObject({
      action: "ask-agent",
      title: "Ask agent: GitHub",
      text: "GitHub",
    });
  });

  it("opens a typed domain directly and uses the chosen engine for plain text", () => {
    const domain = rankCommandBarResults({
      snapshot,
      windowId,
      query: "github.com",
      mode: "new-tab",
    });
    expect(domain[0]).toMatchObject({
      action: "search",
      title: "Open github.com",
      url: "https://github.com",
    });
    const bing = rankCommandBarResults({
      snapshot,
      windowId,
      query: "hi",
      mode: "new-tab",
      searchEngine: "bing",
    });
    expect(bing[0]).toMatchObject({
      title: "Search Bing for hi",
      url: "https://www.bing.com/search?q=hi",
    });
  });

  it("offers only the agent after a ? or / prefix and nothing for an empty query", () => {
    const asked = rankCommandBarResults({
      snapshot,
      windowId,
      query: "?what changed today",
      mode: "new-tab",
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ action: "ask-agent", text: "what changed today" });
    const empty = rankCommandBarResults({ snapshot, windowId, query: "", mode: "new-tab" });
    expect(
      empty.some((result) => result.action === "search" || result.action === "ask-agent"),
    ).toBe(false);
  });

  it("uses item frecency and down-ranks the active tab during a search", () => {
    const active = snapshot.items.find((item) => item.customTitle === "Browser shell");
    const other = snapshot.items.find((item) => item.title === "Arc sidebar reference");
    expect(active).toBeDefined();
    expect(other).toBeDefined();
    if (!active || !other) return;
    const results = rankCommandBarResults({
      snapshot: {
        ...snapshot,
        items: snapshot.items.map((item) =>
          item.id === active.id || item.id === other.id
            ? { ...item, title: "Browser notes", customTitle: null }
            : item,
        ),
      },
      windowId,
      query: "Browser notes",
      mode: "new-tab",
    });
    expect(results.find((result) => result.itemId === other.id)?.score).toBeGreaterThan(
      results.find((result) => result.itemId === active.id)?.score ?? 0,
    );
  });

  it("includes archived items and deduplicates history already open in a tab", () => {
    const archived = snapshot.items.find(
      (item) => item.title === "Space themes and keyboard navigation",
    );
    if (!archived) throw new Error("Fake archived item missing");
    const results = rankCommandBarResults({
      snapshot,
      windowId,
      query: "Electron",
      mode: "new-tab",
      archived: [{ ...archived, title: "Electron split panes" }],
      history: [
        {
          url: snapshot.items.find((item) => item.id === "today-electron")?.url ?? "",
          title: "Electron webview documentation duplicate",
          lastVisitedAt: "2026-11-16T15:30:00.000Z",
          visitCount: 50,
          typedCount: 2,
        },
        {
          url: "https://www.electronjs.org/docs/latest/api/browser-window",
          title: "Electron BrowserWindow",
          lastVisitedAt: "2026-11-16T15:30:00.000Z",
          visitCount: 50,
          typedCount: 2,
        },
      ],
    });
    expect(
      results.some(
        (result) => result.action === "restore-item" && result.title === "Electron split panes",
      ),
    ).toBe(true);
    expect(results.filter((result) => result.action === "open-history")).toHaveLength(1);
    expect(results.find((result) => result.action === "open-history")?.title).toBe(
      "Electron BrowserWindow",
    );
  });

  it("limits commands to commands in command mode", () => {
    const results = rankCommandBarResults({ snapshot, windowId, query: "", mode: "commands" });
    expect(results.length).toBeGreaterThan(5);
    expect(results.every((result) => result.source === "command")).toBe(true);
  });

  const typed = (query: string, extra: Partial<Parameters<typeof rankCommandBarResults>[0]> = {}) =>
    rankCommandBarResults({ snapshot, windowId, query, mode: "new-tab", ...extra });

  it("returns no commands for 'hi' even though letters hide inside descriptions", () => {
    const results = typed("hi");
    expect(results.filter((result) => result.source === "command")).toEqual([]);
    expect(results[0]).toMatchObject({ action: "search", title: "Search Google for hi" });
    expect(results.at(-1)).toMatchObject({ action: "ask-agent" });
  });

  it("matches a command only by a word prefix of its name", () => {
    const pin = typed("pin").filter((result) => result.source === "command");
    expect(pin.map((result) => result.title)).toContain("Pin active tab");
    expect(typed("keep").some((result) => result.source === "command")).toBe(false);
    expect(typed("show").some((result) => result.source === "command")).toBe(false);
  });

  it("caps commands and tools at two", () => {
    const provider = (n: number) => ({
      id: `provider:x:${n}`,
      title: `Toggle thing ${n}`,
      subtitle: "Tool",
      action: "provider" as const,
      source: "provider" as const,
      score: 5,
    });
    const results = typed("toggle", { providerResults: [provider(1), provider(2), provider(3)] });
    expect(
      results.filter((result) => result.source === "command" || result.source === "provider"),
    ).toHaveLength(2);
  });

  it("finds github.com in history by a word prefix of its address", () => {
    const results = typed("git", {
      history: [
        {
          url: "https://github.com/trending",
          title: "Trending repositories on GitHub",
          lastVisitedAt: "2026-11-16T15:00:00.000Z",
          visitCount: 4,
          typedCount: 0,
        },
        {
          url: "https://example.com/digit",
          title: "Digital things",
          lastVisitedAt: "2026-11-16T15:00:00.000Z",
          visitCount: 4,
          typedCount: 0,
        },
      ],
    });
    expect(results.some((result) => result.url === "https://github.com/trending")).toBe(true);
    expect(results.some((result) => result.url === "https://example.com/digit")).toBe(false);
  });

  it("orders typed text: search, suggestions, matches, commands, agent", () => {
    const results = typed("pin", {
      snapshot: { ...snapshot, items: [] },
      suggestions: ["pinterest", "pink floyd", "pine tree", "pin code", "pin extra"],
    });
    expect(results.map((result) => result.source)).toEqual([
      "search",
      "suggestion",
      "suggestion",
      "suggestion",
      "suggestion",
      "command",
      "agent",
    ]);
    expect(results[1]).toMatchObject({
      title: "pinterest",
      url: "https://www.google.com/search?q=pinterest",
      action: "search",
    });
  });

  it("keeps commands and tools out until three letters are typed", () => {
    const results = typed("hi", { suggestions: [] });
    expect(
      results.some((result) => result.source === "command" || result.source === "provider"),
    ).toBe(false);
  });

  it("matches a provider result by its keywords as well as its title", () => {
    const voice = {
      id: "provider:voice:dictate",
      title: "Dictate to the composer",
      subtitle: "Voice · Open the agent panel",
      action: "provider" as const,
      source: "provider" as const,
      score: 3.4,
      keywords: ["Voice"],
    };
    const results = typed("voice", { providerResults: [voice] });
    expect(results.some((result) => result.title === "Dictate to the composer")).toBe(true);
  });

  it("drops a suggestion that repeats the typed text", () => {
    const results = typed("hi", { suggestions: ["hi", "hello"] });
    expect(results.filter((result) => result.source === "suggestion")).toHaveLength(1);
  });

  it("keeps the whole command list for an empty query", () => {
    const results = typed("", { snapshot: { ...snapshot, items: [] } });
    expect(results.filter((result) => result.source === "command").length).toBeGreaterThan(5);
  });
});
