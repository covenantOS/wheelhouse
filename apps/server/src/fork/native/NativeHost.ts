/**
 * The server side of the native wire: queues commands for the connected Windows desktop, matches
 * `/commands/result` posts to their waiters, and holds the lease book, the snapshot refs and the
 * human-input pause, so refusals happen before a command leaves the server. The desktop worker
 * repeats the checks because it is the authority on foreground and elevation.
 */
import {
  type NativeBounds,
  type NativeWindow,
  type NativeWindowRef,
  type ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import { AgentControl } from "../browser/agents/AgentControl.ts";
import { randomId } from "../secrets/support.ts";
import type { NativeActContext } from "./classify.ts";
import {
  NATIVE_COMMAND_TIMEOUT_MS,
  NATIVE_COMMAND_WAIT_CAP_MS,
  type NativeCommand,
  type NativeCommandPayload,
  type NativeCommandResult,
  type NativeReport,
} from "./wire.ts";

export class NativeHostUnavailable extends Schema.TaggedError<NativeHostUnavailable>()(
  "NativeHostUnavailable",
  { message: Schema.String },
) {}

export class NativeLeaseRefusal extends Schema.TaggedError<NativeLeaseRefusal>()(
  "NativeLeaseRefusal",
  {
    code: Schema.Literals(["input-busy", "human-active", "stopped", "window-gone"]),
    message: Schema.String,
  },
) {}

export class NativeCommandFailed extends Schema.TaggedError<NativeCommandFailed>()(
  "NativeCommandFailed",
  { message: Schema.String },
) {}

export interface NativeLease {
  readonly window: NativeWindowRef;
  readonly agent: string;
  readonly threadId: ThreadId | null;
  readonly app: string;
  readonly control: "agent" | "human";
  readonly since: number;
  readonly lastActive: number;
}

export interface NativeNodeMeta {
  readonly ref: string;
  readonly parentRef?: string | null;
  readonly role: string;
  readonly name: string;
  readonly value: string | null;
  readonly bounds: NativeBounds | null;
}

export interface NativeClaimant {
  readonly agent: string;
  readonly threadId: ThreadId | null;
}

interface Pending {
  readonly deferred: Deferred.Deferred<unknown, NativeCommandFailed>;
}

interface SnapshotMeta {
  readonly gen: number;
  readonly nodes: ReadonlyMap<string, NativeNodeMeta>;
  readonly window?: Pick<NativeWindow, "app" | "title"> & {
    readonly locale?: string;
    readonly textByRef?: Readonly<Record<string, string>>;
  };
}

interface HostState {
  readonly host: string | null;
  readonly lastSeen: number;
  readonly paused: boolean;
  readonly queue: ReadonlyArray<NativeCommand>;
  readonly pending: ReadonlyMap<string, Pending>;
  readonly leases: ReadonlyMap<string, NativeLease>;
  readonly snapshots: ReadonlyMap<string, SnapshotMeta>;
}

const initial: HostState = {
  host: null,
  lastSeen: 0,
  paused: false,
  queue: [],
  pending: new Map(),
  leases: new Map(),
  snapshots: new Map(),
};

const HOST_STALE_MS = 90_000;
const LEASE_IDLE_MS = 120_000;
const SWEEP_EVERY = Duration.seconds(15);

export interface NativeHostOptions {
  readonly leaseIdleMs?: number;
}

export class NativeHost extends Context.Service<
  NativeHost,
  {
    readonly dispatch: (
      payload: NativeCommandPayload,
      opts?: { readonly timeoutMs?: number },
    ) => Effect.Effect<unknown, NativeHostUnavailable | NativeCommandFailed>;
    readonly claimWindow: (
      window: NativeWindowRef,
      claimant: NativeClaimant,
      app: string,
      needsInput: boolean,
    ) => Effect.Effect<NativeLease, NativeLeaseRefusal>;
    readonly releaseWindow: (window: NativeWindowRef) => Effect.Effect<void>;
    readonly noteSnapshot: (
      window: NativeWindowRef,
      gen: number,
      nodes: ReadonlyArray<NativeNodeMeta>,
      nativeWindow?: Pick<NativeWindow, "app" | "title"> & {
        readonly locale?: string;
        readonly textByRef?: Readonly<Record<string, string>>;
      },
    ) => Effect.Effect<void>;
    readonly nodeOf: (
      window: NativeWindowRef,
      ref: string,
    ) => Effect.Effect<{
      readonly gen: number;
      readonly node: NativeNodeMeta;
      readonly context: NativeActContext;
    } | null>;
    readonly leases: Effect.Effect<ReadonlyArray<NativeLease>>;
    readonly paused: Effect.Effect<boolean>;
    readonly hostConnected: Effect.Effect<{ connected: boolean; host: string | null }>;
    readonly take: (waitMs: number) => Effect.Effect<NativeCommand | null>;
    readonly settle: (result: NativeCommandResult) => Effect.Effect<void>;
    readonly report: (report: NativeReport) => Effect.Effect<void>;
    readonly sweepIdle: Effect.Effect<ReadonlyArray<NativeWindowRef>>;
    readonly stopAll: (agent?: string) => Effect.Effect<void>;
  }
>()("t3/fork/native/NativeHost") {}

export const makeLayer = (options: NativeHostOptions = {}) =>
  Layer.effect(
    NativeHost,
    Effect.gen(function* () {
      const state = yield* Ref.make<HostState>(initial);
      const wakeRef = yield* Ref.make<Deferred.Deferred<void> | null>(null);
      const control = yield* Effect.serviceOption(AgentControl);
      const leaseIdleMs = options.leaseIdleMs ?? LEASE_IDLE_MS;

      const poke = Effect.gen(function* () {
        const wake = yield* Ref.getAndSet(wakeRef, null);
        if (wake !== null) yield* Deferred.succeed(wake, undefined);
      });

      const enqueue = Effect.fn("NativeHost.enqueue")(function* (command: NativeCommand) {
        yield* Ref.update(state, (s) => ({ ...s, queue: [...s.queue, command] }));
        yield* poke;
      });

      const noteSeen = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        yield* Ref.update(state, (s) => ({ ...s, lastSeen: now }));
      });

      const connected = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const s = yield* Ref.get(state);
        return { s, connected: s.host !== null && now - s.lastSeen < HOST_STALE_MS };
      });

      const failPending = Effect.fn("NativeHost.failPending")(function* (message: string) {
        const s = yield* Ref.get(state);
        yield* Ref.update(state, (current) => ({ ...current, pending: new Map(), queue: [] }));
        for (const p of s.pending.values())
          yield* Deferred.fail(p.deferred, new NativeCommandFailed({ message }));
      });

      const dropWindow = (window: string) =>
        Ref.update(state, (s) => {
          const leases = new Map(s.leases);
          leases.delete(window);
          const snapshots = new Map(s.snapshots);
          snapshots.delete(window);
          return { ...s, leases, snapshots };
        });

      const claimWindow = Effect.fn("NativeHost.claimWindow")(function* (
        window: NativeWindowRef,
        claimant: NativeClaimant,
        app: string,
        needsInput: boolean,
      ) {
        const now = yield* Clock.currentTimeMillis;
        const s = yield* Ref.get(state);
        const existing = s.leases.get(window);
        if (existing !== undefined && existing.agent !== claimant.agent)
          return yield* new NativeLeaseRefusal({
            code: "input-busy",
            message: `${existing.app} is leased to another agent; it must Stop first.`,
          });
        if (needsInput && s.paused)
          return yield* new NativeLeaseRefusal({
            code: "human-active",
            message:
              "Will is using the mouse or keyboard. Agent input is paused until control is handed back.",
          });
        if (needsInput && existing?.control === "human")
          return yield* new NativeLeaseRefusal({
            code: "human-active",
            message: `Will took over ${existing.app}. Use Hand back before the agent acts again.`,
          });
        const lease: NativeLease = {
          window,
          agent: claimant.agent,
          threadId: claimant.threadId,
          app: existing?.app ?? app,
          control: existing?.control ?? "agent",
          since: existing?.since ?? now,
          lastActive: now,
        };
        yield* Ref.update(state, (current) => ({
          ...current,
          leases: new Map(current.leases).set(window, lease),
        }));
        return lease;
      });

      const take = Effect.fn("NativeHost.take")(function* (waitMs: number) {
        yield* noteSeen;
        const shift = Effect.gen(function* () {
          const s = yield* Ref.get(state);
          const head = s.queue[0];
          if (head === undefined) return null;
          yield* Ref.update(state, (current) => ({ ...current, queue: current.queue.slice(1) }));
          return head;
        });
        const first = yield* shift;
        if (first !== null) return first;
        const deadline = Math.min(Math.max(waitMs, 0), NATIVE_COMMAND_WAIT_CAP_MS);
        if (deadline === 0) return null;
        const wake = yield* Deferred.make<void>();
        const previous = yield* Ref.getAndSet(wakeRef, wake);
        if (previous !== null) yield* Deferred.succeed(previous, undefined);
        const raced = yield* shift;
        if (raced !== null) return raced;
        yield* Deferred.await(wake).pipe(Effect.timeoutOption(deadline));
        return yield* shift;
      });

      const dispatch = Effect.fn("NativeHost.dispatch")(function* (
        payload: NativeCommandPayload,
        opts?: { readonly timeoutMs?: number },
      ) {
        const status = yield* connected;
        if (!status.connected)
          return yield* new NativeHostUnavailable({
            message: "No Windows host is connected. Open Wheelhouse on the PC and try again.",
          });
        const id = `nc_${randomId()}`;
        const deferred = yield* Deferred.make<unknown, NativeCommandFailed>();
        yield* Ref.update(state, (s) => ({
          ...s,
          pending: new Map(s.pending).set(id, { deferred }),
        }));
        yield* enqueue({ id, payload });
        const outcome = yield* Deferred.await(deferred).pipe(
          Effect.timeoutOption(opts?.timeoutMs ?? NATIVE_COMMAND_TIMEOUT_MS),
        );
        if (Option.isSome(outcome)) return outcome.value;
        yield* Ref.update(state, (s) => {
          const pending = new Map(s.pending);
          pending.delete(id);
          return { ...s, pending, queue: s.queue.filter((c) => c.id !== id) };
        });
        return yield* new NativeCommandFailed({
          message: `The Windows host did not answer ${payload.op} in time.`,
        });
      });

      const settle = Effect.fn("NativeHost.settle")(function* (result: NativeCommandResult) {
        yield* noteSeen;
        const s = yield* Ref.get(state);
        const pending = s.pending.get(result.id);
        if (pending === undefined) return;
        yield* Ref.update(state, (current) => {
          const next = new Map(current.pending);
          next.delete(result.id);
          return { ...current, pending: next };
        });
        if (result.ok) yield* Deferred.succeed(pending.deferred, result.refused ?? result.result);
        else
          yield* Deferred.fail(
            pending.deferred,
            new NativeCommandFailed({ message: result.error ?? "The native worker failed." }),
          );
      });

      const releaseWindow = Effect.fn("NativeHost.releaseWindow")(function* (
        window: NativeWindowRef,
      ) {
        yield* dropWindow(window);
        const status = yield* connected;
        if (status.connected)
          yield* enqueue({ id: `nc_${randomId()}`, payload: { op: "release", window } });
      });

      const stopAgent = Effect.fn("NativeHost.stopAgent")(function* (window: string) {
        const s = yield* Ref.get(state);
        const lease = s.leases.get(window);
        yield* failPending("Stopped by the user.");
        yield* Ref.update(state, (current) => {
          const leases = new Map(
            [...current.leases].filter(([, l]) => l.agent !== lease?.agent && l.window !== window),
          );
          const snapshots = new Map([...current.snapshots].filter(([ref]) => leases.has(ref)));
          return { ...current, leases, snapshots, paused: false };
        });
        if (lease?.threadId != null && Option.isSome(control))
          yield* control.value.stopThread(lease.threadId);
      });

      const report = Effect.fn("NativeHost.report")(function* (r: NativeReport) {
        yield* noteSeen;
        switch (r.kind) {
          case "hello":
            yield* Ref.update(state, (s) => ({ ...s, host: r.host, paused: false }));
            return;
          case "input":
            yield* Ref.update(state, (s) => ({ ...s, paused: true }));
            return;
          case "resume":
            yield* Ref.update(state, (s) => ({ ...s, paused: false }));
            return;
          case "lease-takeover":
          case "lease-handback":
            yield* Ref.update(state, (s) => {
              const lease = s.leases.get(r.window);
              if (lease === undefined) return s;
              return {
                ...s,
                leases: new Map(s.leases).set(r.window, {
                  ...lease,
                  control: r.kind === "lease-takeover" ? "human" : "agent",
                }),
              };
            });
            return;
          case "lease-stop":
            yield* stopAgent(r.window);
            return;
          case "window-closed":
            yield* dropWindow(r.window);
            return;
        }
      });

      const sweepIdle = Effect.fn("NativeHost.sweepIdle")(function* () {
        const now = yield* Clock.currentTimeMillis;
        const s = yield* Ref.get(state);
        const idle = [...s.leases.values()].filter(
          (lease) => lease.control === "agent" && now - lease.lastActive >= leaseIdleMs,
        );
        for (const lease of idle) yield* releaseWindow(lease.window);
        return idle.map((lease) => lease.window);
      });

      yield* Effect.forkScoped(
        Effect.forever(sweepIdle().pipe(Effect.andThen(Effect.sleep(SWEEP_EVERY)))),
      );

      const stopAll = Effect.fn("NativeHost.stopAll")(function* (agent?: string) {
        yield* Ref.update(state, (s) => ({
          ...s,
          leases:
            agent === undefined
              ? new Map<string, NativeLease>()
              : new Map([...s.leases].filter(([, l]) => l.agent !== agent)),
          snapshots: agent === undefined ? new Map() : s.snapshots,
          paused: false,
        }));
        yield* failPending("Stopped by the user.");
        const status = yield* connected;
        if (status.connected) yield* enqueue({ id: `nc_${randomId()}`, payload: { op: "stop" } });
      });

      return NativeHost.of({
        dispatch,
        claimWindow,
        releaseWindow,
        noteSnapshot: Effect.fn("NativeHost.noteSnapshot")(
          function* (window, gen, nodes, nativeWindow) {
            yield* Ref.update(state, (s) => ({
              ...s,
              snapshots: new Map(s.snapshots).set(window, {
                gen,
                nodes: new Map(nodes.map((node) => [node.ref, node])),
                ...(nativeWindow === undefined ? {} : { window: nativeWindow }),
              }),
            }));
          },
        ),
        nodeOf: Effect.fn("NativeHost.nodeOf")(function* (window, ref) {
          const s = yield* Ref.get(state);
          const snap = s.snapshots.get(window);
          const node = snap?.nodes.get(ref);
          if (snap === undefined || node === undefined) return null;
          return {
            gen: snap.gen,
            node,
            context: {
              app: snap.window?.app ?? s.leases.get(window)?.app ?? "window",
              title: snap.window?.title ?? "",
              ...(snap.window?.locale === undefined ? {} : { locale: snap.window.locale }),
              ...(snap.window?.textByRef === undefined ? {} : { textByRef: snap.window.textByRef }),
              ref,
              nodes: [...snap.nodes.values()].map((item) => ({
                ref: item.ref,
                parentRef: item.parentRef ?? null,
                role: item.role,
                name: item.name,
                value: item.value,
              })),
            },
          };
        }),
        leases: Ref.get(state).pipe(Effect.map((s) => [...s.leases.values()])),
        paused: Ref.get(state).pipe(Effect.map((s) => s.paused)),
        hostConnected: connected.pipe(
          Effect.map(({ s, connected: ok }) => ({ connected: ok, host: s.host })),
        ),
        take,
        settle,
        report,
        sweepIdle: sweepIdle(),
        stopAll,
      });
    }),
  );

export const layer = makeLayer();
