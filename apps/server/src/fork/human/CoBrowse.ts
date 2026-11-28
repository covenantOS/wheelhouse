/**
 * Co-browsing: a scoped, revocable grant lets a teammate or a
 * teammate's agent join a tab or space. Off until the co-browse flag is on.
 */
// @effect-diagnostics nodeBuiltinImport:off - Grant secrets are hashed with node:crypto, which has no Effect equivalent here.
import * as NodeCrypto from "node:crypto";

import {
  CoBrowseGrantId,
  type AgentKey,
  type CoBrowseGrant,
  type RiskClass,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type { SqlError } from "effect/sql/SqlError";

import { HumanService } from "./HumanService.ts";
import type { HumanStore } from "./store.ts";

const iso = (milliseconds: number) => DateTime.formatIso(DateTime.makeUnsafe(milliseconds));
const randomId = () => SecureRandom.uuidV4Unsafe().replaceAll("-", "");

/** The flag that turns co-browsing on. The environment variable wins over the stored setting. */
export const CO_BROWSE_ENV_FLAG = "SLP_BROWSER_COBROWSE";
const CO_BROWSE_SETTING_KEY = "coBrowseEnabled";

/** How many sessions one grant may hold open at once. The oldest goes when a new one arrives. */
const CO_BROWSE_SESSIONS_PER_GRANT = 8;

export class CoBrowseError extends Schema.TaggedError<
  CoBrowseError,
  { readonly brand: unique symbol }
>()("CoBrowseError", { message: Schema.String }) {}

const cobrowseError = (message: string) => new CoBrowseError({ message });

export type CoBrowseTarget =
  | { readonly _tag: "Tab"; readonly tabId: string }
  | { readonly _tag: "Space"; readonly spaceId: string };

export interface GrantInput {
  readonly guest: string;
  readonly guestKind: CoBrowseGrant["guestKind"];
  readonly target: CoBrowseTarget;
  readonly mode: CoBrowseGrant["mode"];
  readonly classes: ReadonlyArray<RiskClass>;
  /** How long the grant lives. */
  readonly expiresAt: string;
}

/** The session that created a grant. It alone may list the grant or revoke it. */
export interface CoBrowseOwner {
  readonly sessionId: string;
  readonly subject: string;
}

/** A grant and the one-time secret the guest shows to open a session with it. */
export interface CoBrowseGrantWithSecret {
  readonly grant: CoBrowseGrant;
  /** Shown to the owner once; the guest proves it holds the grant with it. */
  readonly secret: string;
}

/** Where the flag's state came from. */
export interface CoBrowseFlag {
  readonly enabled: boolean;
  readonly source: "environment" | "setting";
}

export type CoBrowseRefusal =
  | "ok"
  | "disabled"
  | "no-grant"
  | "revoked"
  | "expired"
  | "wrong-target"
  | "read-only"
  | "class-not-granted";

export interface CoBrowseAccess {
  readonly allowed: boolean;
  readonly reason: CoBrowseRefusal;
  readonly grant: CoBrowseGrant | null;
  /** The identity the guest's actions run under. */
  readonly agentKey: AgentKey | null;
}

/** A guest's live session on a grant. Revoking the grant drops it. */
export interface CoBrowseSession {
  readonly id: string;
  readonly grantId: CoBrowseGrantId;
  readonly guest: string;
  readonly mode: CoBrowseGrant["mode"];
  readonly classes: ReadonlyArray<RiskClass>;
  readonly target: CoBrowseTarget;
  readonly expiresAt: string;
  /** The authenticated session that opened it. Another session cannot use it. */
  readonly sessionId: string;
  /** The thread the guest's work runs in. */
  readonly threadId: string;
  readonly openedAt: string;
}

export interface CoBrowseShape {
  readonly flag: () => Effect.Effect<CoBrowseFlag, SqlError>;
  readonly enabled: () => Effect.Effect<boolean, SqlError>;
  readonly setEnabled: (enabled: boolean) => Effect.Effect<CoBrowseFlag, SqlError>;
  readonly grant: (
    input: GrantInput,
    owner: CoBrowseOwner,
  ) => Effect.Effect<CoBrowseGrantWithSecret, CoBrowseError | SqlError>;
  readonly list: (owner: CoBrowseOwner) => Effect.Effect<ReadonlyArray<CoBrowseGrant>, SqlError>;
  readonly revoke: (
    id: CoBrowseGrantId,
    owner: CoBrowseOwner,
  ) => Effect.Effect<CoBrowseGrant | null, CoBrowseError | SqlError>;
  readonly access: (input: {
    readonly guest: string;
    readonly target: CoBrowseTarget;
    readonly riskClass: RiskClass;
    readonly nowMs?: number | undefined;
  }) => Effect.Effect<CoBrowseAccess, SqlError>;
  readonly openSession: (input: {
    readonly grantId: CoBrowseGrantId;
    readonly secret: string;
    readonly sessionId: string;
  }) => Effect.Effect<CoBrowseSession, CoBrowseError | SqlError>;
  readonly session: (id: string) => Effect.Effect<CoBrowseSession | null, SqlError>;
  readonly sessions: (
    owner: CoBrowseOwner,
  ) => Effect.Effect<ReadonlyArray<CoBrowseSession>, SqlError>;
  readonly closeSession: (id: string, sessionId: string) => Effect.Effect<boolean>;
  /** Ends the work a guest session started, for a revoke or a closed session. */
  readonly cancelWork: (sessionId: string) => Effect.Effect<void>;
  /** Registers running guest work so a revoke can end it. */
  readonly trackWork: (sessionId: string, signal: Deferred.Deferred<void, CoBrowseError>) => void;
  /** Drops running guest work that has finished. */
  readonly releaseWork: (sessionId: string, signal: Deferred.Deferred<void, CoBrowseError>) => void;
  readonly store: HumanStore;
}

export class CoBrowse extends Context.Service<CoBrowse, CoBrowseShape>()(
  "t3/fork/human/CoBrowse",
) {}

/** What the environment variable says: on, off, or nothing at all. */
type EnvFlag = "on" | "off" | "unset";

const envFlag = (): EnvFlag => {
  const value = process.env[CO_BROWSE_ENV_FLAG];
  if (value === undefined) return "unset";
  const normalized = value.trim().toLowerCase();
  if (normalized === "1" || normalized === "true" || normalized === "on") return "on";
  if (normalized === "0" || normalized === "false" || normalized === "off") return "off";
  return "unset";
};

const hashSecret = (secret: string): string =>
  NodeCrypto.createHash("sha256").update(secret, "utf8").digest("hex");

const secretsMatch = (secret: string, hash: string): boolean => {
  const left = Buffer.from(hashSecret(secret), "utf8");
  const right = Buffer.from(hash, "utf8");
  if (left.length !== right.length) return false;
  return NodeCrypto.timingSafeEqual(left, right);
};

const sameTarget = (grant: CoBrowseGrant, target: CoBrowseTarget): boolean => {
  if (grant.target._tag === "Tab") {
    return target._tag === "Tab" && grant.target.tabId === target.tabId;
  }
  return target._tag === "Space" && grant.target.spaceId === target.spaceId;
};

const grantCoversClass = (grant: CoBrowseGrant, riskClass: RiskClass): boolean =>
  grant.mode === "read" ? riskClass === "read" : grant.classes.includes(riskClass);

const make = Effect.gen(function* () {
  // The store is owned by the human service, so the area's SQLite file is opened once.
  const human = yield* HumanService;
  const store = human.store;
  const sessions = new Map<string, CoBrowseSession>();
  const work = new Map<string, Set<Deferred.Deferred<void, CoBrowseError>>>();

  const flag = Effect.fn("CoBrowse.flag")(function* () {
    const forced = envFlag();
    if (forced === "on") return { enabled: true, source: "environment" } as const;
    if (forced === "off") return { enabled: false, source: "environment" } as const;
    const stored = yield* store.setting(CO_BROWSE_SETTING_KEY);
    return { enabled: stored === "1", source: "setting" } as const;
  });

  const enabled = Effect.fn("CoBrowse.enabled")(function* () {
    return (yield* flag()).enabled;
  });

  const setEnabled = Effect.fn("CoBrowse.setEnabled")(function* (value: boolean) {
    yield* store.putSetting(CO_BROWSE_SETTING_KEY, value ? "1" : "0");
    // The environment wins, so the answer is the state that is really in force.
    return yield* flag();
  });

  const grant = Effect.fn("CoBrowse.grant")(function* (input: GrantInput, owner: CoBrowseOwner) {
    if (!(yield* enabled())) {
      return yield* cobrowseError(
        "Co-browsing is off. Turn it on in Settings > Agents before sharing a tab.",
      );
    }
    const expiresAt = Date.parse(input.expiresAt);
    if (!Number.isFinite(expiresAt)) {
      return yield* cobrowseError("A co-browsing grant needs an expiry time.");
    }
    if (expiresAt <= (yield* Clock.currentTimeMillis)) {
      return yield* cobrowseError("A co-browsing grant must expire in the future.");
    }
    if (input.mode === "read" && input.classes.some((entry) => entry !== "read")) {
      return yield* cobrowseError("A read-only grant covers the read class only.");
    }
    const guest = input.guest.trim();
    if (guest === "") return yield* cobrowseError("A co-browsing grant needs a guest.");
    const secret = `cobsec_${randomId()}${randomId()}`;
    const created: CoBrowseGrant = {
      id: CoBrowseGrantId.make(`cob_${randomId()}`),
      guest,
      guestKind: input.guestKind,
      target:
        input.target._tag === "Tab"
          ? { _tag: "Tab", tabId: input.target.tabId as never }
          : { _tag: "Space", spaceId: input.target.spaceId as never },
      mode: input.mode,
      classes: [...input.classes],
      expiresAt: iso(expiresAt),
      revokedAt: null,
    };
    yield* store.saveGrant({
      grant: created,
      createdAt: iso(yield* Clock.currentTimeMillis),
      ownerSessionId: owner.sessionId,
      ownerSubject: owner.subject,
      secretHash: hashSecret(secret),
    });
    return { grant: created, secret } satisfies CoBrowseGrantWithSecret;
  });

  const list = Effect.fn("CoBrowse.list")(function* (owner: CoBrowseOwner) {
    const stored = yield* store.grants();
    return stored
      .filter((entry) => entry.ownerSessionId === owner.sessionId)
      .map((entry) => entry.grant);
  });

  const revoke = Effect.fn("CoBrowse.revoke")(function* (
    id: CoBrowseGrantId,
    owner: CoBrowseOwner,
  ) {
    const stored = yield* store.grant(id);
    // A grant that belongs to another session is not there as far as this caller knows.
    if (stored === null || stored.ownerSessionId !== owner.sessionId) return null;
    // Revoking twice keeps the first time, so the row does not move under the owner.
    const grant: CoBrowseGrant =
      stored.grant.revokedAt === null
        ? { ...stored.grant, revokedAt: iso(yield* Clock.currentTimeMillis) }
        : stored.grant;
    yield* store.saveGrant({
      grant,
      createdAt: stored.createdAt,
      ownerSessionId: stored.ownerSessionId,
      ownerSubject: stored.ownerSubject,
      secretHash: stored.secretHash,
    });
    // A revoked grant ends the guest's session and its running work on the spot.
    for (const [sessionId, session] of sessions) {
      if (session.grantId !== id) continue;
      sessions.delete(sessionId);
      yield* cancelWork(sessionId);
    }
    return grant;
  });

  const access = Effect.fn("CoBrowse.access")(function* (input: {
    readonly guest: string;
    readonly target: CoBrowseTarget;
    readonly riskClass: RiskClass;
    readonly nowMs?: number | undefined;
  }) {
    if (!(yield* enabled())) {
      return {
        allowed: false,
        reason: "disabled",
        grant: null,
        agentKey: null,
      } satisfies CoBrowseAccess;
    }
    const stored = yield* store.grants();
    // The clock is read after the rows, so a grant cannot lapse between the two.
    const now = input.nowMs ?? (yield* Clock.currentTimeMillis);
    const mine = stored.filter((entry) => entry.grant.guest === input.guest);
    const candidates = mine.filter((entry) => sameTarget(entry.grant, input.target));
    const live = candidates.filter(
      (entry) => entry.grant.revokedAt === null && Date.parse(entry.grant.expiresAt) > now,
    );
    if (live.length === 0) {
      const revoked = candidates.find((entry) => entry.grant.revokedAt !== null);
      if (revoked !== undefined) {
        return {
          allowed: false,
          reason: "revoked",
          grant: revoked.grant,
          agentKey: null,
        } satisfies CoBrowseAccess;
      }
      const expired = candidates.find((entry) => entry.grant.revokedAt === null);
      if (expired !== undefined) {
        return {
          allowed: false,
          reason: "expired",
          grant: expired.grant,
          agentKey: null,
        } satisfies CoBrowseAccess;
      }
      // The guest holds a grant, but not for this target.
      const reason: CoBrowseRefusal = mine.length > 0 ? "wrong-target" : "no-grant";
      return { allowed: false, reason, grant: null, agentKey: null } satisfies CoBrowseAccess;
    }
    // A grant that covers the class wins, so a newer read grant cannot mask an older act grant.
    const covering = live.find((entry) => grantCoversClass(entry.grant, input.riskClass));
    if (covering === undefined) {
      const readOnly = live.find(
        (entry) => entry.grant.mode === "read" && input.riskClass !== "read",
      );
      return {
        allowed: false,
        reason: readOnly === undefined ? "class-not-granted" : "read-only",
        grant: readOnly?.grant ?? live[0]?.grant ?? null,
        agentKey: null,
      } satisfies CoBrowseAccess;
    }
    const grant = covering.grant;
    return {
      allowed: true,
      reason: "ok",
      grant,
      agentKey: `guest:${grant.guest}` as AgentKey,
    } satisfies CoBrowseAccess;
  });

  const trackWork = (sessionId: string, signal: Deferred.Deferred<void, CoBrowseError>): void => {
    const running = work.get(sessionId) ?? new Set<Deferred.Deferred<void, CoBrowseError>>();
    running.add(signal);
    work.set(sessionId, running);
  };

  const cancelWork = Effect.fn("CoBrowse.cancelWork")(function* (sessionId: string) {
    const running = work.get(sessionId);
    if (running === undefined) return;
    work.delete(sessionId);
    // The work in flight stops with the reason the grant ended.
    yield* Effect.forEach([...running], (signal) =>
      Deferred.fail(signal, cobrowseError("The co-browsing grant ended.")),
    );
  });

  const releaseWork = (sessionId: string, signal: Deferred.Deferred<void, CoBrowseError>): void => {
    work.get(sessionId)?.delete(signal);
  };

  /** The session, if it is still live: a revoked or expired grant ends it. */
  const liveSession = Effect.fn("CoBrowse.liveSession")(function* (id: string) {
    const session = sessions.get(id);
    if (session === undefined) return null;
    if (!(yield* enabled())) {
      sessions.delete(id);
      return null;
    }
    const stored = yield* store.grant(session.grantId);
    if (
      stored === null ||
      stored.grant.revokedAt !== null ||
      Date.parse(stored.grant.expiresAt) <= (yield* Clock.currentTimeMillis)
    ) {
      sessions.delete(id);
      return null;
    }
    return session;
  });

  const openSession = Effect.fn("CoBrowse.openSession")(function* (input: {
    readonly grantId: CoBrowseGrantId;
    readonly secret: string;
    readonly sessionId: string;
  }) {
    if (!(yield* enabled())) {
      return yield* cobrowseError("Co-browsing is off.");
    }
    const stored = yield* store.grant(input.grantId);
    // A wrong secret, a missing grant and a grant that belongs to someone else all read the
    // same, so a caller cannot probe for grants it does not hold.
    if (stored === null) return yield* cobrowseError("That grant is not usable.");
    if (stored.secretHash === null || !secretsMatch(input.secret, stored.secretHash)) {
      return yield* cobrowseError("That grant is not usable.");
    }
    if (stored.grant.revokedAt !== null) return yield* cobrowseError("That grant was revoked.");
    const now = yield* Clock.currentTimeMillis;
    if (Date.parse(stored.grant.expiresAt) <= now) {
      return yield* cobrowseError("That grant has expired.");
    }
    const session: CoBrowseSession = {
      id: `cobse_${randomId()}`,
      grantId: stored.grant.id,
      guest: stored.grant.guest,
      mode: stored.grant.mode,
      classes: stored.grant.classes,
      target:
        stored.grant.target._tag === "Tab"
          ? { _tag: "Tab", tabId: stored.grant.target.tabId }
          : { _tag: "Space", spaceId: stored.grant.target.spaceId },
      expiresAt: stored.grant.expiresAt,
      sessionId: input.sessionId,
      threadId: `cobrowse-${stored.grant.id}`,
      openedAt: iso(now),
    };
    // A grant holds a few sessions at a time; the oldest one gives way.
    const open = [...sessions.values()].filter((entry) => entry.grantId === stored.grant.id);
    while (open.length >= CO_BROWSE_SESSIONS_PER_GRANT) {
      const oldest = open.shift();
      if (oldest === undefined) break;
      sessions.delete(oldest.id);
      yield* cancelWork(oldest.id);
    }
    sessions.set(session.id, session);
    return session;
  });

  const session = Effect.fn("CoBrowse.session")(function* (id: string) {
    return yield* liveSession(id);
  });

  const sessionList = Effect.fn("CoBrowse.sessions")(function* (owner: CoBrowseOwner) {
    const visible: CoBrowseSession[] = [];
    for (const entry of sessions.values()) {
      if (entry.sessionId !== owner.sessionId) {
        const stored = yield* store.grant(entry.grantId);
        if (stored === null || stored.ownerSessionId !== owner.sessionId) continue;
      }
      const live = yield* liveSession(entry.id);
      if (live !== null) visible.push(live);
    }
    return visible;
  });

  const closeSession = Effect.fn("CoBrowse.closeSession")(function* (
    id: string,
    sessionId: string,
  ) {
    const session = sessions.get(id);
    if (session === undefined || session.sessionId !== sessionId) return false;
    sessions.delete(id);
    yield* cancelWork(id);
    return true;
  });

  return CoBrowse.of({
    flag,
    enabled,
    setEnabled,
    grant,
    list,
    revoke,
    access,
    openSession,
    session,
    sessions: sessionList,
    closeSession,
    cancelWork,
    trackWork,
    releaseWork,
    store,
  });
});

export const layer = Layer.effect(CoBrowse, make);
