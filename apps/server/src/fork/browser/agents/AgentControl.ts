import {
  BROWSER_TITLE_MAX_LENGTH,
  BROWSER_URL_MAX_LENGTH,
  untrusted,
  AGENT_DRIVING_WINDOW_MS,
  type AgentActivitySnapshot,
  type AgentAuditEntry,
  type AgentAuditOperation,
  type AgentAuditResult,
  type AgentBackgroundTab,
  type AgentGrant,
  type AgentHandoff,
  type AgentHandoffOutcome,
  type AgentLease,
  AgentLeaseId,
  type AgentLendRequest,
  type AgentPrincipal,
  type AgentPrincipalDisplay,
  AgentRequestId,
  type AgentStopOutcome,
  type AgentStoppingTab,
  type AgentStopUnsettledReason,
  type BrowserHandoffResult,
  type BrowserItemId,
  type BrowserProfileId,
  type BrowserRequestTabResult,
  type BrowserTabsInput,
  type BrowserTabsResult,
  type EnvironmentId,
  type LendTabInput,
  type ListAuditInput,
  type OutsideClientId,
  type PreviewEvent,
  type PolicyKillSwitchState,
  type PreviewTabId,
  type ProviderInstanceId,
  type SpaceId,
  type TabLeaseMode,
  ThreadId,
  type AgentBindResult,
  type AgentControlEvent,
  type AgentInventory,
  type AgentInventoryItem,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { AgentStore, type AuditDraft } from "./AgentStore.ts";
import {
  auditDraftOf,
  type AuditFields,
  auditReason,
  INTERRUPTED_REASON,
  originOf,
} from "./auditFields.ts";
import { AuditFallback } from "./AuditFallback.ts";
import {
  type AuditJournal,
  auditLine,
  grantLine,
  type JournalError,
  makeAuditJournal,
} from "./auditJournal.ts";
import {
  BrowserToolFailure,
  browserToolFailure,
  pausedAfterRestart,
  stoppedByUser,
} from "./errors.ts";
import { TabLockRegistry } from "./TabLockRegistry.ts";
import { KeystoneStore } from "../../keystone/store.ts";

const LEND_REQUEST_TIMEOUT_MS = 120_000;
const DESKTOP_BIND_TIMEOUT_MS = 5_000;
const WAKE_TIMEOUT_MS = 10_000;
export const DESKTOP_GRACE_MS = 15_000;
export const LEASE_IDLE_MS = 30 * 60_000;
export const LEASE_SWEEP_INTERVAL_MS = 60_000;
const DEFAULT_HANDOFF_TIMEOUT_MS = 600_000;
export const STOP_DRAIN_TIMEOUT_MS = 3_000;
const HOST_STEP_TIMEOUT_MS = 5_000;
export const ADOPT_TIMEOUT_MS = 10_000;
export const ATTEMPT_SETTLE_TIMEOUT_MS = 5_000;
export const HOLD_RETRY_MS = 2_000;
const HOST_DROP_TIMEOUT_MS = 10_000;
const MAX_LEND_ROUNDS = 3;

const READ_OPERATIONS = new Set(["status", "snapshot", "waitFor", "evaluateReadOnly"]);

export interface AgentCaller {
  readonly principal: AgentPrincipal;
  readonly display: AgentPrincipalDisplay;
  readonly environmentId: EnvironmentId;
  readonly readOnly: boolean;
}

export interface OutsideClientIdentity {
  readonly clientId: OutsideClientId;
  readonly clientName: string;
  readonly machine: string | null;
  readonly readOnly: boolean;
}

export interface ThreadIdentity {
  readonly threadId: ThreadId;
  readonly providerInstanceId: ProviderInstanceId | null;
}

export const callerThreadId = (principal: AgentPrincipal): ThreadId =>
  principal._tag === "Thread" ? principal.threadId : principal.mirrorThreadId;

const principalKey = (principal: AgentPrincipal): string =>
  principal._tag === "Thread" ? `thread:${principal.threadId}` : `client:${principal.clientId}`;

const sameCaller = (left: AgentPrincipal, right: AgentPrincipal) =>
  principalKey(left) === principalKey(right);

const clip = (text: string, max: number) => (text.length <= max ? text : text.slice(0, max));

const outsideDisplay = (identity: {
  readonly clientName: string;
  readonly machine: string | null;
}): AgentPrincipalDisplay => {
  const name = clip(identity.clientName.trim() || "Outside agent", 64);
  const machine = identity.machine?.trim() || null;
  return {
    label: clip(machine === null ? name : `${name} on ${machine}`, 128),
    providerKind: null,
    environmentInitial: (machine ?? name).slice(0, 1).toUpperCase() || null,
  };
};

/** Opens and releases the server preview session a lent tab is driven through. */
export interface PreviewSessions {
  readonly adopt: (input: {
    readonly threadId: ThreadId;
    readonly tabId: PreviewTabId;
    readonly profileId: BrowserProfileId;
    readonly mode: TabLeaseMode;
  }) => Effect.Effect<boolean>;
  readonly release: (input: {
    readonly threadId: ThreadId;
    readonly tabId: PreviewTabId;
  }) => Effect.Effect<void>;
  readonly events: Stream.Stream<PreviewEvent>;
}

/** Thread-level effects of agent control that live in orchestration. */
export interface LocalThreads {
  readonly interrupt: (threadId: ThreadId) => Effect.Effect<void>;
  readonly createMirror: (title: string) => Effect.Effect<ThreadId | null>;
  readonly describe: (threadId: ThreadId) => Effect.Effect<{
    readonly title: string;
    readonly providerInstanceId: ProviderInstanceId | null;
  } | null>;
}

/** The user's hold on a host tab: queued agent work fails at the host's own check before it runs. */
export interface HeldTab {
  /**
   * Cancels the agent work the host is running on the tab, then settles once nothing the
   * agent started there still runs. It never settles while that is unproven.
   */
  readonly settle: Effect.Effect<void>;
  /** Settles once the host has dropped the tab after its preview session was released. */
  readonly dropped: Effect.Effect<void>;
  readonly release: Effect.Effect<void>;
}

/** Makes upstream's per-tab control treat the user as in control, draining queued agent work. */
export interface HumanControl {
  readonly hold: (input: {
    readonly threadId: ThreadId;
    readonly tabId: PreviewTabId;
  }) => Effect.Effect<HeldTab | null>;
  /**
   * Refuses every request the host received before now for one thread, or every thread with
   * null. Returns the threads that still had requests in flight.
   */
  readonly fence: (threadId: ThreadId | null) => Effect.Effect<ReadonlyArray<ThreadId>>;
}

const settledOutcome = (
  unsettled: ReadonlyArray<AgentStoppingTab>,
  saved = true,
): AgentStopOutcome => ({
  complete: unsettled.length === 0,
  unsettled,
  ...(saved ? {} : { saved }),
});

export class AgentControlPorts extends Context.Service<
  AgentControlPorts,
  {
    readonly previews: PreviewSessions;
    readonly threads: LocalThreads;
  }
>()("t3/fork/browser/agents/AgentControl/AgentControlPorts") {}

interface LeaseEntry {
  lease: AgentLease;
  readonly threadId: ThreadId;
  readonly profileId: BrowserProfileId;
  readonly bindId: string;
  readonly ended: Deferred.Deferred<never, BrowserToolFailure>;
  humanSignal: Deferred.Deferred<never, BrowserToolFailure>;
  lastUsedAt: number;
  held: HeldTab | null;
}

/** What the user holds on a tab; `proven` only when the host gave the hold. */
interface TabHold {
  readonly held: HeldTab | null;
  readonly proven: boolean;
}

interface EndWatch {
  readonly threadId: ThreadId;
  readonly tabId: PreviewTabId;
  readonly desktop: boolean;
  readonly ended: Deferred.Deferred<void>;
}

interface StopTarget {
  readonly key: string;
  readonly threadId: ThreadId;
  readonly clientId: OutsideClientId | null;
}

interface LendAttempt {
  readonly key: string;
  readonly threadId: ThreadId;
  readonly display: AgentPrincipalDisplay;
  readonly cancel: Deferred.Deferred<never, BrowserToolFailure>;
  readonly settled: Deferred.Deferred<void>;
}

interface InFlightCall {
  readonly key: string;
  readonly tabId: PreviewTabId | undefined;
  readonly done: Deferred.Deferred<void>;
}

interface GrantEntry {
  grant: AgentGrant;
  stopped: Deferred.Deferred<never, BrowserToolFailure>;
}

interface PendingLend {
  readonly request: AgentLendRequest;
  readonly answer: Deferred.Deferred<boolean>;
}

interface PendingHandoff {
  readonly handoff: AgentHandoff;
  readonly principal: AgentPrincipal;
  readonly answer: Deferred.Deferred<AgentHandoffOutcome>;
}

interface AgentTabSession {
  readonly threadId: ThreadId;
  readonly tabId: PreviewTabId;
  readonly profileId: BrowserProfileId;
  title: string;
  url: string | null;
}

export interface GuardedCall {
  readonly toolName: string;
  readonly operation: string;
  readonly tabId: PreviewTabId | undefined;
}

export interface Authorized {
  readonly tabId: PreviewTabId | undefined;
  readonly threadId: ThreadId;
}

export class AgentControl extends Context.Service<
  AgentControl,
  {
    readonly outsideCaller: (
      identity: OutsideClientIdentity,
      environmentId: EnvironmentId,
      toolName: string,
    ) => Effect.Effect<AgentCaller, BrowserToolFailure>;
    /** Writes the denied-call row for a refusal that happens before a guarded call starts. */
    readonly auditRefusal: (
      caller: AgentCaller,
      toolName: string,
      failure: BrowserToolFailure,
    ) => Effect.Effect<void, BrowserToolFailure>;
    /**
     * Records an agent identity issued at sign-in. `stopped` is for a sign-in nobody tied to
     * an agent: it gets no browser access until the user allows it in Settings.
     */
    readonly registerIdentity: (input: {
      readonly clientId: OutsideClientId;
      readonly clientName: string;
      readonly machine: string | null;
      readonly state: "active" | "stopped";
      /** Marks a sign-in the user never allowed, so Settings offers a first Allow. */
      readonly awaitingApproval?: boolean;
    }) => Effect.Effect<AgentGrant>;
    /** Audits a sign-in the approver tied to an identity that already existed. */
    readonly reattachIdentity: (clientId: OutsideClientId) => Effect.Effect<void>;
    readonly threadCaller: (
      identity: ThreadIdentity,
      environmentId: EnvironmentId,
    ) => Effect.Effect<AgentCaller, BrowserToolFailure>;
    readonly tabs: (
      caller: AgentCaller,
      input: BrowserTabsInput,
    ) => Effect.Effect<BrowserTabsResult, BrowserToolFailure>;
    readonly requestTab: (
      caller: AgentCaller,
      input: {
        readonly item: "current" | BrowserItemId;
        readonly mode: TabLeaseMode;
        readonly reason?: string | undefined;
        readonly fromPanel?: boolean;
      },
    ) => Effect.Effect<BrowserRequestTabResult, BrowserToolFailure>;
    readonly returnTab: (
      caller: AgentCaller,
      tabId: PreviewTabId,
    ) => Effect.Effect<boolean, BrowserToolFailure>;
    readonly profileForSpace: (
      caller: AgentCaller,
      space: string | undefined,
    ) => Effect.Effect<BrowserProfileId, BrowserToolFailure>;
    /** Runs a tool call on the caller's thread when policy allows it, failing fast on Stop. */
    readonly guard: <A, E, R>(
      caller: AgentCaller,
      call: GuardedCall,
      run: (authorized: Authorized) => Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | BrowserToolFailure, R>;
    readonly handoff: (
      caller: AgentCaller,
      input: {
        readonly tabId?: PreviewTabId | undefined;
        readonly message: string;
        readonly timeoutMs?: number | undefined;
      },
    ) => Effect.Effect<BrowserHandoffResult, BrowserToolFailure>;
    readonly lendFromUser: (
      input: LendTabInput,
      caller: AgentCaller,
    ) => Effect.Effect<AgentLease, BrowserToolFailure>;
    readonly returnLease: (leaseId: AgentLeaseId) => Effect.Effect<void>;
    readonly stopLease: (leaseId: AgentLeaseId) => Effect.Effect<AgentStopOutcome>;
    /** Marks a lent tab whose page predates its activation guard, or clears the mark. */
    readonly markNeedsReload: (tabId: PreviewTabId, needsReload: boolean) => Effect.Effect<void>;
    /** Runs when a lent tab marked for a reload finishes loading a new document. */
    readonly onReloadedLease: (
      check: (tabId: PreviewTabId) => Effect.Effect<void>,
    ) => Effect.Effect<void>;
    readonly stopAll: Effect.Effect<AgentStopOutcome>;
    /**
     * Runs `hook` after every Stop all, from any surface: approval windows end, debugger holds
     * release, fan-outs cancel. A hook that answers false, dies or misses 3 s leaves the outcome
     * incomplete; Stop does not wait longer. Unregistered when the caller's scope closes.
     */
    readonly onStopAll: (hook: Effect.Effect<boolean>) => Effect.Effect<void, never, Scope.Scope>;
    /** Stops the agent behind one thread: a local thread, or the outside client it mirrors. */
    readonly stopThread: (threadId: ThreadId) => Effect.Effect<AgentStopOutcome>;
    /** Lend prompts and handoffs still waiting for an answer. */
    readonly pendingRequests: Effect.Effect<{
      readonly lendRequests: ReadonlyArray<AgentLendRequest>;
      readonly handoffs: ReadonlyArray<AgentHandoff>;
    }>;
    readonly takeOver: (leaseId: AgentLeaseId) => Effect.Effect<void>;
    readonly handBack: (leaseId: AgentLeaseId) => Effect.Effect<void>;
    readonly humanInput: (tabId: PreviewTabId) => Effect.Effect<void>;
    readonly respondToLendRequest: (input: {
      readonly requestId: AgentRequestId;
      readonly approve: boolean;
      readonly remember?: boolean | undefined;
    }) => Effect.Effect<void>;
    readonly resolveHandoff: (input: {
      readonly handoffId: AgentRequestId;
      readonly outcome: "done" | "cancelled";
    }) => Effect.Effect<void>;
    readonly pushInventory: (inventory: AgentInventory) => Effect.Effect<void>;
    readonly bindResult: (result: AgentBindResult) => Effect.Effect<void>;
    readonly activity: Effect.Effect<AgentActivitySnapshot>;
    /** The desktop's link: a snapshot first, then every change. Ends leases if it stays gone. */
    readonly desktopEvents: Stream.Stream<AgentControlEvent>;
    readonly publishKeystoneKillSwitch?: (state: PolicyKillSwitchState) => Effect.Effect<void>;
    readonly listAudit: (input: ListAuditInput) => Effect.Effect<ReadonlyArray<AgentAuditEntry>>;
    readonly clearAudit: Effect.Effect<void>;
    readonly listGrants: Effect.Effect<ReadonlyArray<AgentGrant>>;
    readonly resumeGrant: (clientId: OutsideClientId) => Effect.Effect<void>;
    /** `saved` is false when the revoke is in force but no disk holds it yet; the server keeps retrying. */
    readonly revokeGrant: (clientId: OutsideClientId) => Effect.Effect<{ readonly saved: boolean }>;
    readonly setHumanControl: (control: HumanControl) => Effect.Effect<void>;
  }
>()("t3/fork/browser/agents/AgentControl") {}

const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

const randomId = () => SecureRandom.uuidV4Unsafe().replaceAll("-", "");

const STOP_HOOK_TIMEOUT = Duration.seconds(3);

const make = Effect.gen(function* () {
  const stopAllHooks = new Set<Effect.Effect<boolean>>();
  const store = yield* AgentStore;
  const fallback = yield* AuditFallback;
  const { previews, threads } = yield* AgentControlPorts;
  const maybeKeystoneStore = yield* Effect.serviceOption(KeystoneStore);
  const scope = yield* Effect.scope;
  const events = yield* PubSub.unbounded<AgentControlEvent>();

  const leases = new Map<AgentLeaseId, LeaseEntry>();
  const grants = new Map<OutsideClientId, GrantEntry>();
  const pendingLends = new Map<AgentRequestId, PendingLend>();
  const pendingHandoffs = new Map<AgentRequestId, PendingHandoff>();
  const pendingBinds = new Map<string, Deferred.Deferred<boolean>>();
  const inventoryWaiters = new Set<Deferred.Deferred<void>>();
  const agentTabs = new Map<string, AgentTabSession>();
  const rememberedLends = new Set<string>();
  const lendAttempts = new Set<LendAttempt>();
  const inFlight = new Set<InFlightCall>();
  const tabLocks = new TabLockRegistry<PreviewTabId>();
  const threadLabels = new Map<ThreadId, AgentPrincipalDisplay>();
  const unsettled = new Map<symbol, AgentStoppingTab>();
  const endWatches = new Set<EndWatch>();
  let inventory: AgentInventory | null = null;
  let desktopLinks = 0;
  let desktopGeneration = 0;
  let humanControl: HumanControl | null = null;
  const readDurableKeystoneKillSwitch = (): Effect.Effect<PolicyKillSwitchState | null> =>
    Option.isSome(maybeKeystoneStore)
      ? maybeKeystoneStore.value
          .getPersistedKillSwitch()
          .pipe(Effect.orElseSucceed((): PolicyKillSwitchState | null => null))
      : Effect.succeed(null);
  let latestKeystoneKillSwitch: PolicyKillSwitchState | null =
    yield* readDurableKeystoneKillSwitch();

  const fork = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.forkIn(Effect.ignore(effect), scope).pipe(Effect.asVoid);

  const publish = (event: AgentControlEvent) => PubSub.publish(events, event).pipe(Effect.asVoid);

  const publishKeystoneKillSwitch = (state: PolicyKillSwitchState) =>
    Effect.suspend(() => {
      latestKeystoneKillSwitch = state;
      return publish({ _tag: "KeystoneKillSwitch", state });
    });

  const itemById = (itemId: BrowserItemId): AgentInventoryItem | undefined =>
    inventory?.items.find((item) => item.itemId === itemId);

  const itemByTab = (tabId: PreviewTabId): AgentInventoryItem | undefined =>
    inventory?.items.find((item) => item.tabId === tabId);

  const leaseByTab = (tabId: PreviewTabId): LeaseEntry | undefined => {
    for (const entry of leases.values()) if (entry.lease.tabId === tabId) return entry;
    return undefined;
  };

  const leasesOf = (principal: AgentPrincipal) =>
    [...leases.values()].filter((entry) => sameCaller(entry.lease.principal, principal));

  const isDriving = (lastAgentInputAt: string | null, now: number) =>
    lastAgentInputAt !== null && now - Date.parse(lastAgentInputAt) <= AGENT_DRIVING_WINDOW_MS;

  const displayForThread = (threadId: ThreadId): AgentPrincipalDisplay => {
    for (const { grant } of grants.values()) {
      if (grant.mirrorThreadId === threadId) return outsideDisplay(grant);
    }
    return (
      threadLabels.get(threadId) ?? { label: "Agent", providerKind: null, environmentInitial: null }
    );
  };

  const snapshotActivity: Effect.Effect<AgentActivitySnapshot> = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const leaseList = [...leases.values()].map((entry) => {
      const lastAgentInputAt =
        itemByTab(entry.lease.tabId)?.lastAgentInputAt ?? entry.lease.lastAgentInputAt;
      return { ...entry.lease, lastAgentInputAt, driving: isDriving(lastAgentInputAt, now) };
    });
    const backgroundTabs: AgentBackgroundTab[] = [...agentTabs.values()].map((tab) => ({
      tabId: tab.tabId,
      threadId: tab.threadId,
      spaceId:
        inventory?.spaces.find((space) => space.profileId === tab.profileId)?.id ??
        (null as SpaceId | null),
      profileId: tab.profileId,
      title: clip(tab.title, 512),
      origin: originOf(tab.url),
      display: displayForThread(tab.threadId),
      driving: false,
    }));
    return {
      leases: leaseList,
      backgroundTabs,
      stopping: [...unsettled.values()],
      audit: journal.health(),
    } satisfies AgentActivitySnapshot;
  });

  const publishActivity = snapshotActivity.pipe(
    Effect.flatMap((activity) => publish({ _tag: "Activity", activity })),
  );

  let journalReady = false;
  const journal: AuditJournal = yield* makeAuditJournal({
    store,
    fallback,
    scope,
    newKey: randomId,
    publishEntry: ({ id: _id, ...entry }) => publish({ _tag: "Audit", entry }),
    healthChanged: Effect.suspend(() => (journalReady ? publishActivity : Effect.void)),
  });
  journalReady = true;

  const auditUnavailable = () =>
    browserToolFailure(
      "audit_unavailable",
      "Audit logging is unavailable, so browser actions are paused. Nothing was sent to the browser. The user can still stop agents; logging recovers on its own.",
    );
  const auditFull = () =>
    browserToolFailure(
      "audit_unavailable",
      "The audit log already holds the most agent actions it keeps for one day. Nothing was sent to the browser.",
    );
  const outcomeUnrecorded = () =>
    browserToolFailure(
      "audit_unavailable",
      "The action was sent to the browser, but its outcome could not be recorded. It may have taken effect. Browser actions stay paused until audit logging recovers.",
    );
  const journalFailure = (error: JournalError) =>
    error.reason === "capacity" ? auditFull() : auditUnavailable();

  const draft = (operation: AgentAuditOperation, result: AgentAuditResult, fields: AuditFields) =>
    Clock.currentTimeMillis.pipe(
      Effect.map((at) => auditDraftOf({ key: randomId(), at, operation, result, fields })),
    );

  const completed = (
    intent: AuditDraft,
    result: AgentAuditResult,
    reason: string | undefined,
  ): Effect.Effect<AuditDraft> =>
    Clock.currentTimeMillis.pipe(
      Effect.map((now) => ({ ...intent, at: iso(now), result, reason: auditReason(reason) })),
    );

  /**
   * A write-ahead intent: durable before the operation dispatches, or the operation does not run
   * and its refusal is recorded instead.
   */
  const recordIntent = (intent: AuditDraft) =>
    journal.recordAgent(intent).pipe(
      Effect.catch((error) =>
        journal
          .recordRefusal({
            ...intent,
            key: randomId(),
            result: "denied",
            reason: auditReason(journalFailure(error).code),
          })
          .pipe(Effect.ignore, Effect.andThen(Effect.fail(journalFailure(error)))),
      ),
    );

  /** The outcome of a dispatched operation: durable before the caller hears back. */
  const recordOutcome = (outcome: AuditDraft) =>
    journal.recordDurable([auditLine(outcome)]).pipe(Effect.mapError(outcomeUnrecorded));

  /** A row an agent request needs durable before it goes on (a lend prompt, a handoff). */
  const recordForAgent = (
    operation: AgentAuditOperation,
    result: AgentAuditResult,
    fields: AuditFields,
  ) => draft(operation, result, fields).pipe(Effect.flatMap(recordIntent));

  /**
   * A user action (Stop, Take over, hand back, grants): durable, never blocked on the database.
   * False when neither the database nor the fallback took it; the journal keeps it and retries.
   */
  const recordForUser = (
    operation: AgentAuditOperation,
    result: AgentAuditResult,
    fields: AuditFields,
    extra: ReadonlyArray<ReturnType<typeof grantLine>> = [],
  ) =>
    draft(operation, result, fields).pipe(
      Effect.flatMap((row) => journal.recordDurable([...extra, auditLine(row)])),
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );

  /** Records a client-generated refusal outside the action budget, then fails with it. */
  const refuse = (
    operation: AgentAuditOperation,
    fields: AuditFields,
    failure: BrowserToolFailure,
  ): Effect.Effect<never, BrowserToolFailure> =>
    draft(operation, "denied", { ...fields, reason: failure.code }).pipe(
      Effect.flatMap((row) => journal.recordRefusal(row)),
      Effect.matchEffect({
        onFailure: () => Effect.fail(auditUnavailable()),
        onSuccess: () => Effect.fail(failure),
      }),
    );

  /**
   * Revisions order grant saves by when the state changed, so a save that lands late (a
   * fallback merge, a slow write) never undoes a newer state. They count up from the highest
   * revision stored, never from a clock, so a clock that moved back changes nothing.
   */
  let lastGrantRevision = 0;
  const grantSaveLine = (grant: AgentGrant) => {
    lastGrantRevision += 1;
    return grantLine(randomId(), grant, lastGrantRevision);
  };

  /** Captures the grant's state and its revision now and records them durably. */
  const saveGrant = (grant: AgentGrant) => {
    const line = grantSaveLine(grant);
    return Effect.suspend(() => journal.recordDurable([line])).pipe(Effect.ignore);
  };

  const pausedAfterUnexpectedExit = (grant: AgentGrant): AgentGrant => {
    if (grant.state !== "active") return grant;
    return {
      ...grant,
      state: "stopped",
      awaitingApproval: false,
      pausedReason: "unexpected-restart",
    };
  };

  const withoutPause = (grant: AgentGrant): AgentGrant => {
    const { pausedReason: _pausedReason, ...rest } = grant;
    return rest;
  };

  /**
   * Loads the stored grants. A start with no record of an orderly exit (a crash, a kill, a power
   * loss, a Stop the disk never took) loads every grant paused until the user resumes it, and
   * saves that, so a later clean exit cannot bring an agent back on its own. A load that fails
   * runs again on every recovery tick, and agents stay refused meanwhile.
   */
  let runBegun = false;
  let previousExitClean = false;
  const initializeGrants = Effect.gen(function* () {
    if (!runBegun) {
      previousExitClean = (yield* store.beginRun).previousExitClean;
      runBegun = true;
    }
    const stored = yield* store.loadGrants;
    lastGrantRevision = Math.max(lastGrantRevision, yield* store.maxGrantRevision);
    const quarantined = yield* journal.startupQuarantined;
    const acknowledged = new Set(yield* store.acknowledgedQuarantine);
    const unacknowledged = quarantined.filter((name) => !acknowledged.has(name));
    const pause =
      !previousExitClean || journal.startupCorruptRecords() > 0 || unacknowledged.length > 0;
    const lines: Array<ReturnType<typeof grantLine>> = [];
    for (const entry of grants.values()) lines.push(grantSaveLine(entry.grant));
    for (const grant of stored) {
      if (grants.has(grant.clientId)) continue;
      const loaded = pause ? pausedAfterUnexpectedExit(grant) : grant;
      const stopped = Deferred.makeUnsafe<never, BrowserToolFailure>();
      if (loaded.state !== "active") Deferred.doneUnsafe(stopped, Effect.fail(stoppedByUser()));
      grants.set(loaded.clientId, { grant: loaded, stopped });
      if (loaded !== grant) lines.push(grantSaveLine(loaded));
    }
    const saved =
      lines.length === 0 ? true : Exit.isSuccess(yield* Effect.exit(journal.recordDurable(lines)));
    if (saved && unacknowledged.length > 0)
      yield* Effect.ignore(store.acknowledgeQuarantine(quarantined));
  });
  yield* journal.hold(initializeGrants);

  yield* Scope.addFinalizer(
    scope,
    Effect.suspend(() => journal.shutdown(store.markCleanShutdown)),
  );

  const assertAuditHealthy = (fields: AuditFields): Effect.Effect<void, BrowserToolFailure> =>
    journal.healthy() ? Effect.void : refuse("tool-call", fields, auditUnavailable());

  const bindDesktop = Effect.fn("AgentControl.bindDesktop")(function* (
    tabId: PreviewTabId,
    serverTab: { readonly threadId: ThreadId; readonly tabId: PreviewTabId },
    bindId: string,
  ) {
    const answer = Deferred.makeUnsafe<boolean>();
    pendingBinds.set(bindId, answer);
    yield* publish({ _tag: "Bind", bind: { bindId, tabId, serverTab } });
    return yield* Deferred.await(answer).pipe(
      Effect.timeoutOption(Duration.millis(DESKTOP_BIND_TIMEOUT_MS)),
      Effect.map(Option.getOrElse(() => false)),
      Effect.ensuring(Effect.sync(() => pendingBinds.delete(bindId))),
    );
  });

  /** Clears the desktop's binding only while it is still the one `bindId` made. */
  const unbindDesktop = (tabId: PreviewTabId, bindId: string) =>
    publish({
      _tag: "Bind",
      bind: { bindId: randomId(), tabId, serverTab: null, releasesBindId: bindId },
    });

  const tabLock = (tabId: PreviewTabId) => ({
    withPermit: <A, E, R>(effect: Effect.Effect<A, E, R>) => tabLocks.withPermit(tabId, effect),
  });

  /** Awaits the matching guarded calls; false when one is still running at the bound. */
  const settleInFlight = (matches: (call: InFlightCall) => boolean) =>
    Effect.suspend(() => {
      const calls = [...inFlight].filter(matches);
      if (calls.length === 0) return Effect.succeed(true);
      return Effect.forEach(calls, (call) => Deferred.await(call.done), { discard: true }).pipe(
        Effect.timeoutOption(Duration.millis(STOP_DRAIN_TIMEOUT_MS)),
        Effect.map(Option.isSome),
      );
    });

  const callsDone = (matches: (call: InFlightCall) => boolean) =>
    Effect.suspend(() =>
      Effect.forEach([...inFlight].filter(matches), (call) => Deferred.await(call.done), {
        discard: true,
      }),
    );

  /** Bounds a host step that must not hold Stop or a tab's lock when the host stalls. */
  const bounded = <A>(effect: Effect.Effect<A>) =>
    effect.pipe(Effect.timeoutOption(Duration.millis(HOST_STEP_TIMEOUT_MS)), Effect.asVoid);

  /** Lists work Stop could not prove ended, until `settled` says it has. */
  const trackUnsettled = Effect.fn("AgentControl.trackUnsettled")(function* (
    threadId: ThreadId,
    tabId: PreviewTabId | null,
    display: AgentPrincipalDisplay,
    reason: AgentStopUnsettledReason,
    settled: Effect.Effect<void>,
  ) {
    const key = Symbol(reason);
    const entry: AgentStoppingTab = {
      threadId,
      tabId,
      display,
      reason,
      since: iso(yield* Clock.currentTimeMillis),
    };
    unsettled.set(key, entry);
    yield* fork(
      settled.pipe(
        Effect.ensuring(
          Effect.suspend(() => {
            unsettled.delete(key);
            return publishActivity;
          }),
        ),
      ),
    );
    return entry;
  });

  const stoppingOnTab = (tabId: PreviewTabId) =>
    [...unsettled.values()].some((entry) => entry.tabId === tabId);

  const stoppingEntry = (threadId: ThreadId, tabId: PreviewTabId | null) =>
    [...unsettled.values()].find((entry) => entry.threadId === threadId && entry.tabId === tabId);

  const desktopTabGone = (tabId: PreviewTabId) =>
    inventory !== null && !inventory.items.some((item) => item.tabId === tabId);

  /**
   * Settles once a tab is gone, which ends whatever an agent ran there: one of the user's tabs
   * when the desktop no longer lists it, an agent's own tab when its preview session closes.
   */
  const tabEnded = (threadId: ThreadId, tabId: PreviewTabId, desktop: boolean) =>
    Effect.suspend(() => {
      if (desktop ? desktopTabGone(tabId) : !agentTabs.has(`${threadId}\u0000${tabId}`))
        return Effect.void;
      const watch: EndWatch = { threadId, tabId, desktop, ended: Deferred.makeUnsafe<void>() };
      endWatches.add(watch);
      return Deferred.await(watch.ended).pipe(
        Effect.ensuring(Effect.sync(() => endWatches.delete(watch))),
      );
    });

  const endTabsWhere = (ended: (watch: EndWatch) => boolean) => {
    for (const watch of endWatches) if (ended(watch)) Deferred.doneUnsafe(watch.ended, Effect.void);
  };

  /** The user's hold on a tab. A hold the host refused, failed or did not answer is unproven. */
  const holdTab = (threadId: ThreadId, tabId: PreviewTabId): Effect.Effect<TabHold> =>
    humanControl === null
      ? Effect.succeed({ held: null, proven: false })
      : humanControl.hold({ threadId, tabId }).pipe(
          Effect.timeoutOption(Duration.millis(HOST_STEP_TIMEOUT_MS)),
          Effect.map((held) =>
            Option.isSome(held) && held.value !== null
              ? { held: held.value, proven: true }
              : { held: null, proven: false },
          ),
          Effect.orElseSucceed(() => ({ held: null, proven: false })),
        );

  /**
   * Waits, with no deadline, until the agent's work on a tab is proven ended: a hold the host
   * gave (asked for again while it refuses) drained it and the guarded calls settled. The tab
   * going away proves it too. Returns the hold to release, if one was taken.
   */
  const proveTabEnded = (
    threadId: ThreadId,
    tabId: PreviewTabId,
    start: TabHold,
    calls: Effect.Effect<void>,
    desktop: boolean,
  ) => {
    let current = start;
    const drained = Effect.gen(function* () {
      while (!current.proven) {
        yield* Effect.sleep(Duration.millis(HOLD_RETRY_MS));
        yield* Effect.uninterruptibleMask((restore) =>
          restore(holdTab(threadId, tabId)).pipe(
            Effect.tap((next) =>
              Effect.sync(() => {
                current = next;
              }),
            ),
          ),
        );
      }
      if (current.held !== null) yield* current.held.settle;
      yield* calls;
    });
    return Effect.raceFirst(drained, tabEnded(threadId, tabId, desktop)).pipe(
      Effect.map(() => current.held),
    );
  };

  /** Cancels a held tab's running agent work; true once the host proves it ended within the bound. */
  const drain = (held: HeldTab | null) =>
    held === null
      ? Effect.succeed(true)
      : held.settle.pipe(
          Effect.timeoutOption(Duration.millis(STOP_DRAIN_TIMEOUT_MS)),
          Effect.map(Option.isSome),
        );

  /**
   * Returns a tab only once the host proves the agent's work there ended; until then the user
   * keeps holding it and the returned entry lists it as stopping. Callers hold the tab's lock.
   */
  const releaseLeaseLocked = Effect.fn("AgentControl.releaseLeaseLocked")(
    function* (entry: LeaseEntry) {
      const tabId = entry.lease.tabId;
      const hold: TabHold =
        entry.held === null
          ? yield* holdTab(entry.threadId, tabId)
          : { held: entry.held, proven: true };
      entry.held = null;
      const onTab = (call: InFlightCall) => call.tabId === tabId;
      const [drained, callsSettled] = yield* Effect.all([drain(hold.held), settleInFlight(onTab)], {
        concurrency: "unbounded",
      });
      const finish = Effect.fn("AgentControl.finishRelease")(function* (held: HeldTab | null) {
        yield* bounded(previews.release({ threadId: entry.threadId, tabId }));
        yield* unbindDesktop(tabId, entry.bindId);
        if (held !== null)
          yield* fork(
            held.dropped.pipe(
              Effect.timeoutOption(Duration.millis(HOST_DROP_TIMEOUT_MS)),
              Effect.andThen(held.release),
            ),
          );
      });
      if (hold.proven && drained && callsSettled) {
        yield* finish(hold.held);
        return null;
      }
      const ended = Deferred.makeUnsafe<void>();
      const stopping = yield* trackUnsettled(
        entry.threadId,
        tabId,
        entry.lease.display,
        hold.proven ? "running-action" : "host-unresponsive",
        Deferred.await(ended),
      );
      yield* fork(
        proveTabEnded(entry.threadId, tabId, hold, callsDone(onTab), true).pipe(
          Effect.flatMap((held) => tabLock(tabId).withPermit(finish(held))),
          Effect.ensuring(Deferred.succeed(ended, undefined)),
        ),
      );
      return stopping;
    },
    (effect) =>
      effect.pipe(
        Effect.uninterruptible,
        Effect.orElseSucceed(() => null),
      ),
  );

  const releaseLease = (entry: LeaseEntry) =>
    tabLock(entry.lease.tabId).withPermit(releaseLeaseLocked(entry));

  /** Ends a lease's state at once, so the next call and the waiting caller fail now. */
  const endLeaseState = (entry: LeaseEntry, failure: BrowserToolFailure) => {
    if (leases.get(entry.lease.leaseId) !== entry) return false;
    leases.delete(entry.lease.leaseId);
    Deferred.doneUnsafe(entry.ended, Effect.fail(failure));
    Deferred.doneUnsafe(entry.humanSignal, Effect.fail(failure));
    for (const pending of pendingHandoffs.values()) {
      if (pending.handoff.tabId === entry.lease.tabId)
        Deferred.doneUnsafe(pending.answer, Effect.succeed("cancelled" as const));
    }
    return true;
  };

  /** Ends a lease synchronously so the next call fails at once; returns the cleanup to run. */
  const endLeaseNow = (entry: LeaseEntry, failure: BrowserToolFailure): Effect.Effect<void> =>
    endLeaseState(entry, failure) ? Effect.asVoid(releaseLease(entry)) : Effect.void;

  /** Stops a grant in memory at once; the returned grant is what the caller records durably. */
  const stopGrantNow = (
    clientId: OutsideClientId,
    state: "stopped" | "revoked",
  ): AgentGrant | null => {
    const entry = grants.get(clientId);
    if (
      entry === undefined ||
      entry.grant.state === state ||
      (state === "stopped" && entry.grant.state === "revoked")
    )
      return null;
    entry.grant = {
      ...(state === "revoked" ? withoutPause(entry.grant) : entry.grant),
      state,
      awaitingApproval: state === "stopped" && entry.grant.awaitingApproval,
    };
    Deferred.doneUnsafe(entry.stopped, Effect.fail(stoppedByUser()));
    return entry.grant;
  };

  const targetOf = (principal: AgentPrincipal): StopTarget => ({
    key: principalKey(principal),
    threadId: callerThreadId(principal),
    clientId: principal._tag === "OutsideClient" ? principal.clientId : null,
  });

  const grantTarget = (grant: AgentGrant): StopTarget => ({
    key: `client:${grant.clientId}`,
    threadId: grant.mirrorThreadId ?? mirrorThreadFallback(grant.clientId),
    clientId: grant.clientId,
  });

  /**
   * Holds each of a target's own background tabs and cancels the agent's work there. A tab
   * whose work the host cannot prove ended stays held and listed until it does.
   */
  const fenceBackgroundTabs = (target: StopTarget) =>
    Effect.forEach(
      [...agentTabs.values()].filter((tab) => tab.threadId === target.threadId),
      (tab) =>
        Effect.gen(function* () {
          const already = stoppingEntry(tab.threadId, tab.tabId);
          if (already !== undefined) return already;
          const hold = yield* holdTab(tab.threadId, tab.tabId);
          const matches = (call: InFlightCall) =>
            call.key === target.key && call.tabId === tab.tabId;
          const [drained, callsSettled] = yield* Effect.all(
            [drain(hold.held), settleInFlight(matches)],
            { concurrency: "unbounded" },
          );
          if (hold.proven && drained && callsSettled) {
            if (hold.held !== null) yield* hold.held.release;
            return null;
          }
          const ended = Deferred.makeUnsafe<void>();
          yield* fork(
            proveTabEnded(tab.threadId, tab.tabId, hold, callsDone(matches), false).pipe(
              Effect.flatMap((held) => (held === null ? Effect.void : held.release)),
              Effect.ensuring(Deferred.succeed(ended, undefined)),
            ),
          );
          return yield* trackUnsettled(
            tab.threadId,
            tab.tabId,
            displayForThread(tab.threadId),
            hold.proven ? "running-action" : "host-unresponsive",
            Deferred.await(ended),
          );
        }),
      { concurrency: "unbounded" },
    ).pipe(Effect.map((entries) => entries.filter((entry) => entry !== null)));

  /** Waits for a cancelled lend to unwind; one still unwinding at the bound is listed until it does. */
  const settleAttempt = (attempt: LendAttempt) =>
    Deferred.await(attempt.settled).pipe(
      Effect.timeoutOption(Duration.millis(ATTEMPT_SETTLE_TIMEOUT_MS)),
      Effect.flatMap((done) =>
        Option.isSome(done)
          ? Effect.succeed(null)
          : trackUnsettled(
              attempt.threadId,
              null,
              attempt.display,
              "lend-in-progress",
              Deferred.await(attempt.settled),
            ),
      ),
    );

  const fenceHost = (threadId: ThreadId | null) =>
    humanControl === null
      ? Effect.succeed([] as ReadonlyArray<ThreadId>)
      : humanControl
          .fence(threadId)
          .pipe(
            Effect.timeoutOption(Duration.millis(HOST_STEP_TIMEOUT_MS)),
            Effect.map(Option.getOrElse(() => [] as ReadonlyArray<ThreadId>)),
          );

  /**
   * Stops a principal now: its leases end, its lends in progress are cancelled, its prompts
   * close and an outside client's grant stops, before anything awaits.
   */
  const beginStop = (target: StopTarget) => {
    const ended = [...leases.values()].filter(
      (entry) =>
        principalKey(entry.lease.principal) === target.key && endLeaseState(entry, stoppedByUser()),
    );
    const attempts = [...lendAttempts].filter((attempt) => attempt.key === target.key);
    for (const attempt of attempts)
      Deferred.doneUnsafe(attempt.cancel, Effect.fail(stoppedByUser()));
    for (const pending of pendingLends.values())
      if (principalKey(pending.request.principal) === target.key)
        Deferred.doneUnsafe(pending.answer, Effect.succeed(false));
    for (const pending of pendingHandoffs.values())
      if (principalKey(pending.principal) === target.key)
        Deferred.doneUnsafe(pending.answer, Effect.succeed("cancelled" as const));
    const grant = target.clientId === null ? null : stopGrantNow(target.clientId, "stopped");
    return { ended, attempts, grants: grant === null ? [] : [grant] };
  };

  /**
   * Records a Stop's row and the grants it stopped, durably, while the stopping work runs; the
   * Stop reports only once both are done.
   */
  const recordStop = (
    operation: AgentAuditOperation,
    stopped: ReadonlyArray<AgentGrant>,
    fields: AuditFields,
  ) => Effect.suspend(() => recordForUser(operation, "ok", fields, stopped.map(grantSaveLine)));

  /**
   * Finishes once the host has ended or refused everything the principal had sent, or lists
   * what it could not prove ended within the bounds.
   */
  const finishStop = Effect.fn("AgentControl.finishStop")(function* (
    target: StopTarget,
    begun: ReturnType<typeof beginStop>,
  ) {
    if (target.clientId === null) yield* fork(threads.interrupt(target.threadId));
    const [released, attempts, background, callsSettled] = yield* Effect.all(
      [
        Effect.forEach(begun.ended, releaseLease, { concurrency: "unbounded" }),
        Effect.forEach(begun.attempts, settleAttempt, { concurrency: "unbounded" }),
        fenceBackgroundTabs(target),
        settleInFlight((call) => call.key === target.key),
      ],
      { concurrency: "unbounded" },
    );
    const entries = [...released, ...attempts, ...background].filter(
      (entry): entry is AgentStoppingTab => entry !== null,
    );
    if (!callsSettled && entries.length === 0)
      entries.push(
        stoppingEntry(target.threadId, null) ??
          (yield* trackUnsettled(
            target.threadId,
            null,
            displayForThread(target.threadId),
            "running-action",
            callsDone((call) => call.key === target.key),
          )),
      );
    return entries;
  });

  /** The outcome also counts work still unwinding for the stopped threads, such as a stalled adoption. */
  const reportStop = Effect.fn("AgentControl.reportStop")(function* (
    operation: "stop" | "stop-all",
    entries: ReadonlyArray<AgentStoppingTab>,
    threadIds: ReadonlySet<ThreadId> | null,
    saved: boolean,
    hooksProven = true,
  ) {
    const pending = [...unsettled.values()].filter(
      (entry) => threadIds === null || threadIds.has(entry.threadId),
    );
    const settled = settledOutcome([...new Set([...entries, ...pending])], saved);
    const outcome = hooksProven ? settled : { ...settled, complete: false };
    if (!outcome.complete) yield* recordForUser(operation, "failed", { reason: "incomplete" });
    yield* publishActivity;
    return outcome;
  });

  const assertGrantActive = (caller: AgentCaller) =>
    Effect.suspend(() => {
      if (caller.principal._tag !== "OutsideClient") return Effect.void;
      const entry = grants.get(caller.principal.clientId);
      if (entry === undefined)
        return Effect.fail(browserToolFailure("no_grant", "This client has no browser access."));
      if (entry.grant.state === "stopped")
        return Effect.fail(
          entry.grant.pausedReason === undefined ? stoppedByUser() : pausedAfterRestart(),
        );
      if (entry.grant.state === "revoked")
        return Effect.fail(
          browserToolFailure(
            "no_grant",
            "The user removed this client's browser access. Only the user can allow it again, from the browser's Agents settings.",
          ),
        );
      return Effect.void;
    });

  const callFields = (caller: AgentCaller, toolName?: string): AuditFields => ({
    principal: caller.principal,
    display: caller.display,
    environmentId: caller.environmentId,
    toolName,
  });

  const assertCallerActive = (caller: AgentCaller) =>
    assertAuditHealthy(callFields(caller)).pipe(Effect.andThen(assertGrantActive(caller)));

  const touchGrant = Effect.fn("AgentControl.touchGrant")(function* (caller: AgentCaller) {
    if (caller.principal._tag !== "OutsideClient") return;
    const entry = grants.get(caller.principal.clientId);
    if (entry === undefined) return;
    const now = yield* Clock.currentTimeMillis;
    const last = entry.grant.lastUsedAt === null ? 0 : Date.parse(entry.grant.lastUsedAt);
    if (now - last < 60_000) return;
    entry.grant = { ...entry.grant, lastUsedAt: iso(now) };
    yield* fork(saveGrant(entry.grant));
  });

  const mirrorThreadFallback = (clientId: string) => {
    let hash = 0;
    for (const char of clientId) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) | 0;
    return ThreadId.make(`slp-mirror-${(hash >>> 0).toString(16)}-${clientId.slice(-12)}`);
  };

  const auditRefusal: AgentControl["Service"]["auditRefusal"] = Effect.fn(
    "AgentControl.auditRefusal",
  )(function* (caller, toolName, failure) {
    const row = yield* draft("tool-call", "denied", {
      ...callFields(caller, toolName),
      reason: failure.code,
    });
    yield* journal.recordRefusal(row).pipe(Effect.mapError(() => auditUnavailable()));
  });

  const outsideCaller: AgentControl["Service"]["outsideCaller"] = Effect.fn(
    "AgentControl.outsideCaller",
  )(function* (identity, environmentId, toolName) {
    const entry = grants.get(identity.clientId);
    if (entry === undefined)
      return yield* refuse(
        "tool-call",
        { clientId: identity.clientId, display: outsideDisplay(identity), environmentId, toolName },
        browserToolFailure(
          "no_grant",
          "This sign-in is not tied to an agent the user approved. Sign in again and pick the agent on the approval page.",
        ),
      );
    if (!journal.healthy())
      return yield* refuse(
        "tool-call",
        {
          clientId: identity.clientId,
          display: outsideDisplay(entry.grant),
          environmentId,
          toolName,
        },
        auditUnavailable(),
      );
    if (entry.grant.mirrorThreadId === null) {
      const created = yield* threads.createMirror(
        `${outsideDisplay(entry.grant).label}: browser work`,
      );
      const current = grants.get(identity.clientId);
      if (current !== undefined && current.grant.mirrorThreadId === null) {
        current.grant = {
          ...current.grant,
          mirrorThreadId: created ?? mirrorThreadFallback(identity.clientId),
        };
        yield* saveGrant(current.grant);
      }
    }
    const settled = grants.get(identity.clientId)!;
    const principal: AgentPrincipal = {
      _tag: "OutsideClient",
      clientId: identity.clientId,
      clientName: settled.grant.clientName,
      machine: settled.grant.machine,
      mirrorThreadId: settled.grant.mirrorThreadId!,
    };
    const caller: AgentCaller = {
      principal,
      display: outsideDisplay(settled.grant),
      environmentId,
      readOnly: identity.readOnly,
    };
    const active = yield* assertGrantActive(caller).pipe(Effect.result);
    if (active._tag === "Failure")
      return yield* refuse("tool-call", callFields(caller, toolName), active.failure);
    return caller;
  });

  const registerIdentity: AgentControl["Service"]["registerIdentity"] = Effect.fn(
    "AgentControl.registerIdentity",
  )(function* (input) {
    const now = yield* Clock.currentTimeMillis;
    const grant: AgentGrant = {
      clientId: input.clientId,
      clientName: clip(input.clientName.trim() || "Outside agent", 128),
      machine: input.machine === null ? null : clip(input.machine.trim(), 128) || null,
      mirrorThreadId: null,
      state: input.state,
      awaitingApproval: input.state === "stopped" && input.awaitingApproval === true,
      approvedAt: iso(now),
      lastUsedAt: null,
    };
    const stopped = Deferred.makeUnsafe<never, BrowserToolFailure>();
    if (grant.state !== "active") Deferred.doneUnsafe(stopped, Effect.fail(stoppedByUser()));
    grants.set(grant.clientId, { grant, stopped });
    yield* recordForUser(
      "grant",
      grant.state === "active" ? "ok" : "denied",
      {
        clientId: grant.clientId,
        display: outsideDisplay(grant),
        ...(grant.state === "active" ? {} : { reason: "unconfirmed-sign-in" }),
      },
      [grantSaveLine(grant)],
    );
    return grant;
  });

  const reattachIdentity: AgentControl["Service"]["reattachIdentity"] = Effect.fn(
    "AgentControl.reattachIdentity",
  )(function* (clientId) {
    const entry = grants.get(clientId);
    if (entry === undefined) return;
    yield* recordForUser("grant", entry.grant.state === "active" ? "ok" : "denied", {
      clientId,
      display: outsideDisplay(entry.grant),
      reason: `reattached-${entry.grant.state}`,
    });
  });

  const threadCaller: AgentControl["Service"]["threadCaller"] = Effect.fn(
    "AgentControl.threadCaller",
  )(function* (identity, environmentId) {
    const mirrored = [...grants.values()].find(
      (entry) => entry.grant.mirrorThreadId === identity.threadId,
    );
    if (mirrored !== undefined) {
      const mirror = {
        principal: {
          _tag: "OutsideClient",
          clientId: mirrored.grant.clientId,
          clientName: mirrored.grant.clientName,
          machine: mirrored.grant.machine,
          mirrorThreadId: identity.threadId,
        },
        display: outsideDisplay(mirrored.grant),
        environmentId,
        readOnly: false,
      } satisfies AgentCaller;
      yield* assertAuditHealthy(callFields(mirror));
      return mirror;
    }
    let display = threadLabels.get(identity.threadId);
    if (display === undefined) {
      const described = yield* threads.describe(identity.threadId);
      display = {
        label: clip(described?.title.trim() || "Agent", 128),
        providerKind: described?.providerInstanceId ?? identity.providerInstanceId,
        environmentInitial: null,
      };
      threadLabels.set(identity.threadId, display);
    }
    const caller = {
      principal: {
        _tag: "Thread",
        environmentId,
        threadId: identity.threadId,
        providerInstanceId: identity.providerInstanceId,
      },
      display,
      environmentId,
      readOnly: false,
    } satisfies AgentCaller;
    yield* assertAuditHealthy(callFields(caller));
    return caller;
  });

  const requireInventory = Effect.suspend(() =>
    inventory === null || desktopLinks === 0
      ? Effect.fail(
          browserToolFailure(
            "browser_unavailable",
            "No Wheelhouse window is connected to this environment. Ask the user to open the browser.",
          ),
        )
      : Effect.succeed(inventory),
  );

  const tabs: AgentControl["Service"]["tabs"] = Effect.fn("AgentControl.tabs")(
    function* (caller, input) {
      yield* assertCallerActive(caller);
      const current = yield* requireInventory;
      const items = current.items
        .filter((item) => input.includeArchived === true || !item.archived)
        .filter((item) => input.spaceId === undefined || item.spaceId === input.spaceId)
        .map((item) => {
          const lease = item.tabId === null ? undefined : leaseByTab(item.tabId);
          const leasedToCaller =
            lease !== undefined && sameCaller(lease.lease.principal, caller.principal);
          return {
            itemId: item.itemId,
            spaceId: item.spaceId,
            kind: item.kind,
            title: untrusted(item.title, BROWSER_TITLE_MAX_LENGTH - 2),
            origin: originOf(item.url),
            awake: item.tabId !== null,
            shown: item.shown,
            archived: item.archived,
            leasedBy: lease?.lease.display ?? null,
            leasedToCaller,
            ...(leasedToCaller && item.tabId !== null ? { tabId: item.tabId } : {}),
            ...(leasedToCaller && item.url !== null
              ? { url: untrusted(item.url, BROWSER_URL_MAX_LENGTH - 2) }
              : {}),
          };
        });
      return {
        spaces: current.spaces,
        profiles: current.profiles,
        items,
        current: current.current,
      } satisfies BrowserTabsResult;
    },
  );

  const waitForInventory = Effect.fn("AgentControl.waitForInventory")(function* (
    predicate: () => boolean,
    timeoutMs: number,
  ) {
    if (predicate()) return true;
    return yield* Effect.gen(function* () {
      while (true) {
        const waiter = Deferred.makeUnsafe<void>();
        inventoryWaiters.add(waiter);
        yield* Deferred.await(waiter).pipe(
          Effect.ensuring(Effect.sync(() => inventoryWaiters.delete(waiter))),
        );
        if (predicate()) return true;
      }
    }).pipe(
      Effect.timeoutOption(Duration.millis(timeoutMs)),
      Effect.map(Option.getOrElse(() => false)),
    );
  });

  const needsPrompt = (caller: AgentCaller, fromPanel: boolean, current: AgentInventory) => {
    if (fromPanel) return false;
    const key = principalKey(caller.principal);
    if (caller.principal._tag === "OutsideClient")
      return current.outsideLendApproval === "always-prompt";
    switch (current.localLendApproval) {
      case "auto":
        return false;
      case "always-prompt":
        return true;
      case "prompt-once-per-thread":
        return !rememberedLends.has(key);
    }
  };

  const askUser = Effect.fn("AgentControl.askUser")(function* (
    caller: AgentCaller,
    item: AgentInventoryItem,
    mode: TabLeaseMode,
    reason: string | undefined,
    replaces: LeaseEntry | undefined,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const request: AgentLendRequest = {
      requestId: AgentRequestId.make(randomId()),
      itemId: item.itemId,
      mode,
      principal: caller.principal,
      display: caller.display,
      reason: reason === undefined ? null : clip(reason.replaceAll(/\s+/g, " ").trim(), 200),
      replacesLeaseId: replaces?.lease.leaseId ?? null,
      requestedAt: iso(now),
    };
    const answer = Deferred.makeUnsafe<boolean>();
    pendingLends.set(request.requestId, { request, answer });
    yield* recordForAgent("lend-request", "ok", {
      ...callFields(caller),
      itemId: item.itemId,
      url: item.url,
    }).pipe(Effect.tapError(() => Effect.sync(() => pendingLends.delete(request.requestId))));
    yield* publish({ _tag: "LendRequest", request });
    const approved = yield* Deferred.await(answer).pipe(
      Effect.timeoutOption(Duration.millis(LEND_REQUEST_TIMEOUT_MS)),
      Effect.ensuring(
        Effect.suspend(() => {
          pendingLends.delete(request.requestId);
          return publish({ _tag: "LendRequestSettled", requestId: request.requestId });
        }),
      ),
    );
    if (Option.isNone(approved))
      return yield* browserToolFailure(
        "lend_timeout",
        "The user did not answer the request for this tab.",
      );
    if (!approved.value)
      return yield* browserToolFailure("lend_denied", "The user declined to lend this tab.");
  });

  /**
   * Undoes an adoption the lend stopped waiting for, whenever it finishes: a session it opened
   * late is released unless a lease now uses it. The tab stays listed as stopping until then,
   * or until the user closes it.
   */
  const reconcileAdoption = Effect.fn("AgentControl.reconcileAdoption")(function* (
    adoption: Fiber.Fiber<boolean>,
    threadId: ThreadId,
    tabId: PreviewTabId,
    display: AgentPrincipalDisplay,
  ) {
    const ended = Deferred.makeUnsafe<void>();
    const leaseUses = () =>
      [...leases.values()].some(
        (entry) => entry.threadId === threadId && entry.lease.tabId === tabId,
      );
    const releaseUnused = tabLock(tabId).withPermit(
      Effect.suspend(() =>
        leaseUses() ? Effect.void : bounded(previews.release({ threadId, tabId })),
      ),
    );
    const reconciled = Fiber.await(adoption).pipe(
      Effect.flatMap((exit) => (Exit.isSuccess(exit) && exit.value ? releaseUnused : Effect.void)),
      Effect.ensuring(Deferred.succeed(ended, undefined)),
    );
    const tabClosed = tabEnded(threadId, tabId, true).pipe(
      Effect.andThen(Fiber.interrupt(adoption).pipe(Effect.forkDetach)),
    );
    const settled = Effect.raceFirst(Deferred.await(ended), tabClosed);
    yield* fork(reconciled);
    yield* trackUnsettled(threadId, tabId, display, "lend-in-progress", settled);
    yield* publishActivity;
  });

  type LendInput = {
    readonly item: "current" | BrowserItemId;
    readonly mode: TabLeaseMode;
    readonly reason?: string | undefined;
    readonly fromPanel?: boolean;
  };

  type LockedOutcome =
    | { readonly _tag: "Lent"; readonly lease: AgentLease; readonly created: boolean }
    | { readonly _tag: "Ask"; readonly holder: LeaseEntry };

  /**
   * The lend transaction for one physical tab, run under its lock. Every await is followed
   * by a check of the attempt; whatever it bound or adopted is undone unless it commits.
   */
  const lendLocked = Effect.fn("AgentControl.lendLocked")(function* (
    caller: AgentCaller,
    input: LendInput,
    attempt: LendAttempt,
    itemId: BrowserItemId,
    tabId: PreviewTabId,
    approvedHolder: AgentLeaseId | null,
  ) {
    const threadId = callerThreadId(caller.principal);
    let boundId: string | null = null;
    let adopted = false;
    let committed = false;
    const checkpoint = Effect.suspend(() =>
      Deferred.isDoneUnsafe(attempt.cancel)
        ? Effect.fail(stoppedByUser())
        : assertCallerActive(caller),
    );
    const undo = Effect.suspend(() => {
      if (committed) return Effect.void;
      return Effect.all(
        [
          adopted ? previews.release({ threadId, tabId }) : Effect.void,
          boundId === null ? Effect.void : unbindDesktop(tabId, boundId),
        ],
        { discard: true },
      );
    });
    return yield* Effect.gen(function* () {
      yield* checkpoint;
      const item = itemById(itemId);
      if (item === undefined || item.tabId !== tabId || item.archived)
        return yield* browserToolFailure("item_not_found", "The tab closed while waiting.");
      if (stoppingOnTab(tabId))
        return yield* browserToolFailure(
          "browser_unavailable",
          "An agent that was stopped on this tab has not finished its last action yet. Try again shortly.",
        );
      const holder = leaseByTab(tabId);
      if (holder !== undefined) {
        const own = sameCaller(holder.lease.principal, caller.principal);
        if (own && (holder.lease.mode === input.mode || input.mode === "read"))
          return { _tag: "Lent", lease: holder.lease, created: false } satisfies LockedOutcome;
        if (!own && input.fromPanel !== true && holder.lease.leaseId !== approvedHolder)
          return { _tag: "Ask", holder } satisfies LockedOutcome;
        if (
          endLeaseState(
            holder,
            own
              ? browserToolFailure("lease_moved", "This lend was replaced by a new one.")
              : browserToolFailure(
                  "lease_moved",
                  "The user lent this tab to another agent. Ask for it again with browser_request_tab.",
                ),
          )
        )
          yield* releaseLeaseLocked(holder);
        yield* publishActivity;
        if (stoppingOnTab(tabId))
          return yield* browserToolFailure(
            "browser_unavailable",
            "The agent that had this tab has not finished its last action yet. Try again shortly.",
          );
      }
      yield* checkpoint;
      const bindId = randomId();
      boundId = bindId;
      const bound = yield* bindDesktop(tabId, { threadId, tabId }, bindId);
      if (!bound)
        return yield* browserToolFailure(
          "browser_unavailable",
          "The browser did not attach the tab. Try again.",
        );
      yield* checkpoint;
      const adoption = yield* Effect.forkIn(
        previews.adopt({ threadId, tabId, profileId: item.profileId, mode: input.mode }),
        scope,
      );
      const ok = yield* Fiber.join(adoption).pipe(
        Effect.timeoutOption(Duration.millis(ADOPT_TIMEOUT_MS)),
        Effect.onInterrupt(() => reconcileAdoption(adoption, threadId, tabId, caller.display)),
      );
      if (Option.isNone(ok)) {
        yield* reconcileAdoption(adoption, threadId, tabId, caller.display);
        return yield* browserToolFailure(
          "browser_unavailable",
          "The browser did not take the tab in time. Try again.",
        );
      }
      adopted = ok.value;
      if (!ok.value)
        return yield* browserToolFailure("browser_unavailable", "The tab could not be lent.");
      yield* checkpoint;
      const now = yield* Clock.currentTimeMillis;
      const entry: LeaseEntry = {
        lease: {
          leaseId: AgentLeaseId.make(randomId()),
          itemId,
          tabId,
          mode: input.mode,
          state: "active",
          principal: caller.principal,
          display: caller.display,
          grantedAt: iso(now),
          lastAgentInputAt: null,
          driving: false,
        },
        threadId,
        profileId: item.profileId,
        bindId,
        ended: Deferred.makeUnsafe(),
        humanSignal: Deferred.makeUnsafe(),
        lastUsedAt: now,
        held: null,
      };
      if (Deferred.isDoneUnsafe(attempt.cancel) || leaseByTab(tabId) !== undefined)
        return yield* stoppedByUser();
      leases.set(entry.lease.leaseId, entry);
      committed = true;
      return { _tag: "Lent", lease: entry.lease, created: true } satisfies LockedOutcome;
    }).pipe(Effect.onExit(() => undo));
  });

  /**
   * Runs an operation that reaches the browser between a durable intent and a durable outcome.
   * A process death in between leaves the intent, which the next start marks `unknown`.
   */
  const withIntent = <A>(
    intent: AuditDraft,
    effect: Effect.Effect<A, BrowserToolFailure>,
    okReason: (value: A) => string | undefined,
  ): Effect.Effect<A, BrowserToolFailure> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        yield* recordIntent(intent);
        const exit = yield* Effect.exit(restore(effect));
        const outcome = Exit.isSuccess(exit)
          ? yield* completed(intent, "ok", okReason(exit.value))
          : Cause.hasInterruptsOnly(exit.cause)
            ? yield* completed(intent, "unknown", "caller-gone")
            : yield* Effect.gen(function* () {
                const failure = Cause.squash(exit.cause);
                const code = isBrowserToolFailure(failure) ? failure.code : tagOf(failure);
                return yield* completed(
                  intent,
                  code === "stopped_by_user" ? "stopped" : "failed",
                  code,
                );
              });
        yield* recordOutcome(outcome);
        return yield* exit;
      }),
    );

  const lend = Effect.fn("AgentControl.lend")(function* (caller: AgentCaller, input: LendInput) {
    const attempt: LendAttempt = {
      key: principalKey(caller.principal),
      threadId: callerThreadId(caller.principal),
      display: caller.display,
      cancel: Deferred.makeUnsafe<never, BrowserToolFailure>(),
      settled: Deferred.makeUnsafe<void>(),
    };
    lendAttempts.add(attempt);
    const cancellable = <A, E>(effect: Effect.Effect<A, E>) =>
      Effect.raceFirst(effect, Deferred.await(attempt.cancel));
    const checkpoint = Effect.suspend(() =>
      Deferred.isDoneUnsafe(attempt.cancel)
        ? Effect.fail(stoppedByUser())
        : assertCallerActive(caller),
    );
    const prepare = Effect.gen(function* () {
      yield* checkpoint;
      if (caller.readOnly && input.mode === "act")
        return yield* browserToolFailure(
          "read_only_lease",
          "This client was approved for read-only access. Ask for mode 'read'.",
        );
      const current = yield* requireInventory;
      const itemId = input.item === "current" ? current.current?.itemId : input.item;
      if (itemId === undefined)
        return yield* browserToolFailure(
          "item_not_found",
          "No browser window is focused. Pass an itemId from browser_tabs.",
        );
      const found = itemById(itemId);
      if (found === undefined || found.archived)
        return yield* browserToolFailure("item_not_found", "No open tab has that itemId.");
      if (found.tabId === null) {
        yield* publish({ _tag: "Wake", itemId });
        const woke = yield* cancellable(
          waitForInventory(() => itemById(itemId)?.tabId != null, WAKE_TIMEOUT_MS),
        );
        yield* checkpoint;
        if (!woke)
          return yield* browserToolFailure(
            "tab_asleep",
            "The tab is asleep and did not wake. Ask the user to open it.",
          );
      }
      const item = itemById(itemId)!;
      const tabId = item.tabId!;
      const existing = leaseByTab(tabId);
      if (
        existing !== undefined &&
        sameCaller(existing.lease.principal, caller.principal) &&
        (existing.lease.mode === input.mode || input.mode === "read")
      )
        return { _tag: "Held", lease: existing.lease } as const;
      let approvedHolder: AgentLeaseId | null = null;
      const foreign =
        existing !== undefined && !sameCaller(existing.lease.principal, caller.principal)
          ? existing
          : undefined;
      if (
        input.fromPanel !== true &&
        (foreign !== undefined || needsPrompt(caller, false, current))
      ) {
        yield* cancellable(askUser(caller, item, input.mode, input.reason, foreign));
        yield* checkpoint;
        approvedHolder = foreign?.lease.leaseId ?? null;
      }
      return { _tag: "Ready", item, itemId, tabId, approvedHolder } as const;
    });
    const bindLease = Effect.fn("AgentControl.lend.bindLease")(function* (ready: {
      readonly item: AgentInventoryItem;
      readonly itemId: BrowserItemId;
      readonly tabId: PreviewTabId;
      readonly approvedHolder: AgentLeaseId | null;
    }) {
      const { item, itemId, tabId } = ready;
      let approvedHolder = ready.approvedHolder;
      for (let round = 0; round < MAX_LEND_ROUNDS; round += 1) {
        const locked = yield* Effect.forkChild(
          tabLock(tabId).withPermit(
            lendLocked(caller, input, attempt, itemId, tabId, approvedHolder),
          ),
        );
        const cancelled = yield* Effect.raceFirst(
          Fiber.await(locked).pipe(Effect.as(false)),
          Deferred.await(attempt.cancel).pipe(Effect.orElseSucceed(() => true)),
        );
        if (cancelled) {
          yield* Fiber.interrupt(locked);
          return yield* stoppedByUser();
        }
        const outcome = yield* Fiber.join(locked);
        if (outcome._tag === "Lent") {
          if (outcome.created) yield* publishActivity;
          return outcome;
        }
        yield* cancellable(askUser(caller, item, input.mode, input.reason, outcome.holder));
        yield* checkpoint;
        approvedHolder = outcome.holder.lease.leaseId;
      }
      return yield* browserToolFailure(
        "lease_moved",
        "The tab kept moving between agents. Ask for it again.",
      );
    });
    return yield* Effect.gen(function* () {
      const stoppedWins = (failure: BrowserToolFailure) =>
        Deferred.isDoneUnsafe(attempt.cancel) ? stoppedByUser() : failure;
      const prepared = yield* prepare.pipe(
        Effect.catch((failure) => refuse("lend", callFields(caller), stoppedWins(failure))),
      );
      if (prepared._tag === "Held") return prepared.lease;
      const intent = yield* draft("lend", "pending", {
        ...callFields(caller),
        itemId: prepared.itemId,
        url: prepared.item.url,
        tabId: prepared.tabId,
      });
      const lent = yield* withIntent(
        intent,
        bindLease(prepared).pipe(Effect.mapError(stoppedWins)),
        (outcome) => (outcome.created ? undefined : "already-lent"),
      );
      return lent.lease;
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          lendAttempts.delete(attempt);
          Deferred.doneUnsafe(attempt.settled, Effect.void);
        }),
      ),
    );
  });

  const requestTab: AgentControl["Service"]["requestTab"] = (caller, input) =>
    lend(caller, input).pipe(
      Effect.map((lease): BrowserRequestTabResult => ({
        leaseId: lease.leaseId,
        itemId: lease.itemId,
        tabId: lease.tabId,
        mode: lease.mode,
      })),
    );

  const lendFromUser: AgentControl["Service"]["lendFromUser"] = (input, caller) =>
    lend(caller, { item: input.itemId, mode: input.mode, fromPanel: input.fromPanel });

  const finishLease = Effect.fn("AgentControl.finishLease")(function* (
    entry: LeaseEntry,
    operation: AgentAuditOperation,
    result: AgentAuditResult,
    failure: BrowserToolFailure,
    reason?: string,
  ) {
    if (leases.get(entry.lease.leaseId) !== entry) return;
    const cleanup = endLeaseNow(entry, failure);
    yield* Effect.all(
      [
        recordForUser(operation, result, {
          principal: entry.lease.principal,
          display: entry.lease.display,
          itemId: entry.lease.itemId,
          url: itemById(entry.lease.itemId)?.url,
          tabId: entry.lease.tabId,
          ...(reason === undefined ? {} : { reason }),
        }),
        cleanup,
      ],
      { concurrency: "unbounded", discard: true },
    );
    yield* publishActivity;
  });

  const returnedFailure = () =>
    browserToolFailure("not_lent_to_caller", "This tab was returned. Ask for it again.");

  const returnTab: AgentControl["Service"]["returnTab"] = Effect.fn("AgentControl.returnTab")(
    function* (caller, tabId) {
      const entry = leaseByTab(tabId);
      if (entry === undefined || !sameCaller(entry.lease.principal, caller.principal)) {
        const active = yield* Effect.result(assertGrantActive(caller));
        const reason = active._tag === "Failure" ? active.failure.code : "not_lent_to_caller";
        const row = yield* draft("return", "denied", {
          ...callFields(caller, "browser_return_tab"),
          tabId,
          reason,
        });
        yield* journal.recordRefusal(row).pipe(Effect.mapError(() => auditUnavailable()));
        return false;
      }
      yield* finishLease(entry, "return", "ok", returnedFailure());
      return true;
    },
  );

  const returnLease: AgentControl["Service"]["returnLease"] = Effect.fn("AgentControl.returnLease")(
    function* (leaseId) {
      const entry = leases.get(leaseId);
      if (entry !== undefined) yield* finishLease(entry, "return", "ok", returnedFailure(), "user");
    },
  );

  const stopLease: AgentControl["Service"]["stopLease"] = Effect.fn("AgentControl.stopLease")(
    function* (leaseId) {
      const entry = leases.get(leaseId);
      if (entry === undefined) return settledOutcome([]);
      const principal = entry.lease.principal;
      const target = targetOf(principal);
      yield* fenceHost(target.threadId);
      const begun = beginStop(target);
      const [stopped, saved] = yield* Effect.all(
        [
          finishStop(target, begun),
          recordStop("stop", begun.grants, {
            principal,
            display: entry.lease.display,
            itemId: entry.lease.itemId,
            url: itemById(entry.lease.itemId)?.url,
            tabId: entry.lease.tabId,
          }),
        ],
        { concurrency: "unbounded" },
      );
      return yield* reportStop("stop", stopped, new Set([target.threadId]), saved);
    },
  );

  const threadTarget = (threadId: ThreadId): StopTarget => {
    const mirror = [...grants.values()].find(({ grant }) => grant.mirrorThreadId === threadId);
    return mirror === undefined
      ? { key: `thread:${threadId}`, threadId, clientId: null }
      : grantTarget(mirror.grant);
  };

  const stopAll: AgentControl["Service"]["stopAll"] = Effect.gen(function* () {
    const requesting = yield* fenceHost(null);
    const targets = new Map<string, StopTarget>();
    for (const threadId of requesting) {
      const target = threadTarget(threadId);
      targets.set(target.key, target);
    }
    for (const entry of leases.values()) {
      const target = targetOf(entry.lease.principal);
      targets.set(target.key, target);
    }
    for (const { grant } of grants.values())
      if (grant.state === "active") targets.set(`client:${grant.clientId}`, grantTarget(grant));
    for (const tab of agentTabs.values()) {
      const target = threadTarget(tab.threadId);
      targets.set(target.key, target);
    }
    const attempts = [...lendAttempts];
    for (const attempt of attempts)
      Deferred.doneUnsafe(attempt.cancel, Effect.fail(stoppedByUser()));
    for (const pending of pendingLends.values())
      Deferred.doneUnsafe(pending.answer, Effect.succeed(false));
    for (const pending of pendingHandoffs.values())
      Deferred.doneUnsafe(pending.answer, Effect.succeed("cancelled" as const));
    const stoppedGrants: AgentGrant[] = [];
    const stops = [...targets.values()].map((target) => {
      const begun = beginStop(target);
      stoppedGrants.push(...begun.grants);
      return finishStop(target, begun);
    });
    const [settled, saved] = yield* Effect.all(
      [
        Effect.all(
          [
            Effect.all(stops, { concurrency: "unbounded" }).pipe(Effect.map((all) => all.flat())),
            Effect.forEach(attempts, settleAttempt, { concurrency: "unbounded" }),
          ],
          { concurrency: "unbounded" },
        ),
        recordStop("stop-all", stoppedGrants, {}),
      ],
      { concurrency: "unbounded" },
    );
    const entries = [...new Set(settled.flat().filter((entry) => entry !== null))];
    const hooksProven = yield* Effect.forEach(
      [...stopAllHooks],
      (hook) =>
        Effect.forkIn(Effect.exit(hook), scope).pipe(
          Effect.flatMap((fiber) => Effect.timeoutOption(Fiber.await(fiber), STOP_HOOK_TIMEOUT)),
          Effect.map((result) =>
            Option.match(result, {
              onNone: () => false,
              onSome: (exit) =>
                Exit.isSuccess(exit) && Exit.isSuccess(exit.value) && exit.value.value,
            }),
          ),
        ),
      { concurrency: "unbounded" },
    );
    return yield* reportStop("stop-all", entries, null, saved, !hooksProven.includes(false));
  });

  const onStopAll: AgentControl["Service"]["onStopAll"] = (hook) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        stopAllHooks.add(hook);
        return hook;
      }),
      (registered) => Effect.sync(() => stopAllHooks.delete(registered)),
    ).pipe(Effect.asVoid);

  const stopThread: AgentControl["Service"]["stopThread"] = Effect.fn("AgentControl.stopThread")(
    function* (threadId) {
      const target = threadTarget(threadId);
      yield* fenceHost(target.threadId);
      const begun = beginStop(target);
      const [stopped, saved] = yield* Effect.all(
        [finishStop(target, begun), recordStop("stop", begun.grants, {})],
        { concurrency: "unbounded" },
      );
      return yield* reportStop("stop", stopped, new Set([target.threadId]), saved);
    },
  );

  const pendingRequests: AgentControl["Service"]["pendingRequests"] = Effect.sync(() => ({
    lendRequests: [...pendingLends.values()].map((pending) => pending.request),
    handoffs: [...pendingHandoffs.values()].map((pending) => pending.handoff),
  }));

  const takeOverEntry = Effect.fn("AgentControl.takeOverEntry")(function* (
    entry: LeaseEntry,
    operation: "take-over",
  ) {
    if (entry.lease.state === "human-control") return;
    entry.lease = { ...entry.lease, state: "human-control" };
    const signal = entry.humanSignal;
    entry.humanSignal = Deferred.makeUnsafe();
    Deferred.doneUnsafe(
      signal,
      Effect.fail(
        browserToolFailure(
          "human_control",
          "The user took over this tab. Wait for them to hand it back, then snapshot again.",
        ),
      ),
    );
    const hold = Effect.gen(function* () {
      if (entry.lease.mode !== "act" || entry.held !== null) return;
      const { held } = yield* holdTab(entry.threadId, entry.lease.tabId);
      if (held === null) return;
      if (leases.get(entry.lease.leaseId) === entry && entry.lease.state === "human-control") {
        entry.held = held;
        yield* drain(held);
      } else yield* held.release;
    });
    yield* Effect.all(
      [
        hold,
        recordForUser(operation, "ok", {
          principal: entry.lease.principal,
          display: entry.lease.display,
          itemId: entry.lease.itemId,
          url: itemById(entry.lease.itemId)?.url,
          tabId: entry.lease.tabId,
        }),
        publishActivity,
      ],
      { concurrency: "unbounded", discard: true },
    );
  });

  const takeOver: AgentControl["Service"]["takeOver"] = Effect.fn("AgentControl.takeOver")(
    function* (leaseId) {
      const entry = leases.get(leaseId);
      if (entry !== undefined) yield* takeOverEntry(entry, "take-over");
    },
  );

  const humanInput: AgentControl["Service"]["humanInput"] = Effect.fn("AgentControl.humanInput")(
    function* (tabId) {
      const entry = leaseByTab(tabId);
      if (entry !== undefined && entry.lease.mode === "act")
        yield* takeOverEntry(entry, "take-over");
    },
  );

  const markNeedsReload: AgentControl["Service"]["markNeedsReload"] = Effect.fn(
    "AgentControl.markNeedsReload",
  )(function* (tabId, needsReload) {
    const entry = leaseByTab(tabId);
    if (entry === undefined || (entry.lease.needsReload === true) === needsReload) return;
    const { needsReload: _previous, ...lease } = entry.lease;
    entry.lease = needsReload ? { ...lease, needsReload: true } : lease;
    yield* publishActivity;
  });

  const handBack: AgentControl["Service"]["handBack"] = Effect.fn("AgentControl.handBack")(
    function* (leaseId) {
      const entry = leases.get(leaseId);
      if (entry === undefined || entry.lease.state !== "human-control") return;
      entry.lease = { ...entry.lease, state: "active" };
      const held = entry.held;
      entry.held = null;
      yield* settleInFlight((call) => call.tabId === entry.lease.tabId);
      if (held !== null) yield* held.release;
      entry.lastUsedAt = yield* Clock.currentTimeMillis;
      yield* recordForUser("hand-back", "ok", {
        principal: entry.lease.principal,
        display: entry.lease.display,
        itemId: entry.lease.itemId,
        url: itemById(entry.lease.itemId)?.url,
        tabId: entry.lease.tabId,
      });
      yield* publishActivity;
    },
  );

  const ownsBackgroundTab = (caller: AgentCaller, tabId: PreviewTabId) =>
    agentTabs.has(`${callerThreadId(caller.principal)}\u0000${tabId}`);

  const guard: AgentControl["Service"]["guard"] = Effect.fn("AgentControl.guard")(
    function* (caller, call, run) {
      const fields = callFields(caller, call.toolName);
      const denied = (failure: BrowserToolFailure) =>
        refuse("tool-call", { ...fields, tabId: call.tabId }, failure);
      const active = yield* assertCallerActive(caller).pipe(Effect.result);
      if (active._tag === "Failure") {
        if (active.failure.code === "audit_unavailable") return yield* active.failure;
        return yield* denied(active.failure);
      }
      const own = leasesOf(caller.principal);
      const tabId =
        call.tabId ??
        (own.length === 1 && agentTabsOf(caller).length === 0 ? own[0]!.lease.tabId : undefined);
      const entry = tabId === undefined ? undefined : leaseByTab(tabId);
      const isRead = READ_OPERATIONS.has(call.operation);
      if (entry !== undefined) {
        if (!sameCaller(entry.lease.principal, caller.principal))
          return yield* denied(
            browserToolFailure(
              "not_lent_to_caller",
              "This tab is lent to another agent. Ask for it with browser_request_tab.",
            ),
          );
        if (!isRead && entry.lease.mode === "read")
          return yield* denied(
            browserToolFailure(
              "read_only_lease",
              "This tab was lent for reading. Ask again with mode 'act' to drive it.",
            ),
          );
        if (!isRead && entry.lease.state === "human-control")
          return yield* denied(
            browserToolFailure(
              "human_control",
              "The user is driving this tab. Wait for them to hand it back.",
            ),
          );
      } else if (tabId !== undefined && caller.principal._tag === "OutsideClient") {
        const item = itemByTab(tabId);
        if (item !== undefined && !ownsBackgroundTab(caller, tabId))
          return yield* denied(
            browserToolFailure(
              "not_lent_to_caller",
              "This is one of the user's tabs. Ask for it with browser_request_tab first.",
            ),
          );
      }
      const itemFields = {
        itemId: entry?.lease.itemId ?? null,
        url: entry === undefined ? null : itemById(entry.lease.itemId)?.url,
      };
      const intent = yield* draft("tool-call", "pending", {
        ...fields,
        ...itemFields,
        tabId,
        actionClass: isRead ? "read" : "act",
      });
      const stopFailureNow = (): Effect.Effect<BrowserToolFailure | undefined> =>
        entry !== undefined && leases.get(entry.lease.leaseId) !== entry
          ? Deferred.await(entry.ended).pipe(Effect.flip)
          : assertGrantActive(caller).pipe(
              Effect.as(undefined),
              Effect.catch((failure) => Effect.succeed(failure)),
            );
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          yield* recordIntent(intent);
          const stoppedDuringIntent = yield* stopFailureNow();
          if (stoppedDuringIntent !== undefined) {
            yield* recordOutcome(yield* completed(intent, "stopped", stoppedDuringIntent.code));
            return yield* stoppedDuringIntent;
          }
          const grantStopped =
            caller.principal._tag === "OutsideClient"
              ? grants.get(caller.principal.clientId)?.stopped
              : undefined;
          const signals: Array<Effect.Effect<never, BrowserToolFailure>> = [];
          if (grantStopped !== undefined) signals.push(Deferred.await(grantStopped));
          if (entry !== undefined) {
            signals.push(Deferred.await(entry.ended));
            if (!isRead) signals.push(Deferred.await(entry.humanSignal));
            entry.lastUsedAt = yield* Clock.currentTimeMillis;
          }
          const tracked: InFlightCall = {
            key: principalKey(caller.principal),
            tabId,
            done: Deferred.makeUnsafe<void>(),
          };
          inFlight.add(tracked);
          let forked = false;
          let workReleased = false;
          let outcomeReleased = false;
          const settleTracked = () => {
            if (!workReleased || !outcomeReleased) return;
            inFlight.delete(tracked);
            Deferred.doneUnsafe(tracked.done, Effect.void);
          };
          const releaseWork = Effect.sync(() => {
            workReleased = true;
            settleTracked();
          });
          const releaseOutcome = Effect.sync(() => {
            outcomeReleased = true;
            if (!forked) workReleased = true;
            settleTracked();
          });
          return yield* Effect.gen(function* () {
            const work = yield* Effect.forkIn(
              run({ tabId, threadId: callerThreadId(caller.principal) }).pipe(
                Effect.ensuring(releaseWork),
              ),
              scope,
            );
            forked = true;
            const joined = Fiber.join(work);
            const raced =
              signals.length === 0
                ? joined
                : Effect.raceFirst(
                    joined,
                    Effect.raceAllFirst(signals) as Effect.Effect<never, BrowserToolFailure>,
                  );
            const outcome = yield* restore(raced).pipe(
              Effect.onInterrupt(() => Fiber.interrupt(work)),
              Effect.exit,
            );
            if (Exit.isFailure(outcome) && Cause.hasInterruptsOnly(outcome.cause)) {
              yield* releaseOutcome;
              yield* recordOutcome(yield* completed(intent, "unknown", "caller-gone")).pipe(
                Effect.ignore,
              );
              return yield* outcome;
            }
            const result = Exit.isSuccess(outcome)
              ? ({ _tag: "Success", success: outcome.value } as const)
              : ({ _tag: "Failure", failure: Cause.squash(outcome.cause) } as const);
            const stopFailure = yield* stopFailureNow();
            yield* releaseOutcome;
            if (stopFailure !== undefined) {
              const final =
                result._tag === "Success"
                  ? yield* completed(intent, "ok", "completed-before-stop")
                  : !isInterruption(result.failure)
                    ? yield* completed(intent, "failed", tagOf(result.failure))
                    : yield* completed(
                        intent,
                        "stopped",
                        isRead ? stopFailure.code : INTERRUPTED_REASON,
                      );
              yield* recordOutcome(final);
              return yield* stopFailure;
            }
            yield* touchGrant(caller);
            yield* recordOutcome(
              result._tag === "Success"
                ? yield* completed(intent, "ok", undefined)
                : yield* completed(intent, "failed", tagOf(result.failure)),
            );
            return yield* outcome;
          }).pipe(Effect.ensuring(releaseOutcome));
        }),
      );
    },
  );

  const agentTabsOf = (caller: AgentCaller) => {
    const threadId = callerThreadId(caller.principal);
    return [...agentTabs.values()].filter((tab) => tab.threadId === threadId);
  };

  const profileForSpace: AgentControl["Service"]["profileForSpace"] = Effect.fn(
    "AgentControl.profileForSpace",
  )(function* (caller, space) {
    yield* assertCallerActive(caller);
    const current = yield* requireInventory;
    if (space === undefined) {
      const focusedItem = current.current === null ? undefined : itemById(current.current.itemId);
      return (
        focusedItem?.profileId ?? current.spaces[0]?.profileId ?? ("default" as BrowserProfileId)
      );
    }
    const wanted = space.trim().toLowerCase();
    const match =
      current.spaces.find((candidate) => candidate.id === space) ??
      current.spaces.find((candidate) => candidate.name.toLowerCase() === wanted);
    if (match === undefined)
      return yield* browserToolFailure(
        "space_not_found",
        `No space is named "${clip(space, 64)}".`,
      );
    return match.profileId;
  });

  const handoff: AgentControl["Service"]["handoff"] = Effect.fn("AgentControl.handoff")(
    function* (caller, input) {
      yield* assertCallerActive(caller);
      yield* requireInventory;
      const own = leasesOf(caller.principal);
      const tabId =
        input.tabId ?? (own.length === 1 ? own[0]!.lease.tabId : agentTabsOf(caller).at(-1)?.tabId);
      if (tabId === undefined)
        return yield* browserToolFailure(
          "not_lent_to_caller",
          "Pass the tabId of a tab lent to you or one you opened.",
        );
      const lease = leaseByTab(tabId);
      if (lease !== undefined && !sameCaller(lease.lease.principal, caller.principal))
        return yield* browserToolFailure(
          "not_lent_to_caller",
          "This tab is lent to another agent.",
        );
      if (lease === undefined && !ownsBackgroundTab(caller, tabId))
        return yield* browserToolFailure(
          "not_lent_to_caller",
          "Pass the tabId of a tab lent to you or one you opened.",
        );
      const now = yield* Clock.currentTimeMillis;
      const pending: PendingHandoff = {
        handoff: {
          handoffId: AgentRequestId.make(randomId()),
          itemId: lease?.lease.itemId ?? itemByTab(tabId)?.itemId ?? null,
          tabId,
          display: caller.display,
          message: clip(input.message.trim(), 280) || "The agent needs you on this page.",
          requestedAt: iso(now),
        },
        principal: caller.principal,
        answer: Deferred.makeUnsafe(),
      };
      pendingHandoffs.set(pending.handoff.handoffId, pending);
      yield* recordForAgent("handoff", "ok", {
        ...callFields(caller, "browser_handoff"),
        itemId: pending.handoff.itemId,
        tabId,
      }).pipe(
        Effect.tapError(() => Effect.sync(() => pendingHandoffs.delete(pending.handoff.handoffId))),
      );
      yield* publish({ _tag: "Handoff", handoff: pending.handoff });
      const grantStopped =
        caller.principal._tag === "OutsideClient"
          ? grants.get(caller.principal.clientId)?.stopped
          : undefined;
      const waited = Deferred.await(pending.answer).pipe(
        Effect.timeoutOption(Duration.millis(input.timeoutMs ?? DEFAULT_HANDOFF_TIMEOUT_MS)),
        Effect.map(Option.getOrElse(() => "timeout" as const)),
      );
      const outcome = yield* (
        grantStopped === undefined ? waited : Effect.raceFirst(waited, Deferred.await(grantStopped))
      ).pipe(
        Effect.ensuring(
          Effect.suspend(() => {
            pendingHandoffs.delete(pending.handoff.handoffId);
            const settled = Deferred.isDoneUnsafe(pending.answer)
              ? Effect.void
              : Effect.sync(() =>
                  Deferred.doneUnsafe(pending.answer, Effect.succeed("cancelled" as const)),
                );
            return settled.pipe(
              Effect.andThen(Deferred.await(pending.answer)),
              Effect.flatMap((final) =>
                publish({
                  _tag: "HandoffSettled",
                  handoffId: pending.handoff.handoffId,
                  outcome: final,
                }),
              ),
            );
          }),
        ),
      );
      if (outcome === "timeout") Deferred.doneUnsafe(pending.answer, Effect.succeed("timeout"));
      return { outcome } satisfies BrowserHandoffResult;
    },
  );

  const respondToLendRequest: AgentControl["Service"]["respondToLendRequest"] = Effect.fn(
    "AgentControl.respondToLendRequest",
  )((input) =>
    Effect.sync(() => {
      const pending = pendingLends.get(input.requestId);
      if (pending === undefined) return;
      if (input.approve && input.remember === true)
        rememberedLends.add(principalKey(pending.request.principal));
      Deferred.doneUnsafe(pending.answer, Effect.succeed(input.approve));
    }),
  );

  const resolveHandoff: AgentControl["Service"]["resolveHandoff"] = Effect.fn(
    "AgentControl.resolveHandoff",
  )((input) =>
    Effect.sync(() => {
      const pending = pendingHandoffs.get(input.handoffId);
      if (pending !== undefined) Deferred.doneUnsafe(pending.answer, Effect.succeed(input.outcome));
    }),
  );

  const pushInventory: AgentControl["Service"]["pushInventory"] = Effect.fn(
    "AgentControl.pushInventory",
  )(function* (next) {
    if (inventory !== null && next.revision < inventory.revision) return;
    inventory = next;
    for (const waiter of inventoryWaiters) Deferred.doneUnsafe(waiter, Effect.void);
    endTabsWhere((watch) => watch.desktop && desktopTabGone(watch.tabId));
    const gone = [...leases.values()].filter((entry) => {
      const item = itemById(entry.lease.itemId);
      return item === undefined || item.tabId !== entry.lease.tabId || item.archived;
    });
    for (const entry of gone)
      yield* finishLease(
        entry,
        "return",
        "ok",
        browserToolFailure("item_not_found", "The tab closed or went to sleep. Ask for it again."),
        "tab_gone",
      );
    yield* publishActivity;
  });

  const bindResult: AgentControl["Service"]["bindResult"] = Effect.fn("AgentControl.bindResult")(
    (result) =>
      Effect.sync(() => {
        const pending = pendingBinds.get(result.bindId);
        if (pending !== undefined) Deferred.doneUnsafe(pending, Effect.succeed(result.ok));
      }),
  );

  const endAllForDesktopLoss = Effect.gen(function* () {
    for (const entry of Array.from(leases.values()))
      yield* finishLease(
        entry,
        "return",
        "ok",
        browserToolFailure("browser_unavailable", "The browser closed. Ask for the tab again."),
        "browser_unavailable",
      );
    for (const pending of pendingLends.values())
      Deferred.doneUnsafe(pending.answer, Effect.succeed(false));
    for (const pending of pendingHandoffs.values())
      Deferred.doneUnsafe(pending.answer, Effect.succeed("cancelled" as const));
    inventory = null;
  });

  const desktopEvents: AgentControl["Service"]["desktopEvents"] = Stream.unwrap(
    Effect.gen(function* () {
      const subscription = yield* PubSub.subscribe(events);
      desktopLinks += 1;
      desktopGeneration += 1;
      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          desktopLinks -= 1;
          const generation = desktopGeneration;
          yield* fork(
            Effect.sleep(Duration.millis(DESKTOP_GRACE_MS)).pipe(
              Effect.andThen(
                Effect.suspend(() =>
                  desktopLinks === 0 && desktopGeneration === generation
                    ? endAllForDesktopLoss
                    : Effect.void,
                ),
              ),
            ),
          );
        }),
      );
      const activity = yield* snapshotActivity;
      const durableKillSwitch = yield* readDurableKeystoneKillSwitch();
      if (durableKillSwitch !== null) {
        latestKeystoneKillSwitch = durableKillSwitch;
      }
      const initialKillSwitch = durableKillSwitch ?? latestKeystoneKillSwitch;
      const initial: AgentControlEvent[] = [
        { _tag: "Activity", activity },
        ...(initialKillSwitch !== null
          ? ([{ _tag: "KeystoneKillSwitch", state: initialKillSwitch }] as AgentControlEvent[])
          : []),
        ...[...pendingLends.values()].map((pending): AgentControlEvent => ({
          _tag: "LendRequest",
          request: pending.request,
        })),
        ...[...pendingHandoffs.values()].map((pending): AgentControlEvent => ({
          _tag: "Handoff",
          handoff: pending.handoff,
        })),
        ...[...leases.values()].map((entry): AgentControlEvent => ({
          _tag: "Bind",
          bind: {
            bindId: entry.bindId,
            tabId: entry.lease.tabId,
            serverTab: { threadId: entry.threadId, tabId: entry.lease.tabId },
          },
        })),
      ];
      return Stream.concat(Stream.fromIterable(initial), Stream.fromSubscription(subscription));
    }),
  );

  const reloadChecks: Array<(tabId: PreviewTabId) => Effect.Effect<void>> = [];
  const onReloadedLease: AgentControl["Service"]["onReloadedLease"] = (check) =>
    Effect.sync(() => {
      reloadChecks.push(check);
    });
  const checkReloadedLease = (event: PreviewEvent) => {
    if (event.type !== "navigated" || event.snapshot.navStatus._tag !== "Success")
      return Effect.void;
    const entry = [...leases.values()].find(
      (candidate) =>
        candidate.threadId === event.threadId &&
        candidate.lease.tabId === event.tabId &&
        candidate.lease.needsReload === true,
    );
    if (entry === undefined) return Effect.void;
    return Effect.forEach(reloadChecks, (check) => check(entry.lease.tabId).pipe(Effect.ignore), {
      discard: true,
    });
  };

  const trackPreviewEvent = (event: PreviewEvent) =>
    Effect.suspend(() => {
      if (event.type === "opened" || event.type === "navigated" || event.type === "resized") {
        const snapshot = event.snapshot;
        const key = `${snapshot.threadId}\u0000${snapshot.tabId}`;
        const isAgentTab =
          snapshot.runtime === "server" &&
          snapshot.automationOwner !== undefined &&
          snapshot.hostedBy === undefined;
        if (!isAgentTab) return Effect.void;
        const nav = snapshot.navStatus;
        const previous = agentTabs.get(key);
        agentTabs.set(key, {
          threadId: ThreadId.make(snapshot.threadId),
          tabId: snapshot.tabId,
          profileId: snapshot.profileId ?? ("default" as BrowserProfileId),
          title: nav._tag === "Idle" ? (previous?.title ?? "New tab") : nav.title || nav.url,
          url: nav._tag === "Idle" ? (previous?.url ?? null) : nav.url,
        });
        return previous === undefined ? publishActivity : Effect.void;
      }
      if (event.type === "closed") {
        const removed = agentTabs.delete(`${event.threadId}\u0000${event.tabId}`);
        endTabsWhere(
          (watch) =>
            !watch.desktop && watch.threadId === event.threadId && watch.tabId === event.tabId,
        );
        const lent = [...leases.values()].find(
          (entry) => entry.threadId === event.threadId && entry.lease.tabId === event.tabId,
        );
        if (lent !== undefined)
          return finishLease(lent, "return", "ok", returnedFailure(), "preview_closed");
        return removed ? publishActivity : Effect.void;
      }
      return Effect.void;
    });

  yield* previews.events.pipe(
    Stream.runForEach((event) =>
      trackPreviewEvent(event).pipe(Effect.andThen(checkReloadedLease(event))),
    ),
    Effect.ignore,
    Effect.forkScoped,
  );

  const sweepIdleLeases = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    for (const entry of Array.from(leases.values())) {
      const lastInput = itemByTab(entry.lease.tabId)?.lastAgentInputAt;
      const lastActive = Math.max(
        entry.lastUsedAt,
        lastInput ? Date.parse(lastInput) : 0,
        Date.parse(entry.lease.grantedAt),
      );
      if (entry.lease.state === "active" && now - lastActive > LEASE_IDLE_MS)
        yield* finishLease(entry, "return", "ok", returnedFailure(), "idle");
    }
  });

  yield* sweepIdleLeases.pipe(
    Effect.andThen(Effect.sleep(Duration.millis(LEASE_SWEEP_INTERVAL_MS))),
    Effect.forever,
    Effect.forkScoped,
  );

  return AgentControl.of({
    outsideCaller,
    auditRefusal,
    registerIdentity,
    reattachIdentity,
    threadCaller,
    tabs,
    requestTab,
    returnTab,
    profileForSpace,
    guard,
    handoff,
    lendFromUser,
    returnLease,
    stopLease,
    markNeedsReload,
    onReloadedLease,
    stopAll,
    onStopAll,
    stopThread,
    pendingRequests,
    takeOver,
    handBack,
    humanInput,
    respondToLendRequest,
    resolveHandoff,
    pushInventory,
    bindResult,
    activity: snapshotActivity,
    desktopEvents,
    publishKeystoneKillSwitch,
    listAudit: store.listAudit,
    clearAudit: store.clearAudit.pipe(
      Effect.ignore,
      Effect.andThen(
        Effect.suspend(() => {
          journal.resetUnknownOutcomes();
          return publishActivity;
        }),
      ),
    ),
    listGrants: Effect.sync(() => [...grants.values()].map((entry) => entry.grant)),
    resumeGrant: Effect.fn("AgentControl.resumeGrant")(function* (clientId) {
      const entry = grants.get(clientId);
      if (entry === undefined || entry.grant.state === "active") return;
      entry.grant = { ...withoutPause(entry.grant), state: "active", awaitingApproval: false };
      entry.stopped = Deferred.makeUnsafe();
      yield* recordForUser(
        "grant",
        "ok",
        { clientId, display: outsideDisplay(entry.grant), reason: "resumed" },
        [grantSaveLine(entry.grant)],
      );
      yield* publishActivity;
    }),
    revokeGrant: Effect.fn("AgentControl.revokeGrant")(function* (clientId) {
      const entry = grants.get(clientId);
      if (entry === undefined) return { saved: true };
      const revoked = stopGrantNow(clientId, "revoked");
      const target = grantTarget(entry.grant);
      yield* fenceHost(target.threadId);
      const begun = beginStop(target);
      const [, saved] = yield* Effect.all(
        [
          finishStop(target, begun),
          recordStop("revoke", [...(revoked === null ? [] : [revoked]), ...begun.grants], {
            clientId,
            display: outsideDisplay(entry.grant),
          }),
        ],
        { concurrency: "unbounded" },
      );
      yield* publishActivity;
      return { saved };
    }),
    setHumanControl: Effect.fn("AgentControl.setHumanControl")((control) =>
      Effect.sync(() => {
        humanControl = control;
      }),
    ),
  });
});

const isBrowserToolFailure = Schema.is(BrowserToolFailure);

const isInterruption = (failure: unknown): boolean =>
  isBrowserToolFailure(failure) || tagOf(failure).includes("Interrupted");

const tagOf = (failure: unknown): string => {
  if (typeof failure === "object" && failure !== null) {
    if ("code" in failure && typeof failure.code === "string") return failure.code;
    if ("_tag" in failure && typeof failure._tag === "string") return failure._tag;
  }
  return "failed";
};

export const layer = Layer.effect(AgentControl, make);
