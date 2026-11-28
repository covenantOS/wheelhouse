// @effect-diagnostics processEnvInEffect:off - The flag under test is an environment variable, so the test reads and writes the real environment.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../../config.ts";
import { AgentControl } from "../browser/agents/AgentControl.ts";
import * as CoBrowseModule from "./CoBrowse.ts";
import * as HumanServiceModule from "./HumanService.ts";

const { CoBrowse } = CoBrowseModule;

const agentControlStub = Layer.mock(AgentControl)({
  stopThread: () => Effect.succeed({ complete: true, unsettled: [] }),
});

const testLayer = CoBrowseModule.layer.pipe(
  Layer.provideMerge(HumanServiceModule.layer.pipe(Layer.provideMerge(agentControlStub))),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-slp-cobrowse-" })),
  Layer.provideMerge(NodeServices.layer),
);

const owner = { sessionId: "session-owner", subject: "owner" } as const;
const otherOwner = { sessionId: "session-other", subject: "other" } as const;

const inAnHour = (): string => "2099-01-01T00:00:00.000Z";
const afterTheExpiry = (): number => Date.parse("2099-01-02T00:00:00.000Z");

it.effect("co-browsing stays off until it is turned on", () =>
  Effect.gen(function* () {
    const cobrowse = yield* CoBrowse;
    expect(yield* cobrowse.enabled()).toBe(false);
    const refusal = yield* cobrowse
      .grant(
        {
          guest: "dana@example.com",
          guestKind: "teammate",
          target: { _tag: "Tab", tabId: "tab-1" as never },
          mode: "read",
          classes: ["read"],
          expiresAt: inAnHour(),
        },
        owner,
      )
      .pipe(Effect.flip);
    expect(String(refusal)).toContain("off");
    const access = yield* cobrowse.access({
      guest: "dana@example.com",
      target: { _tag: "Tab", tabId: "tab-1" as never },
      riskClass: "read",
    });
    expect(access.allowed).toBe(false);
    expect(access.reason).toBe("disabled");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("a grant covers one guest, one tab and the classes it names", () =>
  Effect.gen(function* () {
    const cobrowse = yield* CoBrowse;
    yield* cobrowse.setEnabled(true);
    const created = yield* cobrowse.grant(
      {
        guest: "dana@example.com",
        guestKind: "teammate",
        target: { _tag: "Tab", tabId: "tab-1" as never },
        mode: "act",
        classes: ["read", "navigate"],
        expiresAt: inAnHour(),
      },
      owner,
    );
    expect(created.grant.id).toMatch(/^cob_/);
    expect(created.secret).toMatch(/^cobsec_/);

    const allowed = yield* cobrowse.access({
      guest: "dana@example.com",
      target: { _tag: "Tab", tabId: "tab-1" as never },
      riskClass: "navigate",
    });
    expect(allowed.allowed).toBe(true);
    expect(allowed.reason).toBe("ok");
    expect(allowed.agentKey).toBe("guest:dana@example.com");

    const otherTab = yield* cobrowse.access({
      guest: "dana@example.com",
      target: { _tag: "Tab", tabId: "tab-2" as never },
      riskClass: "read",
    });
    expect(otherTab.allowed).toBe(false);
    expect(otherTab.reason).toBe("wrong-target");

    const otherGuest = yield* cobrowse.access({
      guest: "sam@example.com",
      target: { _tag: "Tab", tabId: "tab-1" as never },
      riskClass: "read",
    });
    expect(otherGuest.allowed).toBe(false);
    expect(otherGuest.reason).toBe("no-grant");

    const ungrantedClass = yield* cobrowse.access({
      guest: "dana@example.com",
      target: { _tag: "Tab", tabId: "tab-1" as never },
      riskClass: "money",
    });
    expect(ungrantedClass.allowed).toBe(false);
    expect(ungrantedClass.reason).toBe("class-not-granted");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("a read-only grant refuses to act", () =>
  Effect.gen(function* () {
    const cobrowse = yield* CoBrowse;
    yield* cobrowse.setEnabled(true);
    yield* cobrowse.grant(
      {
        guest: "dana@example.com",
        guestKind: "teammate",
        target: { _tag: "Tab", tabId: "tab-3" as never },
        mode: "read",
        classes: ["read"],
        expiresAt: inAnHour(),
      },
      owner,
    );
    const access = yield* cobrowse.access({
      guest: "dana@example.com",
      target: { _tag: "Tab", tabId: "tab-3" as never },
      riskClass: "input",
    });
    expect(access.allowed).toBe(false);
    expect(access.reason).toBe("read-only");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("the owner alone lists and revokes a grant", () =>
  Effect.gen(function* () {
    const cobrowse = yield* CoBrowse;
    yield* cobrowse.setEnabled(true);
    const created = yield* cobrowse.grant(
      {
        guest: "dana@example.com",
        guestKind: "teammate",
        target: { _tag: "Tab", tabId: "tab-5" as never },
        mode: "act",
        classes: ["read"],
        expiresAt: inAnHour(),
      },
      owner,
    );
    expect(yield* cobrowse.list(owner)).toHaveLength(1);
    // Another session cannot see it or revoke it.
    expect(yield* cobrowse.list(otherOwner)).toHaveLength(0);
    expect(yield* cobrowse.revoke(created.grant.id, otherOwner)).toBeNull();
    expect(yield* cobrowse.list(owner)).toHaveLength(1);
    expect(yield* cobrowse.revoke(created.grant.id, owner)).not.toBeNull();
  }).pipe(Effect.provide(testLayer)),
);

it.effect("revoking a grant ends the guest's session on the spot", () =>
  Effect.gen(function* () {
    const cobrowse = yield* CoBrowse;
    yield* cobrowse.setEnabled(true);
    const created = yield* cobrowse.grant(
      {
        guest: "dana@example.com",
        guestKind: "teammate-agent",
        target: { _tag: "Space", spaceId: "space-1" as never },
        mode: "act",
        classes: ["read", "navigate", "input"],
        expiresAt: inAnHour(),
      },
      owner,
    );
    const session = yield* cobrowse.openSession({
      grantId: created.grant.id,
      secret: created.secret,
      sessionId: "session-guest",
    });
    expect(yield* cobrowse.sessions(owner)).toHaveLength(1);
    expect(yield* cobrowse.session(session.id)).not.toBeNull();

    yield* cobrowse.revoke(created.grant.id, owner);
    expect(yield* cobrowse.sessions(owner)).toHaveLength(0);
    expect(yield* cobrowse.session(session.id)).toBeNull();

    const access = yield* cobrowse.access({
      guest: "dana@example.com",
      target: { _tag: "Space", spaceId: "space-1" as never },
      riskClass: "read",
    });
    expect(access.allowed).toBe(false);
    expect(access.reason).toBe("revoked");

    const refused = yield* cobrowse
      .openSession({
        grantId: created.grant.id,
        secret: created.secret,
        sessionId: "session-guest",
      })
      .pipe(Effect.flip);
    expect(String(refused)).toContain("revoked");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("a guest needs the secret the owner handed it", () =>
  Effect.gen(function* () {
    const cobrowse = yield* CoBrowse;
    yield* cobrowse.setEnabled(true);
    const created = yield* cobrowse.grant(
      {
        guest: "dana@example.com",
        guestKind: "teammate",
        target: { _tag: "Tab", tabId: "tab-6" as never },
        mode: "act",
        classes: ["read"],
        expiresAt: inAnHour(),
      },
      owner,
    );
    const refused = yield* cobrowse
      .openSession({
        grantId: created.grant.id,
        secret: "cobsec_wrong",
        sessionId: "session-guest",
      })
      .pipe(Effect.flip);
    // A wrong secret reads the same as a grant that does not exist.
    expect(String(refused)).toContain("not usable");

    const missing = yield* cobrowse
      .openSession({
        grantId: "cob_missing" as never,
        secret: created.secret,
        sessionId: "session-guest",
      })
      .pipe(Effect.flip);
    expect(String(missing)).toContain("not usable");

    const opened = yield* cobrowse.openSession({
      grantId: created.grant.id,
      secret: created.secret,
      sessionId: "session-guest",
    });
    expect(opened.sessionId).toBe("session-guest");
    // Another sign-in cannot use the session.
    expect(yield* cobrowse.sessions({ sessionId: "session-other", subject: "other" })).toHaveLength(
      0,
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect("a grant that ran out stops working", () =>
  Effect.gen(function* () {
    const cobrowse = yield* CoBrowse;
    yield* cobrowse.setEnabled(true);
    yield* cobrowse.grant(
      {
        guest: "dana@example.com",
        guestKind: "teammate",
        target: { _tag: "Tab", tabId: "tab-4" as never },
        mode: "act",
        classes: ["read"],
        expiresAt: inAnHour(),
      },
      owner,
    );
    const access = yield* cobrowse.access({
      guest: "dana@example.com",
      target: { _tag: "Tab", tabId: "tab-4" as never },
      riskClass: "read",
      nowMs: afterTheExpiry(),
    });
    expect(access.allowed).toBe(false);
    expect(access.reason).toBe("expired");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("the environment flag turns co-browsing on and off", () =>
  Effect.gen(function* () {
    const cobrowse = yield* CoBrowse;
    const previous = process.env[CoBrowseModule.CO_BROWSE_ENV_FLAG];
    process.env[CoBrowseModule.CO_BROWSE_ENV_FLAG] = "1";
    try {
      expect(yield* cobrowse.enabled()).toBe(true);
      // The stored setting cannot turn it off while the environment holds it on.
      const flag = yield* cobrowse.setEnabled(false);
      expect(flag.enabled).toBe(true);
      expect(flag.source).toBe("environment");
    } finally {
      if (previous === undefined) delete process.env[CoBrowseModule.CO_BROWSE_ENV_FLAG];
      else process.env[CoBrowseModule.CO_BROWSE_ENV_FLAG] = previous;
    }
  }).pipe(Effect.provide(testLayer)),
);

it.effect("revoking twice keeps the first time", () =>
  Effect.gen(function* () {
    const cobrowse = yield* CoBrowse;
    yield* cobrowse.setEnabled(true);
    const created = yield* cobrowse.grant(
      {
        guest: "dana@example.com",
        guestKind: "teammate",
        target: { _tag: "Tab", tabId: "tab-7" as never },
        mode: "act",
        classes: ["read"],
        expiresAt: inAnHour(),
      },
      owner,
    );
    const first = yield* cobrowse.revoke(created.grant.id, owner);
    const second = yield* cobrowse.revoke(created.grant.id, owner);
    expect(first?.revokedAt).not.toBeNull();
    expect(second?.revokedAt).toBe(first?.revokedAt ?? null);
  }).pipe(Effect.provide(testLayer)),
);
