/**
 * The guest's side of co-browsing: a teammate acts on the shared tab under its own identity,
 * through the same pipeline, and only as far as the grant allows.
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as PreviewAutomationBroker from "../../mcp/PreviewAutomationBroker.ts";
import { ActionPipeline } from "../actions/ActionPipeline.ts";
import { AgentControl } from "../browser/agents/AgentControl.ts";
import * as CoBrowseModule from "./CoBrowse.ts";
import { guestAction } from "./guestActions.ts";
import * as HumanServiceModule from "./HumanService.ts";

const { CoBrowse } = CoBrowseModule;

const agentControlStub = Layer.mock(AgentControl)({
  stopThread: () => Effect.succeed({ complete: true, unsettled: [] }),
  threadCaller: ({ threadId }) =>
    Effect.succeed({
      principal: {
        _tag: "Thread",
        environmentId: EnvironmentId.make("env-1"),
        threadId,
        providerInstanceId: null,
      },
      display: { label: "Guest", providerKind: null, environmentInitial: null },
      environmentId: EnvironmentId.make("env-1"),
      readOnly: false,
    }),
});

/** The pipeline hands the action to the executor and reports what the executor returned. */
const pipelineStub = Layer.mock(ActionPipeline)({
  run: (caller, action, execute) =>
    Effect.gen(function* () {
      const authorized = {
        tabId: action.target._tag === "Tab" ? action.target.tabId : undefined,
        threadId:
          caller.principal._tag === "Thread" ? caller.principal.threadId : ThreadId.make("guest"),
      };
      return yield* execute(authorized, action);
    }),
  speedFor: () => "normal",
});

const brokerStub = Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({
  invoke: <A = unknown>(request: PreviewAutomationBroker.PreviewAutomationInvokeInput) =>
    Effect.succeed({
      operation: request.operation,
      tabId: request.tabId ?? null,
    }) as Effect.Effect<A, never, never>,
});

const environmentStub = Layer.mock(ServerEnvironment.ServerEnvironment)({
  getEnvironmentId: Effect.succeed(EnvironmentId.make("env-1")),
});

const testLayer = Layer.mergeAll(
  CoBrowseModule.layer.pipe(
    Layer.provideMerge(HumanServiceModule.layer.pipe(Layer.provideMerge(agentControlStub))),
  ),
  pipelineStub,
  brokerStub,
  environmentStub,
).pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-slp-cobrowse-action-" })),
  Layer.provideMerge(NodeServices.layer),
);

const owner = { sessionId: "session-owner", subject: "owner" } as const;
const guest = { sessionId: "session-guest", subject: "guest" } as const;
const inAnHour = (): string => "2099-01-01T00:00:00.000Z";

const withGrant = Effect.fn("withGrant")(function* (
  mode: "read" | "act",
  classes: ReadonlyArray<"read" | "navigate" | "input" | "submit">,
) {
  const cobrowse = yield* CoBrowse;
  yield* cobrowse.setEnabled(true);
  const created = yield* cobrowse.grant(
    {
      guest: "dana@example.com",
      guestKind: "teammate",
      target: { _tag: "Tab", tabId: "tab-1" as never },
      mode,
      classes,
      expiresAt: inAnHour(),
    },
    owner,
  );
  const session = yield* cobrowse.openSession({
    grantId: created.grant.id,
    secret: created.secret,
    sessionId: guest.sessionId,
  });
  return { session, created };
});

it.effect("a guest acts on the granted tab under its own identity", () =>
  Effect.gen(function* () {
    const { session } = yield* withGrant("act", ["read", "navigate", "submit"]);
    const outcome = yield* guestAction({
      sessionId: session.id,
      actorSessionId: guest.sessionId,
      operation: "navigate",
      input: { url: "https://example.com" },
    });
    expect(outcome._tag).toBe("Ran");
    if (outcome._tag === "Ran") {
      const result = outcome.result as {
        readonly operation: string;
        readonly tabId: string | null;
      };
      expect(result.operation).toBe("navigate");
      // The tab comes from the grant, not from the guest.
      expect(result.tabId).toBe("tab-1");
    }
  }).pipe(Effect.provide(testLayer)),
);

it.effect("a guest cannot act outside the classes its grant names", () =>
  Effect.gen(function* () {
    const { session } = yield* withGrant("read", ["read"]);
    const outcome = yield* guestAction({
      sessionId: session.id,
      actorSessionId: guest.sessionId,
      operation: "click",
      input: { selector: "#pay" },
    });
    expect(outcome._tag).toBe("Refused");
    if (outcome._tag === "Refused") {
      expect(outcome.reason).toBe("read-only");
    }
  }).pipe(Effect.provide(testLayer)),
);

it.effect("another sign-in cannot use the guest's session", () =>
  Effect.gen(function* () {
    const { session } = yield* withGrant("act", ["read"]);
    const outcome = yield* guestAction({
      sessionId: session.id,
      actorSessionId: "session-stranger",
      operation: "snapshot",
      input: {},
    });
    expect(outcome._tag).toBe("Refused");
    if (outcome._tag === "Refused") {
      expect(outcome.reason).toBe("not-your-session");
    }
  }).pipe(Effect.provide(testLayer)),
);

it.effect("a revoked grant ends the guest's session", () =>
  Effect.gen(function* () {
    const { session, created } = yield* withGrant("act", ["read"]);
    const cobrowse = yield* CoBrowse;
    yield* cobrowse.revoke(created.grant.id, owner);
    const outcome = yield* guestAction({
      sessionId: session.id,
      actorSessionId: guest.sessionId,
      operation: "snapshot",
      input: {},
    });
    expect(outcome._tag).toBe("Refused");
    if (outcome._tag === "Refused") {
      expect(outcome.reason).toBe("no-session");
    }
  }).pipe(Effect.provide(testLayer)),
);
