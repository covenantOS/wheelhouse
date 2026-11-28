import { describe, expect, it } from "vite-plus/test";

import { draftFromSettings, settingsFromDraft } from "./agentContextForm.ts";

const empty = draftFromSettings({
  vaultPath: null,
  keystoneMcpUrl: null,
  defaultPanelProvider: null,
  defaultPanelModel: null,
});

describe("agent context form", () => {
  it("turns blank fields into nulls", () => {
    expect(settingsFromDraft(empty)).toEqual({
      _tag: "valid",
      settings: {
        vaultPath: null,
        keystoneMcpUrl: null,
        defaultPanelProvider: null,
        defaultPanelModel: null,
      },
    });
  });

  it("keeps a vault path, a Keystone URL and the panel defaults", () => {
    const result = settingsFromDraft({
      vaultPath: " C:\\Users\\demo\\Obsidian ",
      keystoneMcpUrl: "https://mcp.keystonecloud.ai/mcp",
      defaultPanelProvider: "claudeAgent",
      defaultPanelModel: "claude-sonnet-5-5",
    });
    expect(result).toEqual({
      _tag: "valid",
      settings: {
        vaultPath: "C:\\Users\\demo\\Obsidian",
        keystoneMcpUrl: "https://mcp.keystonecloud.ai/mcp",
        defaultPanelProvider: "claudeAgent",
        defaultPanelModel: "claude-sonnet-5-5",
      },
    });
  });

  it("refuses a Keystone URL that carries a token or is not a URL", () => {
    for (const keystoneMcpUrl of [
      "https://user:secret@mcp.keystonecloud.ai/mcp",
      "https://mcp.keystonecloud.ai/mcp?token=abc",
      "not a url",
      "ftp://mcp.keystonecloud.ai/mcp",
    ]) {
      const result = settingsFromDraft({ ...empty, keystoneMcpUrl });
      expect(result._tag).toBe("invalid");
      expect(result._tag === "invalid" && result.field).toBe("keystoneMcpUrl");
    }
  });

  it("drops the model when no provider is chosen", () => {
    const result = settingsFromDraft({ ...empty, defaultPanelModel: "gpt-6" });
    expect(result._tag === "valid" && result.settings.defaultPanelModel).toBe(null);
  });
});
