import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import type {
  AgentActivitySnapshot,
  AgentHandoff,
  AgentHandoffOutcome,
  AgentLease,
  AgentLeaseId,
  AgentLendRequest,
  AgentRequestId,
  AgentProjectBootstrapResult,
  ArcImportOptions,
  ArcImportProgress,
  ArcImportResult,
  ArcInstallDetection,
  BrowserItemId,
  LendTabInput,
  ListAgentGrantsResult,
  OutsideClientId,
  PendingAgentRequests,
  RespondToLendRequestInput,
  TabLeaseMode,
  ThreadId,
} from "@t3tools/contracts";
import { BrowserToolErrorCode } from "@t3tools/contracts";

export class SlpBrowserUnavailable extends Schema.TaggedError<SlpBrowserUnavailable>()(
  "SlpBrowserUnavailable",
  {
    feature: Schema.String,
    errorCode: Schema.optional(BrowserToolErrorCode),
    detail: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    return this.detail ?? `${this.feature} is not available yet.`;
  }
  get code(): BrowserToolErrorCode {
    return this.errorCode ?? "browser_unavailable";
  }
}

/**
 * Lease, grant and agent-activity operations. The browser toolkit layer
 * provides the real implementation; merge `AgentHooks` override into `SlpBrowser.layer` when it
 * lands. The default answers `getAgentActivity` with an empty snapshot and fails every mutation
 * with `browser_unavailable`, which the bridge turns into the contract's error code.
 */
export class SlpBrowserAgentHooks extends Context.Service<
  SlpBrowserAgentHooks,
  {
    readonly activity: () => Effect.Effect<AgentActivitySnapshot, SlpBrowserUnavailable>;
    readonly isItemLeased: (itemId: BrowserItemId) => boolean;
    readonly lendTab: (input: LendTabInput) => Effect.Effect<AgentLease, SlpBrowserUnavailable>;
    readonly returnTab: (leaseId: AgentLeaseId) => Effect.Effect<void, SlpBrowserUnavailable>;
    readonly respondToLendRequest: (
      input: RespondToLendRequestInput,
    ) => Effect.Effect<void, SlpBrowserUnavailable>;
    readonly takeOver: (leaseId: AgentLeaseId) => Effect.Effect<void, SlpBrowserUnavailable>;
    readonly handBack: (leaseId: AgentLeaseId) => Effect.Effect<void, SlpBrowserUnavailable>;
    readonly stopLease: (leaseId: AgentLeaseId) => Effect.Effect<void, SlpBrowserUnavailable>;
    /** "Let the agent use this tab": reloads a lent page that predates its activation guard. */
    readonly reloadForAgent: (leaseId: AgentLeaseId) => Effect.Effect<void, SlpBrowserUnavailable>;
    readonly stopAllAgents: () => Effect.Effect<void, SlpBrowserUnavailable>;
    readonly stopAgent: (threadId: ThreadId) => Effect.Effect<void, SlpBrowserUnavailable>;
    readonly pendingRequests: () => Effect.Effect<PendingAgentRequests, SlpBrowserUnavailable>;
    readonly listGrants: () => Effect.Effect<ListAgentGrantsResult, SlpBrowserUnavailable>;
    readonly resumeGrant: (clientId: OutsideClientId) => Effect.Effect<void, SlpBrowserUnavailable>;
    readonly revokeGrant: (clientId: OutsideClientId) => Effect.Effect<void, SlpBrowserUnavailable>;
    /** Empties the server's copy of the audit log; the desktop store clears its own. */
    readonly clearAudit: () => Effect.Effect<void, SlpBrowserUnavailable>;
    readonly resolveHandoff: (
      handoffId: AgentRequestId,
      outcome: Extract<AgentHandoffOutcome, "done" | "cancelled">,
    ) => Effect.Effect<void, SlpBrowserUnavailable>;
  }
>()("@t3tools/desktop/fork/bridge/AgentHooks/SlpBrowserAgentHooks") {}

/**
 * Whether an agent holds an item, for the tab engine's sleep rules. Agent control depends on the
 * tab engine, so it installs its answer here after it is built instead of the engine depending on it.
 */
export class SlpBrowserLeaseCheck extends Context.Service<
  SlpBrowserLeaseCheck,
  {
    readonly isItemLeased: (itemId: BrowserItemId) => boolean;
    readonly install: (check: (itemId: BrowserItemId) => boolean) => void;
  }
>()("@t3tools/desktop/fork/bridge/AgentHooks/SlpBrowserLeaseCheck") {}

export const leaseCheckLayer = Layer.sync(SlpBrowserLeaseCheck, () => {
  let check: (itemId: BrowserItemId) => boolean = () => false;
  return SlpBrowserLeaseCheck.of({
    isItemLeased: (itemId) => check(itemId),
    install: (next) => {
      check = next;
    },
  });
});

/** Browser project bootstrap (AGENTS.md, CLAUDE.md, .mcp.json). */
export class SlpBrowserAgentContext extends Context.Service<
  SlpBrowserAgentContext,
  {
    readonly bootstrap: () => Effect.Effect<AgentProjectBootstrapResult, SlpBrowserUnavailable>;
  }
>()("@t3tools/desktop/fork/bridge/AgentHooks/SlpBrowserAgentContext") {}

/** Arc detection and import. `onProgress` forwards `importProgress` events. */
export class SlpBrowserArcImport extends Context.Service<
  SlpBrowserArcImport,
  {
    readonly detect: () => Effect.Effect<ArcInstallDetection, SlpBrowserUnavailable>;
    readonly run: (
      options: ArcImportOptions,
      onProgress: (progress: ArcImportProgress) => void,
    ) => Effect.Effect<ArcImportResult, SlpBrowserUnavailable>;
  }
>()("@t3tools/desktop/fork/bridge/AgentHooks/SlpBrowserArcImport") {}

export type { AgentHandoff, AgentLendRequest, AgentRequestId, TabLeaseMode };
