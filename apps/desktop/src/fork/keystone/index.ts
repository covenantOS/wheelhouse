import * as Config from "effect/Config";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import {
  type ActionReceipt,
  type AgentControlEvent,
  BrowserHostPort,
  type IsoDateTime,
  KEYSTONE_AREA,
  KEYSTONE_HTTP_PREFIX,
  type PendingApprovalPrompt,
  type PolicyActionKind,
  type PolicyEvaluationRequest,
  type PolicyEvaluationResult,
  type PolicyKillSwitchState,
  type PolicyMode,
  type PolicyRule,
  type PolicyStatusSnapshot,
  type ReceiptChainVerification,
} from "@t3tools/contracts";

import { AreaHandlerError, WheelhouseAreaBridge } from "../areas/areaRegistry.ts";
import { SlpBrowserAgentHooks } from "../bridge/AgentHooks.ts";
import { AgentLink } from "../browser/agents/AgentLeaseRegistry.ts";
import {
  SlpBrowserDatabase,
  SlpBrowserStore,
  type SlpBrowserConnection,
} from "../browser/store/BrowserStore.ts";
import { ActionReceiptStore } from "./actionReceipts.ts";
import { ElectronBrowserHostLive } from "./electronBrowserHost.ts";
import { KeystoneClient } from "./keystoneClient.ts";
import { PolicyFirewall } from "./policyFirewall.ts";
import { TeachKeystoneBridge, type TeachPolicyAuthority } from "./teachKeystone.ts";

const fallbackDigestHex = (input: string): string => {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
};

const areaError = (method: string) => (cause: unknown) =>
  new AreaHandlerError({
    area: "keystone",
    method,
    message: cause instanceof Error ? cause.message : String(cause),
  });

const DESKTOP_SOURCE_ID_META_KEY = "keystone_desktop_source_id";
const DESKTOP_CUTOVER_META_PREFIX = "keystone_server_cutover_v1:";

export interface LegacyDesktopKeystonePayload {
  readonly sourceId: string;
  readonly rules: ReadonlyArray<{
    readonly id: string;
    readonly originPattern: string;
    readonly action: PolicyActionKind | "*";
    readonly mode: PolicyMode;
    readonly reason: string;
    readonly updatedAt: IsoDateTime;
  }>;
  readonly killSwitch: PolicyKillSwitchState | null;
}

const tableExists = (db: SlpBrowserConnection, name: string): boolean => {
  try {
    const row = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(name) as { name?: string } | undefined;
    return row?.name === name;
  } catch {
    return false;
  }
};

const readLegacyDesktopRows = (db: SlpBrowserConnection) => {
  const rules: Array<{
    readonly id: string;
    readonly originPattern: string;
    readonly action: PolicyActionKind | "*";
    readonly mode: PolicyMode;
    readonly reason: string;
    readonly updatedAt: IsoDateTime;
  }> = [];

  if (tableExists(db, "keystone_policy_rules")) {
    const rows = db
      .prepare(
        "SELECT id, origin_pattern, action, mode, reason, updated_at FROM keystone_policy_rules",
      )
      .all() as unknown as ReadonlyArray<{
      readonly id: string;
      readonly origin_pattern: string;
      readonly action: string;
      readonly mode: string;
      readonly reason: string;
      readonly updated_at: string;
    }>;
    for (const row of rows) {
      rules.push({
        id: row.id,
        originPattern: row.origin_pattern,
        action: row.action as PolicyActionKind | "*",
        mode: row.mode as PolicyMode,
        reason: row.reason,
        updatedAt: row.updated_at as IsoDateTime,
      });
    }
  }

  let killSwitch: PolicyKillSwitchState | null = null;
  if (tableExists(db, "keystone_kill_switch")) {
    const ksRow = db
      .prepare("SELECT payload FROM keystone_kill_switch WHERE key = 'state'")
      .get() as { payload?: string } | undefined;
    if (ksRow?.payload) {
      try {
        const parsed = JSON.parse(ksRow.payload) as PolicyKillSwitchState;
        if (parsed.globalRevoked || (parsed.revokedSessions?.length ?? 0) > 0) {
          killSwitch = {
            globalRevoked: Boolean(parsed.globalRevoked),
            revokedSessions: Array.isArray(parsed.revokedSessions) ? parsed.revokedSessions : [],
            reason: parsed.reason ?? null,
            updatedAt: parsed.updatedAt,
          };
        }
      } catch {
        // Fail closed if persisted kill-switch state is unreadable.
        killSwitch = {
          globalRevoked: true,
          revokedSessions: [],
          reason: "Legacy desktop kill-switch state was unreadable; locked fail-closed.",
          updatedAt: DateTime.formatIso(DateTime.nowUnsafe()) as IsoDateTime,
        };
      }
    }
  }

  return { rules, killSwitch };
};

const resolveLegacyDesktopSourceId = (
  db: SlpBrowserConnection,
  explicitSourceId: string | undefined,
  state: {
    readonly rules: ReadonlyArray<unknown>;
    readonly killSwitch: PolicyKillSwitchState | null;
  },
): string => {
  const override = explicitSourceId?.trim();
  if (override && override.length > 0) {
    if (tableExists(db, "meta")) {
      db.prepare(
        "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(DESKTOP_SOURCE_ID_META_KEY, override);
    }
    return override;
  }

  if (tableExists(db, "meta")) {
    const existing = db
      .prepare("SELECT value FROM meta WHERE key = ?")
      .get(DESKTOP_SOURCE_ID_META_KEY) as { value?: string } | undefined;
    if (existing?.value && existing.value.trim().length > 0) {
      return existing.value.trim();
    }
    const generated = `dsk_${SecureRandom.uuidV4Unsafe().replaceAll("-", "").slice(0, 16)}`;
    db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run(
      DESKTOP_SOURCE_ID_META_KEY,
      generated,
    );
    return generated;
  }

  const digest = fallbackDigestHex(JSON.stringify(state));
  return `dsk_${digest}`;
};

const cutoverMarkerKeyForSource = (sourceId: string): string =>
  `${DESKTOP_CUTOVER_META_PREFIX}${sourceId}`;

const readLegacyDesktopKeystoneState = (
  db: SlpBrowserConnection,
  explicitSourceId?: string,
): LegacyDesktopKeystonePayload | null => {
  const raw = readLegacyDesktopRows(db);
  const sourceId = resolveLegacyDesktopSourceId(db, explicitSourceId, raw);

  if (tableExists(db, "meta")) {
    const marker = db
      .prepare("SELECT value FROM meta WHERE key = ?")
      .get(cutoverMarkerKeyForSource(sourceId)) as { value?: string } | undefined;
    if (marker?.value === "done") return null;
  }

  if (raw.rules.length === 0 && raw.killSwitch === null) {
    return null;
  }
  return { sourceId, rules: raw.rules, killSwitch: raw.killSwitch };
};

const markLegacyDesktopCutoverDone = (db: SlpBrowserConnection, sourceId: string): void => {
  if (!tableExists(db, "meta")) return;
  db.prepare(
    "INSERT INTO meta (key, value) VALUES (?, 'done') ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(cutoverMarkerKeyForSource(sourceId));
};

const isConfirmedCutoverResponse = (res: unknown, expectedSourceId: string): boolean => {
  if (typeof res !== "object" || res === null) return false;
  const record = res as {
    readonly sourceId?: unknown;
    readonly completed?: unknown;
    readonly alreadyCompleted?: unknown;
  };
  return (
    record.sourceId === expectedSourceId &&
    (record.completed === true || record.alreadyCompleted === true)
  );
};

export const migrateLegacyDesktopKeystoneToServer = Effect.fn(
  "keystone.migrateLegacyDesktopKeystoneToServer",
)(function* <E>(input: {
  readonly db: SlpBrowserConnection;
  readonly postToServer: (
    route: string,
    payload: LegacyDesktopKeystonePayload,
  ) => Effect.Effect<unknown, E>;
  readonly firewall?: PolicyFirewall;
  readonly sourceId?: string | undefined;
}) {
  const payload = readLegacyDesktopKeystoneState(input.db, input.sourceId);
  if (payload === null) {
    // Leave empty local state unmarked until an actual confirmed server cutover acknowledgement occurs.
    return { migrated: false, ruleCount: 0, killSwitchMigrated: false };
  }

  // Immediately enforce legacy revocations and deny rules locally even before server HTTP returns.
  if (input.firewall !== undefined) {
    for (const rule of payload.rules) {
      if (rule.mode === "deny") {
        input.firewall.setRule({
          id: rule.id,
          originPattern: rule.originPattern,
          action: rule.action,
          mode: rule.mode,
          reason: rule.reason,
        });
      }
    }
    if (payload.killSwitch !== null) {
      if (payload.killSwitch.globalRevoked) {
        input.firewall.triggerKillSwitch({
          reason: payload.killSwitch.reason ?? "Migrated desktop global kill-switch.",
        });
      }
      for (const sessionId of payload.killSwitch.revokedSessions) {
        input.firewall.triggerKillSwitch({
          sessionId,
          reason: payload.killSwitch.reason ?? "Migrated desktop session revocation.",
        });
      }
    }
  }

  const response = yield* input.postToServer(
    `${KEYSTONE_HTTP_PREFIX}/migrate-legacy-desktop`,
    payload,
  );
  if (!isConfirmedCutoverResponse(response, payload.sourceId)) {
    return yield* new AreaHandlerError({
      area: "keystone",
      method: "migrateLegacyDesktop",
      message: `Server cutover response did not confirm sourceId ${payload.sourceId}.`,
    });
  }
  markLegacyDesktopCutoverDone(input.db, payload.sourceId);
  return {
    migrated: true,
    ruleCount: payload.rules.length,
    killSwitchMigrated: payload.killSwitch !== null,
  };
});

export const applyKeystoneKillSwitchEvent = (input: {
  readonly state: PolicyKillSwitchState;
  readonly teach: Pick<TeachKeystoneBridge, "haltAllExecutions">;
  readonly firewall: Pick<PolicyFirewall, "triggerKillSwitch" | "resetKillSwitch">;
}): void => {
  const { state, teach, firewall } = input;
  firewall.resetKillSwitch({});
  if (state.globalRevoked) {
    firewall.triggerKillSwitch(state.reason ? { reason: state.reason } : {});
    teach.haltAllExecutions();
  }
  for (const sessionId of state.revokedSessions) {
    firewall.triggerKillSwitch(state.reason ? { sessionId, reason: state.reason } : { sessionId });
    teach.haltAllExecutions(sessionId);
  }
};

export const subscribeKeystoneKillSwitchEvents = <E, E2 = never>(input: {
  readonly events: Stream.Stream<AgentControlEvent, E>;
  readonly teach: Pick<TeachKeystoneBridge, "haltAllExecutions">;
  readonly firewall: Pick<PolicyFirewall, "triggerKillSwitch" | "resetKillSwitch">;
  readonly onState?: ((state: PolicyKillSwitchState) => Effect.Effect<void, E2>) | undefined;
}): Effect.Effect<void, E> =>
  input.events.pipe(
    Stream.runForEach((event) => {
      if (event._tag !== "KeystoneKillSwitch") return Effect.void;
      applyKeystoneKillSwitchEvent({
        state: event.state,
        teach: input.teach,
        firewall: input.firewall,
      });
      return input.onState ? input.onState(event.state).pipe(Effect.ignore) : Effect.void;
    }),
  );

const registerKeystoneArea = Layer.effectDiscard(
  Effect.gen(function* () {
    const bridge = yield* WheelhouseAreaBridge;
    const link = yield* AgentLink;
    const maybeHooks = yield* Effect.serviceOption(SlpBrowserAgentHooks);
    const maybeStore = yield* Effect.serviceOption(SlpBrowserStore);
    const maybeDatabase = yield* Effect.serviceOption(SlpBrowserDatabase);
    const host = yield* BrowserHostPort;

    const envBaseUrl = yield* Config.option(Config.String("KEYSTONE_BASE_URL")).pipe(
      Effect.orElseSucceed(() => Option.none<string>()),
    );
    const agentSettings = Option.isSome(maybeStore)
      ? yield* maybeStore.value.getAgentContextSettings().pipe(
          Effect.orElseSucceed(() => ({
            vaultPath: null,
            keystoneMcpUrl: null,
            defaultPanelProvider: null,
            defaultPanelModel: null,
          })),
        )
      : {
          vaultPath: null,
          keystoneMcpUrl: null,
          defaultPanelProvider: null,
          defaultPanelModel: null,
        };

    // Unify all durable policy, kill-switch, and receipt state in wheelhouse-keystone.sqlite
    // via server HTTP authority (AgentLink) instead of local SlpBrowserDatabase (`browser.sqlite`).
    const client = new KeystoneClient({
      ...(Option.isSome(envBaseUrl) ? { baseUrl: envBaseUrl.value } : {}),
      ...(agentSettings.keystoneMcpUrl !== null ? { mcpUrl: agentSettings.keystoneMcpUrl } : {}),
    });
    const firewall = new PolicyFirewall();

    let desktopCutoverDone = Option.isNone(maybeDatabase);
    const ensureDesktopCutover = (method: string): Effect.Effect<void, AreaHandlerError> => {
      if (desktopCutoverDone || Option.isNone(maybeDatabase)) return Effect.void;
      return migrateLegacyDesktopKeystoneToServer({
        db: maybeDatabase.value.connection,
        postToServer: (route, payload) => link.post(route, payload),
        firewall,
      }).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            desktopCutoverDone = true;
          }),
        ),
        Effect.asVoid,
        Effect.mapError(areaError(method)),
      );
    };

    // Attempt startup cutover immediately; if server isn't reachable yet, every agent/policy action
    // re-runs ensureDesktopCutover and fails closed until legacy revocations/deny rules transfer.
    yield* ensureDesktopCutover("startupCutover").pipe(Effect.ignore);

    const appendToServer = (input: {
      readonly sessionId?: string | null;
      readonly agentId: string;
      readonly origin: string;
      readonly action: PolicyEvaluationRequest["action"];
      readonly toolName: string;
      readonly decision: PolicyEvaluationResult["decision"];
      readonly reason: string;
      readonly args?: Readonly<Record<string, unknown>>;
      readonly ok: boolean;
      readonly error?: string | null;
    }) =>
      link.post(`${KEYSTONE_HTTP_PREFIX}/receipts`, input).pipe(
        Effect.map((res) => res as ActionReceipt),
        Effect.tap((receipt) =>
          bridge.emit(KEYSTONE_AREA, "receiptAppended", receipt).pipe(Effect.ignore),
        ),
        Effect.mapError(areaError("receipts")),
      );

    const serverAuthorityReceipts = {
      append: () => {
        throw new Error("Keystone receipt writes must flow through server authority.");
      },
    } as unknown as ActionReceiptStore;

    const authority: TeachPolicyAuthority = {
      evaluatePolicy: (request: PolicyEvaluationRequest) =>
        ensureDesktopCutover("evaluatePolicy").pipe(
          Effect.andThen(link.post(`${KEYSTONE_HTTP_PREFIX}/evaluate`, request)),
          Effect.map(
            (res) =>
              (res as { readonly result: PolicyEvaluationResult; readonly receipt: ActionReceipt })
                .result,
          ),
          Effect.mapError(areaError("evaluatePolicy")),
        ),
      enqueueApproval: (input) =>
        ensureDesktopCutover("enqueueApproval").pipe(
          Effect.andThen(link.post(`${KEYSTONE_HTTP_PREFIX}/approvals/enqueue`, input)),
          Effect.map((res) => res as PendingApprovalPrompt),
          Effect.tap((prompt) =>
            bridge.emit(KEYSTONE_AREA, "approvalRequested", prompt).pipe(Effect.ignore),
          ),
          Effect.mapError(areaError("enqueueApproval")),
        ),
      isKillSwitchActive: (sessionId?: string) =>
        ensureDesktopCutover("killSwitch").pipe(
          Effect.andThen(link.get(`${KEYSTONE_HTTP_PREFIX}/kill-switch`)),
          Effect.map((res) => {
            const state = res as PolicyKillSwitchState;
            return (
              state.globalRevoked ||
              (sessionId !== undefined && state.revokedSessions.includes(sessionId))
            );
          }),
          Effect.orElseSucceed(() => true),
        ),
      appendReceipt: (input) => appendToServer(input).pipe(Effect.asVoid),
    };

    const teach = new TeachKeystoneBridge({
      host,
      firewall,
      receipts: serverAuthorityReceipts,
      client,
      authority,
    });

    const runKillSwitchCheck = Effect.runPromiseWith(yield* Effect.context<never>());
    client.setLiveKillSwitchChecker(async (sessionId?: string) => {
      const localKs = firewall.getKillSwitchState();
      if (
        localKs.globalRevoked ||
        (sessionId !== undefined && localKs.revokedSessions.includes(sessionId))
      ) {
        return true;
      }
      return await runKillSwitchCheck(
        authority.isKillSwitchActive?.(sessionId) ?? Effect.succeed(false),
      );
    });

    yield* subscribeKeystoneKillSwitchEvents({
      events: link.events,
      teach,
      firewall,
      onState: (state) =>
        bridge
          .emit(KEYSTONE_AREA, "statusChanged", {
            cloud: client.getConfig(),
            killSwitch: state,
          })
          .pipe(Effect.ignore),
    }).pipe(Effect.retry(Schedule.spaced("1 second")), Effect.forkScoped);

    const fetchServerStatus = () =>
      ensureDesktopCutover("status").pipe(
        Effect.andThen(link.get(`${KEYSTONE_HTTP_PREFIX}/status`)),
        Effect.map((raw) => raw as PolicyStatusSnapshot),
        Effect.mapError(areaError("status")),
      );

    const emitStatus = () =>
      link.get(`${KEYSTONE_HTTP_PREFIX}/kill-switch`).pipe(
        Effect.flatMap((ks) =>
          bridge.emit(KEYSTONE_AREA, "statusChanged", {
            cloud: client.getConfig(),
            killSwitch: ks as PolicyKillSwitchState,
          }),
        ),
        Effect.ignore,
      );

    yield* bridge.register(KEYSTONE_AREA, {
      getStatus: () =>
        fetchServerStatus().pipe(
          Effect.map((policy) => ({
            cloud: client.getConfig(),
            policy,
            activeTeach: teach.getActiveSession(),
          })),
        ),
      setExecutionTarget: (input) =>
        Effect.sync(() => client.setExecutionTarget(input.target)).pipe(
          Effect.tap(() => emitStatus()),
        ),
      setCloudConfig: (input) =>
        Effect.sync(() => client.updateEndpoints(input)).pipe(Effect.tap(() => emitStatus())),
      pairCloud: (input) =>
        Effect.tryPromise({
          try: () => client.pair(input.endpoint, input.token, input.label),
          catch: areaError("pairCloud"),
        }).pipe(Effect.tap(() => emitStatus())),
      evaluatePolicy: (input) =>
        ensureDesktopCutover("evaluatePolicy").pipe(
          Effect.andThen(link.post(`${KEYSTONE_HTTP_PREFIX}/evaluate`, input)),
          Effect.map(
            (res) =>
              res as { readonly result: PolicyEvaluationResult; readonly receipt: ActionReceipt },
          ),
          Effect.tap(({ receipt }) =>
            bridge.emit(KEYSTONE_AREA, "receiptAppended", receipt).pipe(Effect.ignore),
          ),
          Effect.map(({ result }) => result),
          Effect.mapError(areaError("evaluatePolicy")),
        ),
      setOriginRule: (input) =>
        ensureDesktopCutover("setOriginRule").pipe(
          Effect.andThen(
            link.post(`${KEYSTONE_HTTP_PREFIX}/rules`, {
              originPattern: input.originPattern,
              action: input.action,
              mode: input.mode,
              reason:
                input.reason?.trim() ||
                `Policy rule sets ${input.action} on ${input.originPattern} to ${input.mode}.`,
            }),
          ),
          Effect.map((res) => res as PolicyRule),
          Effect.tap(() => emitStatus()),
          Effect.mapError(areaError("setOriginRule")),
        ),
      triggerKillSwitch: Effect.fn("keystone.triggerKillSwitch")(function* (input) {
        teach.haltAllExecutions(input.sessionId);
        firewall.triggerKillSwitch(input);
        yield* ensureDesktopCutover("triggerKillSwitch").pipe(Effect.ignore);
        const committed = yield* link.post(`${KEYSTONE_HTTP_PREFIX}/kill-switch`, input).pipe(
          Effect.map((res) => res as PolicyKillSwitchState),
          Effect.mapError(areaError("triggerKillSwitch")),
        );
        if (Option.isSome(maybeHooks)) {
          yield* maybeHooks.value.stopAllAgents().pipe(Effect.ignore);
        }
        yield* emitStatus();
        return committed;
      }),
      resetKillSwitch: Effect.fn("keystone.resetKillSwitch")(function* (input) {
        yield* ensureDesktopCutover("resetKillSwitch");
        const committed = yield* link.post(`${KEYSTONE_HTTP_PREFIX}/kill-switch/reset`, input).pipe(
          Effect.map((res) => res as PolicyKillSwitchState),
          Effect.mapError(areaError("resetKillSwitch")),
        );
        firewall.resetKillSwitch(input);
        yield* emitStatus();
        return committed;
      }),
      resolveApproval: (input) =>
        ensureDesktopCutover("resolveApproval").pipe(
          Effect.andThen(link.post(`${KEYSTONE_HTTP_PREFIX}/approvals/resolve`, input)),
          Effect.map(
            (res) =>
              res as {
                readonly ok: boolean;
                readonly approvalToken?: string | null;
                readonly receipt?: ActionReceipt | null;
              },
          ),
          Effect.tap((outcome) =>
            outcome.receipt
              ? bridge.emit(KEYSTONE_AREA, "receiptAppended", outcome.receipt).pipe(Effect.ignore)
              : Effect.void,
          ),
          Effect.tap(() => emitStatus()),
          Effect.map(({ ok, approvalToken }) => ({
            ok,
            approvalToken: approvalToken ?? null,
          })),
          Effect.mapError(areaError("resolveApproval")),
        ),
      listReceipts: (input) =>
        ensureDesktopCutover("listReceipts").pipe(
          Effect.andThen(
            link.get(
              input.limit !== undefined
                ? `${KEYSTONE_HTTP_PREFIX}/receipts?limit=${encodeURIComponent(String(input.limit))}`
                : `${KEYSTONE_HTTP_PREFIX}/receipts`,
            ),
          ),
          Effect.map(
            (res) =>
              res as {
                readonly receipts: ReadonlyArray<ActionReceipt>;
                readonly verification: ReceiptChainVerification;
              },
          ),
          Effect.mapError(areaError("listReceipts")),
        ),
      verifyReceipts: () =>
        ensureDesktopCutover("verifyReceipts").pipe(
          Effect.andThen(link.get(`${KEYSTONE_HTTP_PREFIX}/receipts/verify`)),
          Effect.map((res) => res as ReceiptChainVerification),
          Effect.mapError(areaError("verifyReceipts")),
        ),
      startTeach: (input) =>
        ensureDesktopCutover("startTeach").pipe(
          Effect.andThen(
            teach.startRecording(input).pipe(Effect.mapError(areaError("startTeach"))),
          ),
          Effect.tap((session) =>
            bridge
              .emit(KEYSTONE_AREA, "teachUpdated", {
                recordingId: session.recordingId,
                state: "recording",
                eventCount: session.eventCount,
              })
              .pipe(Effect.ignore),
          ),
        ),
      finishTeach: (input) =>
        ensureDesktopCutover("finishTeach").pipe(
          Effect.andThen(
            teach
              .finishRecording(input.recordingId)
              .pipe(Effect.mapError(areaError("finishTeach"))),
          ),
          Effect.tap((finished) =>
            link
              .post(`${KEYSTONE_HTTP_PREFIX}/taught-tools`, {
                origin: finished.bundle.origin,
                script: finished.script,
              })
              .pipe(Effect.ignore),
          ),
          Effect.tap((finished) =>
            bridge
              .emit(KEYSTONE_AREA, "teachUpdated", {
                recordingId: finished.bundle.recordingId,
                state: "compiled",
                eventCount: finished.bundle.events.length,
              })
              .pipe(Effect.ignore),
          ),
        ),
      runTaughtTool: (input) =>
        ensureDesktopCutover("runTaughtTool").pipe(Effect.andThen(teach.runTaughtTool(input))),
    });
  }),
);

export const layer = registerKeystoneArea.pipe(Layer.provideMerge(ElectronBrowserHostLive));
