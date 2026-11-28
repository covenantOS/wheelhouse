/**
 * IPC channel names for the Wheelhouse bridge (mirrored in apps/desktop/src/fork/bridge/channels.ts).
 * Compatibility: the `slp-browser:` wire prefix is retained across preload/server/web/mobile and
 * local state migrations while all user-facing branding uses Wheelhouse by Keystone.
 */

export type SlpBrowserChannel = `slp-browser:${string}`;

export const SLP_BROWSER_CONTRACT_VERSION = 1;

/** Shell renderer requests: `ipcRenderer.invoke(channel, input)`. */
export const SLP_BROWSER_INVOKE_CHANNELS = {
  getSnapshot: "slp-browser:get-snapshot",
  createSpace: "slp-browser:create-space",
  updateSpace: "slp-browser:update-space",
  deleteSpace: "slp-browser:delete-space",
  moveSpace: "slp-browser:move-space",
  separateSpaceProfile: "slp-browser:separate-space-profile",
  createItem: "slp-browser:create-item",
  updateItem: "slp-browser:update-item",
  moveItem: "slp-browser:move-item",
  archiveItems: "slp-browser:archive-items",
  restoreItem: "slp-browser:restore-item",
  deleteItems: "slp-browser:delete-items",
  resetItemToPinnedUrl: "slp-browser:reset-item",
  searchArchivedItems: "slp-browser:search-archived-items",
  searchSuggestions: "slp-browser:search-suggestions",
  createSplit: "slp-browser:create-split",
  updateSplit: "slp-browser:update-split",
  dissolveSplit: "slp-browser:dissolve-split",
  activateItem: "slp-browser:activate-item",
  activateSpace: "slp-browser:activate-space",
  wakeItem: "slp-browser:wake-item",
  sleepItem: "slp-browser:sleep-item",
  reopenClosedItem: "slp-browser:reopen-closed-item",
  openBrowserWindow: "slp-browser:open-browser-window",
  openLittleWindow: "slp-browser:open-little-window",
  updateWindow: "slp-browser:update-window",
  closeWindow: "slp-browser:close-window",
  setWindowChrome: "slp-browser:set-window-chrome",
  moveLittleToSpace: "slp-browser:move-little-to-space",
  moveItemToWindow: "slp-browser:move-item-to-window",
  focusT3Window: "slp-browser:focus-t3-window",
  searchHistory: "slp-browser:search-history",
  clearHistory: "slp-browser:clear-history",
  listProfiles: "slp-browser:list-profiles",
  getSettings: "slp-browser:get-settings",
  setSettings: "slp-browser:set-settings",
  getAgentContextSettings: "slp-browser:get-agent-context-settings",
  setAgentContextSettings: "slp-browser:set-agent-context-settings",
  bootstrapAgentProject: "slp-browser:bootstrap-agent-project",
  detectArc: "slp-browser:detect-arc",
  importArc: "slp-browser:import-arc",
  pickPasswordFile: "slp-browser:pick-password-file",
  listCredentials: "slp-browser:list-credentials",
  deleteCredential: "slp-browser:delete-credential",
  respondToCredentialSavePrompt: "slp-browser:respond-credential-save-prompt",
  getAgentActivity: "slp-browser:get-agent-activity",
  setServerTab: "slp-browser:set-server-tab",
  lendTab: "slp-browser:lend-tab",
  returnTab: "slp-browser:return-tab",
  respondToLendRequest: "slp-browser:respond-lend-request",
  takeOver: "slp-browser:take-over",
  handBack: "slp-browser:hand-back",
  stopLease: "slp-browser:stop-lease",
  reloadForAgent: "slp-browser:reload-for-agent",
  stopAllAgents: "slp-browser:stop-all-agents",
  stopAgent: "slp-browser:stop-agent",
  listPendingAgentRequests: "slp-browser:list-pending-agent-requests",
  listAgentGrants: "slp-browser:list-agent-grants",
  resumeAgentGrant: "slp-browser:resume-agent-grant",
  revokeAgentGrant: "slp-browser:revoke-agent-grant",
  resolveHandoff: "slp-browser:resolve-handoff",
  listAudit: "slp-browser:list-audit",
  clearAudit: "slp-browser:clear-audit",
} as const satisfies Record<string, SlpBrowserChannel>;

/** Main to shell renderer pushes: `webContents.send(channel, payload)`. */
export const SLP_BROWSER_EVENT_CHANNELS = {
  storeChanged: "slp-browser:event:store-changed",
  openRequest: "slp-browser:event:open-request",
  shellCommand: "slp-browser:event:shell-command",
  agentActivityChanged: "slp-browser:event:agent-activity",
  lendRequest: "slp-browser:event:lend-request",
  lendRequestSettled: "slp-browser:event:lend-request-settled",
  handoff: "slp-browser:event:handoff",
  handoffSettled: "slp-browser:event:handoff-settled",
  credentialSavePrompt: "slp-browser:event:credential-save-prompt",
  importProgress: "slp-browser:event:import-progress",
} as const satisfies Record<string, SlpBrowserChannel>;

/**
 * IPC between the guest autofill preload and main. Never exposed to the shell renderer.
 * @public
 */
export const SLP_AUTOFILL_GUEST_CHANNELS = {
  /** invoke: AutofillQuery -> AutofillSuggestions */
  query: "slp-browser:autofill:query",
  /** invoke: AutofillFillRequest -> AutofillFill */
  fill: "slp-browser:autofill:fill",
  /** send: AutofillSubmitted, after a login form submits; main may raise a save prompt. */
  submitted: "slp-browser:autofill:submitted",
} as const satisfies Record<string, SlpBrowserChannel>;

export type SlpBrowserEventListenerName<K extends string> = `on${Capitalize<K>}`;

export function slpBrowserEventListenerName<K extends keyof typeof SLP_BROWSER_EVENT_CHANNELS>(
  name: K,
): SlpBrowserEventListenerName<K> {
  return `on${name.charAt(0).toUpperCase()}${name.slice(1)}` as SlpBrowserEventListenerName<K>;
}
