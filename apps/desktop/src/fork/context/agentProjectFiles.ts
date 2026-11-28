/**
 * The files written into the "Browser" project root, which T3 uses as the cwd of every panel
 * thread. No secret reaches them: the Keystone URL is written without userinfo, query or
 * fragment, and Keystone signs in through its own OAuth.
 */

export interface AgentProjectFile {
  /** Path relative to the project root. */
  readonly path: string;
  readonly content: string;
}

export interface AgentProjectFilesInput {
  /** Will's Obsidian vault on this machine. Its AGENTS.md is included when set. */
  readonly vaultPath: string | null;
  /** Keystone's MCP endpoint. No `.mcp.json` is written without it. */
  readonly keystoneMcpUrl: string | null;
  /** The provider and model the panel starts new threads with. */
  readonly defaultPanelProvider: string | null;
  readonly defaultPanelModel: string | null;
  /** The content of an existing `.mcp.json`, so other servers in it survive a rewrite. */
  readonly existingMcpJson?: string | null;
}

const AGENTS_FILE_NAME = "AGENTS.md";
const CLAUDE_FILE_NAME = "CLAUDE.md";
const MCP_JSON_FILE_NAME = ".mcp.json";
const CLAUDE_SETTINGS_FILE_NAME = ".claude/settings.json";

/**
 * Strips everything that could carry a secret out of an MCP URL: userinfo, query and fragment.
 * Returns null when the value is not a URL at all.
 */
function sanitizeMcpServerUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  return url.toString();
}

function includePathForVault(vaultPath: string): string | null {
  const trimmed = vaultPath.trim();
  if (trimmed.length === 0) return null;
  const withoutTrailingSlash = trimmed.replaceAll("\\", "/").replace(/\/+$/, "");
  return `${withoutTrailingSlash}/AGENTS.md`;
}

/** The agent-facing instructions for the browser panel. */
function renderAgentsMarkdown(input: AgentProjectFilesInput): string {
  const lines: string[] = [
    "# Wheelhouse agent project",
    "",
    "This project backs the agent panel in Wheelhouse, the user's browser. The user watches the",
    "page while you work, in the same window the panel belongs to.",
    "",
    "## The shared tab",
    "",
    "When the user shares the tab they are looking at, the message carries a `browser-tab`",
    "context record. Its payload holds `tabId`, `title`, `origin`, `url` and `mode`.",
    "",
    "- `mode` is `read` when the user asked about the page. Read it with `preview_snapshot` and",
    "  `preview_status`.",
    "- `mode` is `act` when the user asked for something done on the page. `preview_act`,",
    "  `preview_navigate` and `preview_wait_for` may drive it.",
    "",
    "Every `preview_*` call that takes a tab needs that `tabId`. A call without it reads a",
    "different tab or fails.",
    "",
    "## Tools",
    "",
    "| Tool | What it does |",
    "| --- | --- |",
    "| `preview_status` | Lists the tabs in this environment and their state. |",
    "| `preview_snapshot` | Reads the page as text with element refs. |",
    "| `preview_act` | Clicks, types or selects an element by ref. |",
    "| `preview_navigate` | Opens a URL in the lent tab. |",
    "| `preview_wait_for` | Waits for text or a ref. |",
    "| `browser_tabs` | Lists spaces, tabs and the agent holding each lease. |",
    '| `browser_request_tab` | Asks for another of the user\'s tabs, by item id or "current". |',
    "| `browser_return_tab` | Hands a tab back. |",
    "| `browser_handoff` | Asks the user to do what the page needs from them. |",
    "",
    "## Lends and handoffs",
    "",
    "- A tab is lent to one thread at a time. If a lend fails because another thread holds the",
    "  tab, ask the user before taking it.",
    "- Give every lent tab back with `browser_return_tab` when the task is done.",
    "- Use `browser_handoff` when the page needs the user: a sign in, a code, a payment, a",
    "  captcha. The banner waits for the user and the tab stays lent to you.",
    "- The user sees a ring around the tab, the agent cursor and a chip with a Stop button. Work",
    "  inside that. There is no second way to drive a tab.",
    "",
    "## Working from another machine",
    "",
    "To work in this browser from a linked machine, delegate with `delegate_task` and set",
    "`target.environmentId` to the browser environment id. The task runs on the browser host,",
    "drives the browser tools and reports back.",
  ];

  if (input.defaultPanelProvider !== null || input.defaultPanelModel !== null) {
    lines.push(
      "",
      "## Panel defaults",
      "",
      `- Provider: ${input.defaultPanelProvider ?? "the user's choice"}`,
      `- Model: ${input.defaultPanelModel ?? "the user's choice"}`,
    );
  }

  const vaultInclude = input.vaultPath === null ? null : includePathForVault(input.vaultPath);
  if (vaultInclude !== null) {
    lines.push(
      "",
      "## Vault",
      "",
      `Read ${vaultInclude} before anything that touches his notes, clients or company files.`,
      "Its rules come first.",
      "",
      `@${vaultInclude}`,
    );
  }

  return `${lines.join("\n")}\n`;
}

/** CLAUDE.md pulls in AGENTS.md, so Claude Code and Codex read the same instructions. */
function renderClaudeMarkdown(): string {
  return `@${AGENTS_FILE_NAME}\n`;
}

interface McpServerEntry {
  readonly type?: string;
  readonly url?: string;
  readonly command?: string;
  readonly args?: readonly string[];
}

function parseExistingMcpJson(existing: string | null | undefined): Record<string, McpServerEntry> {
  if (existing === null || existing === undefined || existing.trim().length === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(existing);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null) return {};
  const servers = (parsed as { mcpServers?: unknown }).mcpServers;
  if (typeof servers !== "object" || servers === null) return {};
  const entries: Record<string, McpServerEntry> = {};
  for (const [name, value] of Object.entries(servers as Record<string, unknown>)) {
    if (typeof value !== "object" || value === null) continue;
    entries[name] = value as McpServerEntry;
  }
  return entries;
}

/**
 * `.mcp.json` with Keystone registered as the `keystone` HTTP server. Servers the user added by
 * hand stay in the file. A URL that cannot be parsed is left out rather than written broken.
 */
function renderMcpJson(input: AgentProjectFilesInput): string {
  const servers = parseExistingMcpJson(input.existingMcpJson);
  const url = input.keystoneMcpUrl === null ? null : sanitizeMcpServerUrl(input.keystoneMcpUrl);
  if (url === null) {
    delete servers.keystone;
  } else {
    servers.keystone = { type: "http", url };
  }
  return `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`;
}

/** Lets the project MCP servers load without a per-server approval prompt. */
function renderClaudeSettingsJson(): string {
  return `${JSON.stringify({ enableAllProjectMcpServers: true }, null, 2)}\n`;
}

/** Every file the project root should hold, given the current settings. */
export function renderAgentProjectFiles(
  input: AgentProjectFilesInput,
): ReadonlyArray<AgentProjectFile> {
  return [
    { path: AGENTS_FILE_NAME, content: renderAgentsMarkdown(input) },
    { path: CLAUDE_FILE_NAME, content: renderClaudeMarkdown() },
    { path: MCP_JSON_FILE_NAME, content: renderMcpJson(input) },
    { path: CLAUDE_SETTINGS_FILE_NAME, content: renderClaudeSettingsJson() },
  ];
}
