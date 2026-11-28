import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  APPROVAL_HOUR_MS,
  ApprovalAnswer,
  ApprovalGrant,
  ApprovalRequest,
  ApprovalSettings,
  StepRecord,
  UndoCapture,
  decideApproval,
  DEFAULT_APPROVAL_SETTINGS,
  isAnswerPermitted,
  migrateApprovalSettings,
  offeredWindowsFor,
  type ActionDecision,
  type AgentAction,
  type PersonaId,
  type AgentApprovalRequestId,
  type ApprovalContext,
  type ApprovalGrantId,
  type ApprovalWindow,
  type ListApprovalsResult,
  type PeopleRecipientKind,
  type StartModeInput,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { areaDatabasePath, openAreaSql, type AreaMigration } from "../areaDatabase.ts";
import { personaById, personaForThread } from "../fabric/personaLookup.ts";
import { narrowDecision } from "../fabric/personaPolicy.ts";

const iso = (milliseconds: number) => DateTime.formatIso(DateTime.makeUnsafe(milliseconds));
const id = () => SecureRandom.uuidV4Unsafe().replaceAll("-", "");

export const ACTIONS_MIGRATIONS: ReadonlyArray<AreaMigration> = [
  {
    version: 1,
    sql: `CREATE TABLE approval_grants (
      id TEXT PRIMARY KEY, effect TEXT NOT NULL, payload TEXT NOT NULL, revoked_at TEXT
    )`,
  },
  {
    version: 1,
    sql: `CREATE TABLE approval_requests (
      id TEXT PRIMARY KEY, payload TEXT NOT NULL, status TEXT NOT NULL, answer TEXT
    )`,
  },
  {
    version: 1,
    sql: `CREATE TABLE approval_settings (key TEXT PRIMARY KEY, payload TEXT NOT NULL)`,
  },
  {
    version: 1,
    sql: `CREATE TABLE decision_audit (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL, action_id TEXT NOT NULL, request_id TEXT,
      agent TEXT NOT NULL, tool_name TEXT NOT NULL, operation TEXT NOT NULL,
      risk TEXT NOT NULL, verdict TEXT NOT NULL, reason TEXT NOT NULL, grant_id TEXT
    )`,
  },
  { version: 1, sql: "CREATE INDEX decision_audit_at ON decision_audit(sequence DESC)" },
  {
    version: 2,
    sql: "CREATE TABLE step_records (step_id TEXT PRIMARY KEY, run_id TEXT, payload TEXT NOT NULL)",
  },
  { version: 2, sql: "CREATE INDEX step_records_run ON step_records(run_id)" },
  {
    version: 2,
    sql: "CREATE TABLE undo_snapshots (step_id TEXT PRIMARY KEY, payload TEXT NOT NULL)",
  },
  {
    version: 2,
    sql: "CREATE TABLE approval_meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL)",
  },
];

export interface DecisionAuditEntry {
  readonly sequence: number;
  readonly at: string;
  readonly actionId: string;
  readonly requestId: string | null;
  readonly agent: string;
  readonly toolName: string;
  readonly operation: string;
  readonly risk: AgentAction["risk"];
  readonly verdict: ActionDecision["verdict"];
  readonly reason: ActionDecision["reason"];
  readonly grantId: ApprovalGrantId | null;
}

export type ApprovalLedgerEvent =
  | { readonly _tag: "Requested"; readonly request: ApprovalRequest }
  | { readonly _tag: "Settled"; readonly requestId: AgentApprovalRequestId }
  | { readonly _tag: "GrantsChanged"; readonly revision: number };

export class ApprovalLedgerError extends Schema.TaggedError<
  ApprovalLedgerError,
  { readonly brand: unique symbol }
>()("ApprovalLedgerError", { message: Schema.String }) {}

export interface ApprovalWait {
  readonly request: ApprovalRequest;
  readonly decision: Effect.Effect<ActionDecision, ApprovalLedgerError>;
}

export class ApprovalLedger extends Context.Service<
  ApprovalLedger,
  {
    readonly decide: (
      action: AgentAction,
      context: Omit<ApprovalContext, "grants" | "settings">,
    ) => ActionDecision;
    readonly list: Effect.Effect<ListApprovalsResult>;
    readonly put: (grant: ApprovalGrant) => Effect.Effect<void, ApprovalLedgerError>;
    readonly requestApproval: (
      action: AgentAction,
      recipient: PeopleRecipientKind | null,
      timeout: Duration.Duration,
      personaId?: PersonaId | null,
      confirm?: boolean,
    ) => Effect.Effect<ApprovalWait, ApprovalLedgerError>;
    readonly answer: (answer: ApprovalAnswer) => Effect.Effect<void, ApprovalLedgerError>;
    readonly startMode: (
      input: StartModeInput,
    ) => Effect.Effect<ApprovalGrant, ApprovalLedgerError>;
    readonly revoke: (grantId: ApprovalGrantId) => Effect.Effect<void, ApprovalLedgerError>;
    readonly endAllWindows: Effect.Effect<void, ApprovalLedgerError>;
    readonly stopAll: Effect.Effect<void, ApprovalLedgerError>;
    readonly updateSettings: (
      settings: ApprovalSettings,
    ) => Effect.Effect<void, ApprovalLedgerError>;
    readonly recordDecision: (
      action: AgentAction,
      decision: ActionDecision,
      requestId?: AgentApprovalRequestId | null,
    ) => Effect.Effect<void, ApprovalLedgerError>;
    readonly decisionAudit: (
      limit?: number,
    ) => Effect.Effect<ReadonlyArray<DecisionAuditEntry>, ApprovalLedgerError>;
    readonly putStep: (step: StepRecord) => Effect.Effect<void, ApprovalLedgerError>;
    readonly step: (
      stepId: StepRecord["action"]["stepId"],
    ) => Effect.Effect<StepRecord | null, ApprovalLedgerError>;
    readonly putUndo: (
      capture: UndoCapture,
      stepId: StepRecord["action"]["stepId"],
    ) => Effect.Effect<void, ApprovalLedgerError>;
    readonly undo: (
      stepId: StepRecord["action"]["stepId"],
    ) => Effect.Effect<UndoCapture | null, ApprovalLedgerError>;
    readonly events: Stream.Stream<ApprovalLedgerEvent>;
  }
>()("t3/fork/actions/ApprovalLedger") {}

/**
 * The persona an action runs under: the one the caller named, else the one its agent key
 * carries (`persona:<id>`, or a thread that `agent_spawn`, `sheet_run` or `compete` started).
 */
const personaFor = (action: AgentAction, personaId: PersonaId | null) => {
  if (personaId !== null) return personaById(personaId);
  if (action.agent.startsWith("persona:"))
    return personaById(action.agent.slice("persona:".length));
  if (action.agent.startsWith("thread:"))
    return personaForThread(action.agent.slice("thread:".length));
  return undefined;
};

/** The ledger's decision, then the persona's policy on top; never looser than the ledger alone. */
const decideWithPersona = (
  action: AgentAction,
  context: Parameters<typeof decideApproval>[1],
): ActionDecision => {
  const persona = personaFor(action, context.personaId);
  const base = decideApproval(action, { ...context, personaId: persona?.id ?? context.personaId });
  return persona === undefined ? base : narrowDecision(persona, action, base);
};

const decodeJson = <S extends Schema.Top>(schema: S, input: string) =>
  Schema.decodeEffect(Schema.fromJsonString(schema))(input).pipe(
    Effect.mapError(() => makeError("The approval store contains an invalid record.")),
  );
const encodeJson = <S extends Schema.Top>(schema: S, input: S["Type"]) =>
  Schema.encodeEffect(Schema.fromJsonString(schema))(input).pipe(
    Effect.mapError(() => makeError("The approval record could not be encoded.")),
  );

const makeError = (message: string) => new ApprovalLedgerError({ message });

const decodeStoredJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeSettings = Schema.decodeUnknownEffect(ApprovalSettings);

/** Stored settings, migrated to the current schema first (`migrateApprovalSettings`). */
const decodeStoredSettings = (payload: string) =>
  decodeStoredJson(payload).pipe(
    Effect.flatMap((stored) => decodeSettings(migrateApprovalSettings(stored))),
  );

export const make = Effect.fn("ApprovalLedger.make")(function* (sql: SqlClient.SqlClient) {
  const grantRows = yield* sql<{ payload: string }>`SELECT payload FROM approval_grants`;
  let grants = yield* Effect.forEach(grantRows, (row) => decodeJson(ApprovalGrant, row.payload));
  const requestRows = yield* sql<{ payload: string; status: string }>`
      SELECT payload, status FROM approval_requests WHERE status = 'pending'
    `;
  let pending = yield* Effect.forEach(requestRows, (row) =>
    decodeJson(ApprovalRequest, row.payload),
  );
  const settingsRows = yield* sql<{ payload: string }>`
      SELECT payload FROM approval_settings WHERE key = 'current'
    `;
  let settings =
    settingsRows[0] === undefined
      ? DEFAULT_APPROVAL_SETTINGS
      : yield* decodeStoredSettings(settingsRows[0].payload).pipe(
          Effect.mapError(() => makeError("The approval store contains an invalid record.")),
        );
  const revisionRows = yield* sql<{ value: number }>`
      SELECT value FROM approval_meta WHERE key = 'revision'
    `;
  let revision = Number(revisionRows[0]?.value ?? 0);
  const waiters = new Map<AgentApprovalRequestId, Deferred.Deferred<ActionDecision>>();
  const pubsub = yield* PubSub.unbounded<ApprovalLedgerEvent>();

  for (const request of pending) {
    yield* sql`
        UPDATE approval_requests SET status = 'interrupted' WHERE id = ${request.id}
      `;
  }
  pending = [];

  const publish = (event: ApprovalLedgerEvent) => PubSub.publish(pubsub, event).pipe(Effect.asVoid);
  const refresh = Effect.suspend(() => {
    revision += 1;
    return Effect.all(
      [
        sql`
            INSERT INTO approval_meta (key, value) VALUES ('revision', ${revision})
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
          `,
        publish({ _tag: "GrantsChanged", revision }),
      ],
      { discard: true },
    ).pipe(Effect.mapError(() => makeError("The approval change could not be published.")));
  });
  const writeGrant = (grant: ApprovalGrant) =>
    encodeJson(ApprovalGrant, grant).pipe(
      Effect.flatMap(
        (payload) => sql`
          INSERT INTO approval_grants (id, effect, payload, revoked_at)
          VALUES (${grant.id}, ${grant.effect}, ${payload}, ${grant.revokedAt})
          ON CONFLICT(id) DO UPDATE SET
            effect = excluded.effect, payload = excluded.payload, revoked_at = excluded.revoked_at
        `,
      ),
    );

  const put: ApprovalLedger["Service"]["put"] = (grant) =>
    writeGrant(grant).pipe(
      Effect.mapError(() => makeError("The approval grant could not be saved.")),
      Effect.tap(() =>
        Effect.sync(() => {
          grants = [...grants.filter((item) => item.id !== grant.id), grant];
        }),
      ),
      Effect.andThen(refresh),
    );

  const recordDecision: ApprovalLedger["Service"]["recordDecision"] = (
    action,
    decision,
    requestId = null,
  ) =>
    Clock.currentTimeMillis.pipe(
      Effect.flatMap(
        (now) =>
          sql`
            INSERT INTO decision_audit (
              at, action_id, request_id, agent, tool_name, operation, risk, verdict, reason, grant_id
            ) VALUES (
              ${iso(now)}, ${action.stepId}, ${requestId}, ${action.agent}, ${action.toolName},
              ${action.operation}, ${action.risk}, ${decision.verdict}, ${decision.reason}, ${decision.grantId}
            )
          `,
      ),
      Effect.asVoid,
      Effect.mapError(() => makeError("The approval decision could not be recorded.")),
    );

  const answer: ApprovalLedger["Service"]["answer"] = Effect.fn("ApprovalLedger.answer")(function* (
    input: ApprovalAnswer,
  ) {
    const current = pending.find((request) => request.id === input.requestId);
    if (current === undefined)
      return yield* makeError("That approval request is no longer waiting.");
    const now = yield* Clock.currentTimeMillis;
    if (Date.parse(current.expiresAt) <= now) {
      return yield* makeError("That approval request expired.");
    }
    if (
      !isAnswerPermitted(
        current.action.risk,
        input,
        current.confirm === true,
        current.recipient,
        current.action.askEachTime === true,
      )
    ) {
      return yield* makeError("This action can only be approved once.");
    }
    let grantId: ApprovalGrantId | null = null;
    if (input.verdict === "approve" && input.window !== "once") {
      const window: ApprovalWindow =
        input.window === "always"
          ? { _tag: "Always" }
          : input.window === "run"
            ? current.action.runId === null
              ? { _tag: "Always" }
              : { _tag: "Run", runId: current.action.runId }
            : input.window === "hour"
              ? { _tag: "Hour", until: iso(now + APPROVAL_HOUR_MS) }
              : (() => {
                  const midnight = DateTime.toDate(DateTime.makeUnsafe(now));
                  midnight.setHours(24, 0, 0, 0);
                  return { _tag: "Day", until: iso(midnight.getTime()) };
                })();
      const origin =
        current.action.target._tag === "Tab" || current.action.target._tag === "SiteTool"
          ? current.action.target.origin
          : null;
      const grant: ApprovalGrant = {
        id: id() as ApprovalGrantId,
        effect: "allow",
        agent:
          input.agentScope === "all-agents"
            ? { _tag: "AllAgents" }
            : { _tag: "Agent", agent: current.action.agent },
        site:
          input.siteScope === "all-sites" || origin === null
            ? { _tag: "AllSites" }
            : { _tag: "Sites", origins: [origin] },
        coverage: {
          _tag: "Action",
          toolName: current.action.toolName,
          operation: current.action.operation,
        },
        window,
        createdAt: iso(now),
        createdOn: input.answeredOn,
        revokedAt: null,
      };
      yield* put(grant);
      grantId = grant.id;
    }
    const encodedAnswer = yield* encodeJson(ApprovalAnswer, input);
    yield* sql`
          UPDATE approval_requests SET status = ${input.verdict}, answer = ${encodedAnswer}
          WHERE id = ${input.requestId}
        `.pipe(Effect.mapError(() => makeError("The approval answer could not be saved.")));
    pending = pending.filter((request) => request.id !== input.requestId);
    const decision: ActionDecision =
      input.verdict === "approve"
        ? { verdict: "allow", reason: "answered-by-human", grantId }
        : { verdict: "refuse", reason: "stopped", grantId: null };
    yield* recordDecision(current.action, decision, current.id);
    const waiter = waiters.get(input.requestId);
    waiters.delete(input.requestId);
    if (waiter !== undefined) Deferred.doneUnsafe(waiter, Effect.succeed(decision));
    yield* publish({ _tag: "Settled", requestId: input.requestId });
    if (grantId !== null) yield* reconcilePending();
  });

  const revoke: ApprovalLedger["Service"]["revoke"] = Effect.fn("ApprovalLedger.revoke")(function* (
    grantId: ApprovalGrantId,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const current = grants.find((grant) => grant.id === grantId);
    if (current === undefined) return;
    yield* put({ ...current, revokedAt: iso(now) });
  });

  /**
   * Windows end in memory first, so no decision after this point is covered even if the
   * write below fails; the failure still reaches the caller (Stop then reports incomplete).
   */
  const endAllWindows = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const next = grants.map((grant) =>
      grant.revokedAt === null ? { ...grant, revokedAt: iso(now) } : grant,
    );
    grants = next;
    yield* refresh;
    yield* sql
      .withTransaction(Effect.forEach(next, writeGrant, { discard: true }))
      .pipe(Effect.mapError(() => makeError("The approval windows could not be ended.")));
  });

  /** Settles every waiter and clears the asks before any write, then records the refusals. */
  const stopAll = Effect.gen(function* () {
    const stopped = pending;
    pending = [];
    const refused: ActionDecision = { verdict: "refuse", reason: "stopped", grantId: null };
    for (const request of stopped) {
      const waiter = waiters.get(request.id);
      if (waiter !== undefined) Deferred.doneUnsafe(waiter, Effect.succeed(refused));
    }
    waiters.clear();
    yield* Effect.forEach(
      stopped,
      (request) => publish({ _tag: "Settled", requestId: request.id }),
      {
        discard: true,
      },
    );
    yield* endAllWindows;
    yield* Effect.forEach(
      stopped,
      (request) => recordDecision(request.action, refused, request.id),
      { discard: true },
    );
    yield* sql`
        UPDATE approval_requests SET status = 'denied' WHERE status = 'pending'
      `.pipe(Effect.mapError(() => makeError("Pending approvals could not be stopped.")));
  });

  const reconcilePending = Effect.fn("ApprovalLedger.reconcilePending")(function* () {
    const now = yield* Clock.currentTimeMillis;
    for (const request of pending) {
      const decision = decideWithPersona(request.action, {
        nowMs: now,
        personaId: request.personaId ?? null,
        recipient: request.recipient,
        grants,
        settings,
      });
      if (decision.verdict !== "allow") continue;
      yield* recordDecision(request.action, decision, request.id);
      yield* sql`UPDATE approval_requests SET status = 'approved' WHERE id = ${request.id}`.pipe(
        Effect.mapError(() => makeError("The covered approval could not be released.")),
      );
      pending = pending.filter((candidate) => candidate.id !== request.id);
      const waiter = waiters.get(request.id);
      waiters.delete(request.id);
      if (waiter !== undefined) {
        yield* Effect.sync(() => Deferred.doneUnsafe(waiter, Effect.succeed(decision)));
      }
      yield* publish({ _tag: "Settled", requestId: request.id });
    }
  });

  return ApprovalLedger.of({
    decide: (action, context) => decideWithPersona(action, { ...context, grants, settings }),
    list: Clock.currentTimeMillis.pipe(
      Effect.map((now) => ({
        grants,
        pending: pending.filter((request) => Date.parse(request.expiresAt) > now),
        settings,
      })),
    ),
    put,
    requestApproval: Effect.fn("ApprovalLedger.requestApproval")(function* (
      action: AgentAction,
      recipient: PeopleRecipientKind | null,
      timeout: Duration.Duration,
      personaId: PersonaId | null = null,
      confirm = false,
    ) {
      const now = yield* Clock.currentTimeMillis;
      const expiresAt = now + Duration.toMillis(timeout);
      const request: ApprovalRequest = {
        id: id() as AgentApprovalRequestId,
        action,
        recipient,
        personaId,
        ...(confirm ? { confirm: true } : {}),
        offeredWindows:
          confirm || action.askEachTime === true ? [] : offeredWindowsFor(action.risk, recipient),
        requestedAt: iso(now),
        expiresAt: iso(expiresAt),
      };
      const encodedRequest = yield* encodeJson(ApprovalRequest, request);
      yield* sql`
            INSERT INTO approval_requests (id, payload, status, answer)
            VALUES (${request.id}, ${encodedRequest}, 'pending', NULL)
          `.pipe(Effect.mapError(() => makeError("The approval request could not be saved.")));
      const waiter = Deferred.makeUnsafe<ActionDecision>();
      waiters.set(request.id, waiter);
      pending = [...pending, request];
      yield* publish({ _tag: "Requested", request });
      const decision = Deferred.await(waiter).pipe(
        Effect.timeoutOrElse({
          duration: timeout,
          orElse: Effect.fn("ApprovalLedger.expire")(function* () {
            const stillPending = pending.some((candidate) => candidate.id === request.id);
            if (!stillPending) return yield* Deferred.await(waiter);
            pending = pending.filter((candidate) => candidate.id !== request.id);
            waiters.delete(request.id);
            yield* sql`
                    UPDATE approval_requests SET status = 'expired' WHERE id = ${request.id}
                  `.pipe(
              Effect.mapError(() => makeError("The approval timeout could not be saved.")),
            );
            const expired: ActionDecision = {
              verdict: "refuse",
              reason: "stopped",
              grantId: null,
            };
            yield* recordDecision(action, expired, request.id);
            yield* publish({ _tag: "Settled", requestId: request.id });
            return expired;
          }),
        }),
      );
      return { request, decision };
    }),
    answer,
    startMode: Effect.fn("ApprovalLedger.startMode")(function* (input: StartModeInput) {
      const now = yield* Clock.currentTimeMillis;
      const grant: ApprovalGrant = {
        id: id() as ApprovalGrantId,
        effect: "allow",
        agent: input.agent,
        site: input.site,
        coverage: { _tag: "Mode", mode: input.mode },
        window: input.window,
        createdAt: iso(now),
        createdOn: "browser",
        revokedAt: null,
      };
      yield* put(grant);
      yield* reconcilePending();
      return grant;
    }),
    revoke,
    endAllWindows,
    stopAll,
    updateSettings: Effect.fn("ApprovalLedger.updateSettings")(function* (next: ApprovalSettings) {
      const encodedSettings = yield* encodeJson(ApprovalSettings, next);
      yield* sql`
            INSERT INTO approval_settings (key, payload) VALUES ('current', ${encodedSettings})
            ON CONFLICT(key) DO UPDATE SET payload = excluded.payload
          `.pipe(Effect.mapError(() => makeError("Approval settings could not be saved.")));
      settings = next;
      yield* refresh;
      yield* reconcilePending();
    }),
    recordDecision,
    decisionAudit: Effect.fn("ApprovalLedger.decisionAudit")((limit = 200) =>
      sql<{
        sequence: number;
        at: string;
        action_id: string;
        request_id: string | null;
        agent: string;
        tool_name: string;
        operation: string;
        risk: AgentAction["risk"];
        verdict: ActionDecision["verdict"];
        reason: ActionDecision["reason"];
        grant_id: ApprovalGrantId | null;
      }>`
          SELECT * FROM decision_audit ORDER BY sequence DESC LIMIT ${Math.min(Math.max(limit, 1), 1000)}
        `.pipe(
        Effect.map((rows) =>
          rows.map((row) => ({
            sequence: row.sequence,
            at: row.at,
            actionId: row.action_id,
            requestId: row.request_id,
            agent: row.agent,
            toolName: row.tool_name,
            operation: row.operation,
            risk: row.risk,
            verdict: row.verdict,
            reason: row.reason,
            grantId: row.grant_id,
          })),
        ),
        Effect.mapError(() => makeError("The approval audit could not be read.")),
      ),
    ),
    putStep: Effect.fn("ApprovalLedger.putStep")(function* (step: StepRecord) {
      const payload = yield* encodeJson(StepRecord, step);
      yield* sql`
          INSERT INTO step_records (step_id, run_id, payload)
          VALUES (${step.action.stepId}, ${step.action.runId}, ${payload})
          ON CONFLICT(step_id) DO UPDATE SET payload = excluded.payload
        `.pipe(Effect.mapError(() => makeError("The action step could not be recorded.")));
    }),
    step: Effect.fn("ApprovalLedger.step")((stepId: AgentAction["stepId"]) =>
      sql<{ payload: string }>`SELECT payload FROM step_records WHERE step_id = ${stepId}`.pipe(
        Effect.flatMap((rows) =>
          rows[0] === undefined ? Effect.succeed(null) : decodeJson(StepRecord, rows[0].payload),
        ),
        Effect.mapError(() => makeError("The action step could not be read.")),
      ),
    ),
    putUndo: Effect.fn("ApprovalLedger.putUndo")(function* (
      capture: UndoCapture,
      stepId: AgentAction["stepId"],
    ) {
      const payload = yield* encodeJson(UndoCapture, capture);
      yield* sql`
          INSERT INTO undo_snapshots (step_id, payload) VALUES (${stepId}, ${payload})
          ON CONFLICT(step_id) DO UPDATE SET payload = excluded.payload
        `.pipe(Effect.mapError(() => makeError("The undo snapshot could not be recorded.")));
    }),
    undo: Effect.fn("ApprovalLedger.undo")((stepId: AgentAction["stepId"]) =>
      sql<{ payload: string }>`SELECT payload FROM undo_snapshots WHERE step_id = ${stepId}`.pipe(
        Effect.flatMap((rows) =>
          rows[0] === undefined ? Effect.succeed(null) : decodeJson(UndoCapture, rows[0].payload),
        ),
        Effect.mapError(() => makeError("The undo snapshot could not be read.")),
      ),
    ),
    events: Stream.fromPubSub(pubsub),
  });
});

export const layerMemory = Layer.effect(
  ApprovalLedger,
  openAreaSql(":memory:", ACTIONS_MIGRATIONS).pipe(Effect.flatMap(make)),
).pipe(Layer.provide(NodeServices.layer));

export const layer = Layer.effect(
  ApprovalLedger,
  Effect.gen(function* () {
    const sql = yield* openAreaSql(
      yield* areaDatabasePath("approvals"),
      ACTIONS_MIGRATIONS,
      "approvals",
    );
    return yield* make(sql);
  }),
).pipe(Layer.provide(NodeServices.layer));
