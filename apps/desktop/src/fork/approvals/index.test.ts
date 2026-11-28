import { describe, expect, it } from "@effect/vitest";
import { APPROVALS_HTTP_PREFIX, DEFAULT_APPROVAL_SETTINGS } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { AgentLink, AgentLinkError } from "../browser/agents/AgentLeaseRegistry.ts";
import { makeAreaBridge, WheelhouseAreaBridge } from "../areas/areaRegistry.ts";
import { registerApprovalsArea } from "./index.ts";

const grant = {
  id: "grant-1",
  effect: "allow",
  agent: { _tag: "AllAgents" },
  site: { _tag: "AllSites" },
  coverage: { _tag: "Mode", mode: "allow-everything" },
  window: { _tag: "Always" },
  createdAt: "2026-11-17T10:00:00.000Z",
  createdOn: "browser",
  revokedAt: null,
};

const setup = (calls: Array<{ readonly route: string; readonly body: unknown }>) => {
  const bridge = makeAreaBridge(() => Effect.void);
  const link = AgentLink.of({
    get: (route) =>
      Effect.sync(() => {
        calls.push({ route, body: undefined });
        return { grants: [grant], pending: [], settings: DEFAULT_APPROVAL_SETTINGS };
      }),
    post: (route, body) =>
      Effect.suspend(() => {
        calls.push({ route, body });
        if (route.endsWith("/revoke")) {
          return Effect.fail(
            new AgentLinkError({
              route,
              status: 409,
              cause: { error: "approval_failed", message: "That grant already ended." },
            }),
          );
        }
        return Effect.succeed(route.endsWith("/modes") ? grant : { ok: true });
      }),
    events: Stream.empty,
  });
  const layer = registerApprovalsArea.pipe(
    Layer.provide(
      Layer.mergeAll(Layer.succeed(AgentLink, link), Layer.succeed(WheelhouseAreaBridge, bridge)),
    ),
  );
  return { bridge, layer };
};

describe("approvals area", () => {
  it.effect("proxies the renderer's calls to the server's approval routes", () =>
    Effect.gen(function* () {
      const calls: Array<{ readonly route: string; readonly body: unknown }> = [];
      const { bridge, layer } = setup(calls);
      yield* Layer.build(layer);

      const listed = yield* bridge.dispatch({
        area: "approvals",
        method: "list",
        input: undefined,
      });
      expect(listed).toEqual({ grants: [grant], pending: [], settings: DEFAULT_APPROVAL_SETTINGS });

      const started = yield* bridge.dispatch({
        area: "approvals",
        method: "startMode",
        input: {
          mode: "allow-everything",
          agent: { _tag: "AllAgents" },
          site: { _tag: "AllSites" },
          window: { _tag: "Always" },
        },
      });
      expect(started).toEqual(grant);

      yield* bridge.dispatch({ area: "approvals", method: "endAllWindows", input: undefined });

      const refused = yield* bridge
        .dispatch({ area: "approvals", method: "revoke", input: { grantId: "grant-1" } })
        .pipe(
          Effect.as("revoked"),
          Effect.catchTags({ AreaHandlerError: (error) => Effect.succeed(error.message) }),
        );
      expect(refused).toBe("That grant already ended.");

      expect(calls.map((call) => call.route)).toEqual([
        APPROVALS_HTTP_PREFIX,
        `${APPROVALS_HTTP_PREFIX}/modes`,
        `${APPROVALS_HTTP_PREFIX}/end-all`,
        `${APPROVALS_HTTP_PREFIX}/revoke`,
      ]);
    }).pipe(Effect.scoped),
  );
});
