// @effect-diagnostics globalDateInEffect:off - sync stamps wall-clock time.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type {
  SyncCursor,
  SyncOp,
  SyncPullRequest,
  SyncPullResult,
  SyncPushRequest,
  SyncPushResult,
  SyncRecordKind,
  SyncStatus,
  WheelhouseMachine,
} from "@t3tools/contracts";

import { HlcClock } from "./Hlc.ts";
import { SyncLog } from "./SyncLog.ts";
import type { SyncRecord, SyncTarget } from "./StoreSyncTarget.ts";

export class SyncTransportError extends Schema.TaggedError<SyncTransportError>()(
  "SyncTransportError",
  { operation: Schema.String, message: Schema.String },
) {}

/** The hub, as the desktop sees it: two POSTs over the peer link. */
export interface SyncTransport {
  readonly pull: (request: SyncPullRequest) => Effect.Effect<SyncPullResult, SyncTransportError>;
  readonly push: (request: SyncPushRequest) => Effect.Effect<SyncPushResult, SyncTransportError>;
}

const CURSOR_KEY = "pullCursor";
const PULL_LIMIT = 500;
const PUSH_LIMIT = 500;
const MAX_PAGES = 40;

export interface SyncEngineOptions {
  readonly machine: WheelhouseMachine;
  readonly log: SyncLog;
  readonly target: SyncTarget;
  readonly transport: SyncTransport;
  readonly now?: () => number;
}

/**
 * One machine's sync engine. Local edits append an op and apply
 * immediately; a pull replays the hub's winners and applies only the ones that beat what this
 * machine already knows, so two machines editing the same field converge on the later stamp
 * whichever order they pull in. Cookies, credentials and history never enter this path.
 */
export class SyncEngine {
  private readonly clock: HlcClock;
  private lastPulledAt: string | null = null;
  private lastPushedAt: string | null = null;

  private readonly options: SyncEngineOptions;

  constructor(options: SyncEngineOptions) {
    this.options = options;
    this.clock = new HlcClock(options.machine, options.now);
  }

  get machine(): WheelhouseMachine {
    return this.options.machine;
  }

  private applyRecord(kind: SyncRecordKind, recordId: string): Effect.Effect<void, never> {
    const state = this.options.log.recordState(kind, recordId);
    const record: SyncRecord = { kind, recordId, fields: state.fields, deleted: state.deleted };
    return this.options.target.applyRecord(record).pipe(Effect.ignore);
  }

  /** A local edit: stamp it, log it, apply it. The caller has already changed the store. */
  record(input: {
    readonly kind: SyncRecordKind;
    readonly recordId: string;
    readonly field: string | null;
    readonly value: SyncOp["value"];
    readonly deleted?: boolean;
  }): SyncOp {
    const op: SyncOp = {
      kind: input.kind,
      recordId: input.recordId as SyncOp["recordId"],
      field: input.field as SyncOp["field"],
      value: input.value,
      deleted: input.deleted ?? false,
      hlc: this.clock.tick(),
      machine: this.options.machine,
    };
    this.options.log.append(op);
    return op;
  }

  /** A local edit that also lands in the store through the target (used by tests and imports). */
  recordAndApply(input: {
    readonly kind: SyncRecordKind;
    readonly recordId: string;
    readonly field: string | null;
    readonly value: SyncOp["value"];
    readonly deleted?: boolean;
  }): Effect.Effect<SyncOp, never> {
    const op = this.record(input);
    return this.applyRecord(op.kind, op.recordId).pipe(Effect.as(op));
  }

  push(): Effect.Effect<{ readonly pushed: number }, SyncTransportError> {
    const self = this;
    const loop = Effect.fn("SyncEngine.pushPage")(function* (
      pushed: number,
      pages: number,
    ): Effect.fn.Return<{ readonly pushed: number }, SyncTransportError> {
      if (pages >= MAX_PAGES) return { pushed };
      const rows = self.options.log.unpushed(PUSH_LIMIT);
      if (rows.length === 0) return { pushed };
      const result = yield* self.options.transport.push({ ops: rows.map((row) => row.op) });
      self.options.log.markPushed(rows.map((row) => row.seq));
      self.lastPushedAt = new Date().toISOString();
      return yield* loop(pushed + result.accepted, pages + 1);
    });
    return loop(0, 0);
  }

  pull(): Effect.Effect<{ readonly applied: number }, SyncTransportError> {
    const self = this;
    const loop = Effect.fn("SyncEngine.pullPage")(function* (
      applied: number,
      pages: number,
    ): Effect.fn.Return<{ readonly applied: number }, SyncTransportError> {
      if (pages >= MAX_PAGES) return { applied };
      const since = self.options.log.getState(CURSOR_KEY) as SyncCursor | null;
      const result = yield* self.options.transport.pull({ since, limit: PULL_LIMIT });
      const dirty = new Map<string, { kind: SyncRecordKind; recordId: string }>();
      let accepted = 0;
      for (const op of result.ops) {
        self.clock.observe(op.hlc);
        if (!self.options.log.acceptRemote(op)) continue;
        accepted += 1;
        dirty.set(`${op.kind}\u0000${op.recordId}`, { kind: op.kind, recordId: op.recordId });
      }
      for (const record of dirty.values()) {
        yield* self.applyRecord(record.kind, record.recordId);
      }
      self.options.log.setState(CURSOR_KEY, result.cursor);
      self.lastPulledAt = new Date().toISOString();
      if (!result.more) return { applied: applied + accepted };
      return yield* loop(applied + accepted, pages + 1);
    });
    return loop(0, 0);
  }

  syncNow(): Effect.Effect<
    { readonly pushed: number; readonly applied: number },
    SyncTransportError
  > {
    const self = this;
    return Effect.gen(function* () {
      const pushed = yield* self.push();
      const pulled = yield* self.pull();
      return { pushed: pushed.pushed, applied: pulled.applied };
    }).pipe(Effect.withSpan("SyncEngine.syncNow"));
  }

  status(hubReachable: boolean): SyncStatus {
    return {
      machine: this.options.machine,
      hubReachable,
      lastPulledAt: this.lastPulledAt,
      lastPushedAt: this.lastPushedAt,
      pendingOps: this.options.log.pendingCount(),
      vaultLastPulledAt: null,
    };
  }
}
