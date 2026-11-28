import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { AgentAction, SiteEndpoint } from "@t3tools/contracts";

import * as ServerConfig from "../../config.ts";
import * as PreviewAutomationBroker from "../../mcp/PreviewAutomationBroker.ts";
import { ActionPipeline } from "../actions/ActionPipeline.ts";
import { AgentControl, type AgentCaller } from "../browser/agents/AgentControl.ts";
import { browserToolFailure } from "../browser/agents/errors.ts";
import { mergeSchemaInto } from "./jsonSchema.ts";
import { layer as siteToolsLayer, SiteTools } from "./SiteTools.ts";
import { finishExchange, onRequest } from "./tapCore.ts";

const ORIGIN = "https://app.example.com";
const OPAQUE = "Zk9xR2tLm3PqW8vTn5YcHs2JdFb7AeUg";

const caller: AgentCaller = {
  principal: { _tag: "Thread", threadId: "thr_1" },
  readOnly: false,
} as unknown as AgentCaller;

const endpoint = (over: Partial<SiteEndpoint>): SiteEndpoint => ({
  id: "ep_1" as SiteEndpoint["id"],
  origin: ORIGIN as SiteEndpoint["origin"],
  name: "example.listContacts" as SiteEndpoint["name"],
  description: "",
  method: "GET",
  pathTemplate: "/v1/contacts" as SiteEndpoint["pathTemplate"],
  querySchema: null,
  bodySchema: null,
  responseSchema: null,
  headers: [],
  risk: "read",
  riskOverriddenByWill: false,
  verification: { status: "unverified", verifiedAt: null },
  observedCount: 1,
  updatedAt: "2026-11-01T00:00:00.000Z" as SiteEndpoint["updatedAt"],
  ...over,
});

const harness = (options: {
  readonly actions: AgentAction[];
  readonly refuse?: ReadonlySet<string>;
  readonly pageBody?: unknown;
  readonly status?: number;
  readonly truncated?: boolean;
}) => {
  const pipeline = Layer.succeed(ActionPipeline, {
    run: (
      _caller: AgentCaller,
      action: AgentAction,
      execute: (a: unknown, b: unknown) => unknown,
    ) =>
      Effect.suspend(() => {
        options.actions.push(action);
        if (options.refuse?.has(action.toolName))
          return Effect.fail(browserToolFailure("stopped_by_user", "Stopped."));
        return execute({ tabId: undefined, threadId: "thr_1" }, action) as Effect.Effect<unknown>;
      }),
  } as unknown as ActionPipeline["Service"]);
  const control = Layer.succeed(AgentControl, {
    tabs: () =>
      Effect.succeed({
        spaces: [],
        profiles: [],
        current: null,
        items: [
          { itemId: "item_1", tabId: "tab_1", origin: ORIGIN, awake: true, leasedToCaller: true },
          { itemId: "item_2", tabId: "tab_2", origin: ORIGIN, awake: true, leasedToCaller: false },
        ],
      }),
    activity: Effect.succeed({ leases: [], backgroundTabs: [] }),
    auditRefusal: () => Effect.void,
  } as unknown as AgentControl["Service"]);
  const broker = Layer.succeed(PreviewAutomationBroker.PreviewAutomationBroker, {
    invoke: (input: { operation: string }) =>
      input.operation === "evaluate"
        ? Effect.succeed({
            status: options.status ?? 200,
            body: options.pageBody ?? {},
            truncated: options.truncated ?? false,
            unresolved: [],
            blocked: null,
          })
        : Effect.succeed({ loading: false }),
  } as unknown as PreviewAutomationBroker.PreviewAutomationBroker["Service"]);
  return siteToolsLayer.pipe(
    Layer.provideMerge(pipeline),
    Layer.provideMerge(control),
    Layer.provideMerge(broker),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-slp-sitetools-" })),
    Layer.provideMerge(NodeServices.layer),
  );
};

it.live("site_call discloses nothing until Will approves fields, then only those, scrubbed", () => {
  const actions: AgentAction[] = [];
  return Effect.gen(function* () {
    const tools = yield* SiteTools;
    yield* tools.store.saveEndpoint(
      endpoint({
        responseSchema: mergeSchemaInto(null, {
          items: [{ name: "", meta: { value: "" } }],
          fields: [{ name: "", value: "" }],
          debug: "",
        }) as never,
      }),
    );
    const undisclosed = yield* tools.call(caller, {} as never, {
      tool: "example.listContacts",
      args: {},
    });
    const before = JSON.stringify(undisclosed.body);
    for (const value of ["Ada", OPAQUE, "hunter2", "internal-note"])
      expect(before).not.toContain(value);
    expect(undisclosed.body).toMatchObject({ disclosed: false, outcome: "succeeded" });
    expect(Object.keys(undisclosed.body as object).sort()).toEqual([
      "disclosed",
      "hint",
      "outcome",
      "statusClass",
    ]);
    expect(
      yield* tools.setDisclosure("ep_1" as never, [{ path: "debug", type: "integer" }]),
    ).toMatchObject({ ok: false, reason: "unknown-fields" });
    expect(
      yield* tools.setDisclosure("ep_1" as never, [
        { path: "items[].name", type: "string" },
        { path: "items[].meta.value", type: "string" },
      ]),
    ).toEqual({ ok: true });
    const disclosed = yield* tools.call(caller, {} as never, {
      tool: "example.listContacts",
      args: {},
    });
    const after = JSON.stringify(disclosed.body);
    expect(after).toContain("Ada");
    for (const value of [OPAQUE, "hunter2", "internal-note"]) expect(after).not.toContain(value);
    expect(JSON.parse(after)).toEqual({ items: [{ name: "Ada", meta: {} }] });
    const [reviewed] = yield* tools.review(ORIGIN);
    expect(reviewed!.disclosure).toHaveLength(2);
    expect(reviewed!.fields.map((field) => field.path)).toContain("debug");
  }).pipe(
    Effect.scoped,
    Effect.provide(
      harness({
        actions,
        pageBody: {
          items: [{ name: "Ada", meta: { value: OPAQUE } }],
          fields: [{ name: "password", value: "hunter2" }],
          debug: "internal-note",
        },
      }),
    ),
  );
});

const listing = {
  items: [{ name: "Ada" }],
  flags: { hiv: true },
};

const undisclosedCall = (over: { pageBody: unknown; status?: number; truncated?: boolean }) =>
  Effect.gen(function* () {
    const tools = yield* SiteTools;
    yield* tools.store.saveEndpoint(
      endpoint({ responseSchema: mergeSchemaInto(null, listing) as never }),
    );
    const result = yield* tools.call(caller, {} as never, {
      tool: "example.listContacts",
      args: {},
    });
    const [stored] = yield* tools.review(ORIGIN);
    return { result, verification: stored!.endpoint.verification };
  }).pipe(Effect.scoped, Effect.provide(harness({ actions: [], ...over })));

it.live(
  "an undisclosed site_call returns the same thing for every live response of one class",
  () =>
    Effect.gen(function* () {
      const bodies: ReadonlyArray<unknown> = [
        {},
        [],
        "",
        null,
        { patients: [] },
        { patients: [{ hiv: true }, { hiv: false }] },
        listing,
        "<html>login</html>",
      ];
      const seen = new Set<string>();
      for (const pageBody of bodies) {
        const { result } = yield* undisclosedCall({ pageBody });
        seen.add(JSON.stringify(result.body));
        expect(result.status).toBe(200);
        expect(result.truncated).toBe(false);
      }
      expect(seen.size).toBe(1);
      const truncated = yield* undisclosedCall({ pageBody: listing, truncated: true });
      expect(truncated.result.truncated).toBe(false);
      const missing = yield* undisclosedCall({
        pageBody: { error: "no such patient" },
        status: 404,
      });
      const gone = yield* undisclosedCall({ pageBody: [], status: 410 });
      expect(missing.result).toEqual(gone.result);
      expect(missing.result.body).toMatchObject({ disclosed: false, outcome: "failed" });
      expect(JSON.stringify(missing.result)).not.toContain("no such patient");
    }),
);

it.live("an undisclosed site_call never records whether the live body matched the schema", () =>
  Effect.gen(function* () {
    const matching = yield* undisclosedCall({ pageBody: listing });
    const different = yield* undisclosedCall({ pageBody: { somethingElse: [] } });
    expect(matching.verification).toEqual(different.verification);
    expect(matching.verification.status).toBe("unverified");
  }),
);

it.live("site_tools lists only the approved schema, never the learned response fields", () =>
  Effect.gen(function* () {
    const tools = yield* SiteTools;
    yield* tools.store.saveEndpoint(
      endpoint({ responseSchema: mergeSchemaInto(null, listing) as never }),
    );
    const before = yield* tools.listFor(caller, ORIGIN);
    expect(before[0]!.responseSchema).toBeNull();
    yield* tools.setDisclosure("ep_1" as never, [{ path: "items[].name", type: "string" }]);
    const after = yield* tools.listFor(caller, ORIGIN);
    expect(after[0]!.responseSchema).toEqual({
      type: "object",
      properties: {
        items: {
          type: "array",
          items: { type: "object", properties: { name: { type: "string" } } },
        },
      },
    });
    expect(JSON.stringify(after)).not.toContain("flags");
  }).pipe(Effect.scoped, Effect.provide(harness({ actions: [] }))),
);

it.live("a disclosed site_call is verified only when every approved field came back", () =>
  Effect.gen(function* () {
    const run = (pageBody: unknown) =>
      Effect.gen(function* () {
        const tools = yield* SiteTools;
        yield* tools.store.saveEndpoint(
          endpoint({ responseSchema: mergeSchemaInto(null, listing) as never }),
        );
        yield* tools.markRead("ep_1" as never, true);
        yield* tools.setDisclosure("ep_1" as never, [{ path: "items[].name", type: "string" }]);
        const result = yield* tools.call(caller, {} as never, {
          tool: "example.listContacts",
          args: {},
        });
        const [stored] = yield* tools.review(ORIGIN);
        return { result, status: stored!.endpoint.verification.status };
      }).pipe(Effect.scoped, Effect.provide(harness({ actions: [], pageBody })));
    const covered = yield* run({ items: [{ name: "Ada" }], flags: { hiv: true } });
    expect(covered.status).toBe("verified");
    expect(covered.result.body).toEqual({ items: [{ name: "Ada" }] });
    expect((yield* run({ items: [], flags: { hiv: true } })).status).toBe("unverified");
  }),
);

it.live("a stored read label on an unverified GET still runs at submit until Will marks it", () => {
  const actions: AgentAction[] = [];
  return Effect.gen(function* () {
    const tools = yield* SiteTools;
    yield* tools.store.saveEndpoint(
      endpoint({
        id: "ep_doit" as never,
        name: "example.doit" as never,
        pathTemplate: "/api/doit" as never,
        responseSchema: { type: "object" } as never,
      }),
    );
    yield* tools.call(caller, {} as never, { tool: "example.doit", args: {} });
    yield* tools.overrideRisk("ep_doit" as never, "read");
    yield* tools.call(caller, {} as never, { tool: "example.doit", args: {} });
    expect(actions.map((action) => action.risk)).toEqual(["submit", "read"]);
  }).pipe(Effect.scoped, Effect.provide(harness({ actions, pageBody: {} })));
});

it.live("site_call runs at the call's risk floor, not the stored label", () => {
  const actions: AgentAction[] = [];
  return Effect.gen(function* () {
    const tools = yield* SiteTools;
    yield* tools.store.saveEndpoint(
      endpoint({
        id: "ep_gql" as never,
        name: "example.graphql" as never,
        pathTemplate: "/graphql" as never,
        querySchema: { type: "object", properties: { query: { type: "string" } } } as never,
        responseSchema: { type: "object" } as never,
      }),
    );
    yield* tools.store.saveEndpoint(
      endpoint({
        id: "ep_post" as never,
        name: "example.createNote" as never,
        method: "POST",
        pathTemplate: "/v1/notes" as never,
        risk: "read",
        riskOverriddenByWill: true,
      }),
    );
    yield* tools.call(caller, {} as never, {
      tool: "example.graphql",
      args: { query: "mutation { deleteContact(id: 1) { id } }" },
    });
    yield* tools.call(caller, {} as never, { tool: "example.createNote", args: { body: "x" } });
    expect(actions.map((action) => action.risk)).toEqual(["destructive", "submit"]);
  }).pipe(Effect.scoped, Effect.provide(harness({ actions })));
});

it.live("a risk override never lowers an endpoint below its floor", () => {
  const actions: AgentAction[] = [];
  return Effect.gen(function* () {
    const tools = yield* SiteTools;
    yield* tools.store.saveEndpoint(endpoint({ method: "POST", risk: "submit" }));
    yield* tools.overrideRisk("ep_1" as never, "read");
    const [row] = yield* tools.list(ORIGIN);
    expect(row!.risk).toBe("submit");
    expect(row!.riskOverriddenByWill).toBe(true);
  }).pipe(Effect.scoped, Effect.provide(harness({ actions })));
});

it.live("listing and teaching run through the action pipeline", () => {
  const actions: AgentAction[] = [];
  return Effect.gen(function* () {
    const tools = yield* SiteTools;
    yield* tools.store.saveEndpoint(endpoint({}));
    const listed = yield* tools.listFor(caller, ORIGIN);
    expect(listed).toHaveLength(1);
    yield* tools.teach(caller, "tab_1" as never, true);
    expect(yield* tools.isTaught(ORIGIN)).toBe(true);
    expect(actions.map((action) => [action.toolName, action.risk, action.target._tag])).toEqual([
      ["site_tools", "read", "None"],
      ["site_teach", "submit", "Tab"],
    ]);
    const refused = yield* tools.teach(caller, "tab_2" as never, true).pipe(Effect.flip);
    expect(refused.code).toBe("not_lent_to_caller");
    expect(actions).toHaveLength(2);
  }).pipe(Effect.scoped, Effect.provide(harness({ actions })));
});

it.live("a stopped or refused pipeline leaves capture off", () => {
  const actions: AgentAction[] = [];
  return Effect.gen(function* () {
    const tools = yield* SiteTools;
    const failure = yield* tools.teach(caller, "tab_1" as never, true).pipe(Effect.flip);
    expect(failure.code).toBe("stopped_by_user");
    expect(yield* tools.isTaught(ORIGIN)).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(harness({ actions, refuse: new Set(["site_teach"]) })));
});

it.live("ingested GETs stay submit until Will marks them read in the review", () => {
  const actions: AgentAction[] = [];
  return Effect.gen(function* () {
    const tools = yield* SiteTools;
    yield* tools.setTaught(ORIGIN, true);
    const pageLoad = {
      method: "GET" as const,
      url: `${ORIGIN}/v1/feed`,
      requestHeaders: [],
      requestBody: null,
      responseStatus: 200,
      responseBody: { total: 0 },
      navRead: true,
    };
    for (let load = 0; load < 3; load++)
      yield* tools.ingestBatch({
        origin: ORIGIN as never,
        tabId: "tab_1",
        samples: [pageLoad, pageLoad] as never,
      });
    const [learned] = yield* tools.list(ORIGIN);
    expect(learned!.risk).toBe("submit");
    expect(yield* tools.markRead(learned!.id, true)).toBe(true);
    expect((yield* tools.list(ORIGIN))[0]!.risk).toBe("read");
    yield* tools.markRead(learned!.id, false);
    expect((yield* tools.list(ORIGIN))[0]!.risk).toBe("submit");
  }).pipe(Effect.scoped, Effect.provide(harness({ actions })));
});

it.live("words stay placeholders until Will names them, and a wrong name is refused", () => {
  const actions: AgentAction[] = [];
  return Effect.gen(function* () {
    const tools = yield* SiteTools;
    yield* tools.setTaught(ORIGIN, true);
    const captured = (url: string) => {
      const pending = onRequest(
        { requestId: "r", type: "Fetch", request: { method: "GET", url, headers: {} } },
        tools.ledger,
      )!;
      pending.status = 200;
      return finishExchange(pending, { total: 3, items: [{ title: "x" }] }, [], tools.ledger)!;
    };
    const first = captured(`${ORIGIN}/users/42/invoices`);
    expect(first.url).not.toContain("users");
    expect(first.url).not.toContain("invoices");
    yield* tools.ingestBatch({
      origin: ORIGIN as never,
      tabId: "tab_1",
      samples: [first] as never,
    });
    const [before] = yield* tools.review(ORIGIN);
    const segments = before!.unnamed.filter((part) => part.kind === "segment");
    expect(segments).toHaveLength(2);
    expect(before!.unnamed.some((part) => part.where.includes("response"))).toBe(true);
    const usersPlaceholder = before!.endpoint.pathTemplate.split("/")[1]!;
    expect(yield* tools.nameWord(ORIGIN, usersPlaceholder, "accounts")).toEqual({
      ok: false,
      reason: "mismatch",
    });
    expect(yield* tools.nameWord(ORIGIN, usersPlaceholder, "users")).toMatchObject({ ok: true });
    const config = yield* tools.tapConfig;
    expect(config.structural[ORIGIN]!.segments).toEqual(["users"]);
    const [after] = yield* tools.review(ORIGIN);
    expect(after!.endpoint.pathTemplate.startsWith("/users/{userId}/")).toBe(true);
    expect(after!.unnamed.filter((part) => part.kind === "segment")).toHaveLength(1);
    expect(captured(`${ORIGIN}/users/7/invoices`).url).toContain("/users/");
    const refused = yield* tools
      .call(caller, {} as never, { tool: after!.endpoint.name, args: { userId: "7" } })
      .pipe(Effect.flip);
    expect(String(refused.message)).toContain("not been named");
  }).pipe(Effect.scoped, Effect.provide(harness({ actions })));
});

it.live("a site skill's page controls round-trip per origin and are null until set", () =>
  Effect.gen(function* () {
    const tools = yield* SiteTools;
    expect(yield* tools.pageControls(ORIGIN)).toBeNull();
    const controls = {
      moneyControls: ["Publish campaign"],
      messageControls: ["Reply to customer"],
      sendShortcuts: ["Alt+Enter"],
    };
    yield* tools.setPageControls(`${ORIGIN}/`, controls);
    expect(yield* tools.pageControls(ORIGIN)).toEqual(controls);
    expect(yield* tools.pageControls("https://other.example.test")).toBeNull();
  }).pipe(Effect.scoped, Effect.provide(harness({ actions: [] }))),
);
