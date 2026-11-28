import { expect, it } from "@effect/vitest";
import { NodeHttpServer } from "@effect/platform-node";
import {
  type AgentAction,
  type AgentRunId,
  ApprovalGrant,
  EnvironmentId,
  PreviewTabId,
  RUNS_HTTP_PREFIX,
  type StepRecord,
  ThreadId,
} from "@t3tools/contracts";
import { Clock } from "effect";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest, HttpRouter } from "effect/http";

import {
  EnvironmentAuth,
  ServerAuthMissingCredentialError,
  type AuthenticatedSession,
} from "../../auth/EnvironmentAuth.ts";
import { PreviewAutomationBroker } from "../../mcp/PreviewAutomationBroker.ts";
import * as ActionPipeline from "../actions/ActionPipeline.ts";
import { ApprovalLedger, layerMemory as approvalLedgerLayer } from "../actions/ApprovalLedger.ts";
import { AgentControl } from "../browser/agents/AgentControl.ts";
import { makeRunRegistry, MissionRunRegistry } from "../mission/MissionRunRegistry.ts";
import { layerRoutes as routes } from "./routes.ts";
import { layer as runLayer, RunService } from "./RunService.ts";
import { openForTest as storeLayer } from "./RunStore.ts";

const environmentId = EnvironmentId.make("env-http-fixture");
const threadId = ThreadId.make("thread-http-fixture");
const session: AuthenticatedSession = {
  sessionId: "run-http-fixture" as AuthenticatedSession["sessionId"],
  subject: "desktop-bootstrap",
  method: "bearer-access-token",
  scopes: ["preview:operate"],
};

const stepRecord = (
  runId: AgentRunId,
  stepId: string,
  index: number,
  undo: StepRecord["undo"],
): StepRecord => {
  const action: AgentAction = {
    stepId: stepId as AgentAction["stepId"],
    runId,
    agent: "thread:thread-http-fixture" as AgentAction["agent"],
    toolName: "browser_click",
    operation: "click",
    target: {
      _tag: "Tab",
      tabId: PreviewTabId.make("http-fixture-tab"),
      origin: "https://fixture.test",
    },
    risk: "submit",
    reversibility: "reversible",
    argsRedacted: {},
    preview: null,
    declaredOrigins: ["https://fixture.test"],
    requestedAt: "2026-11-17T12:00:00.000Z",
  };
  return {
    action,
    index,
    decision: { verdict: "allow", reason: "covered-by-grant", grantId: null },
    outcome: { _tag: "Succeeded", verification: "passed" },
    postcondition: null,
    undo,
    network: [],
    beforeThumbnail: null,
    afterThumbnail: null,
    speed: "normal",
    startedAt: "2026-11-17T12:00:00.000Z",
    finishedAt: "2026-11-17T12:00:00.100Z",
  };
};

const decodeApprovalGrant = Schema.decodeUnknownSync(ApprovalGrant);
const invocations: Array<{
  readonly operation: string;
  readonly input: unknown;
  readonly tabId: PreviewTabId | undefined;
}> = [];
const controlLayer = Layer.mock(AgentControl)({
  guard: (caller, call, run) =>
    run({
      tabId: call.tabId,
      threadId:
        caller.principal._tag === "Thread"
          ? caller.principal.threadId
          : caller.principal.mirrorThreadId,
    }),
  onStopAll: () => Effect.void,
});
const pipelineLayer = ActionPipeline.layer.pipe(
  Layer.provideMerge(approvalLedgerLayer),
  Layer.provideMerge(controlLayer),
);
const runDependencies = Layer.mergeAll(
  storeLayer,
  pipelineLayer,
  Layer.effect(MissionRunRegistry, makeRunRegistry),
);
const services = Layer.mergeAll(
  runLayer.pipe(Layer.provideMerge(runDependencies)),
  pipelineLayer,
  Layer.mock(PreviewAutomationBroker)({
    invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) => {
      invocations.push({
        operation: request.operation,
        input: request.input,
        tabId: request.tabId,
      });
      return Effect.succeed({ observation: {} }) as Effect.Effect<A>;
    },
  }),
  Layer.mock(EnvironmentAuth)({
    authenticateHttpRequest: (request) =>
      Effect.suspend(() => {
        if (request.headers.authorization === "Bearer desktop-fixture")
          return Effect.succeed(session);
        if (request.headers.authorization === "Bearer generic-fixture") {
          return Effect.succeed({ ...session, subject: "another-subject" });
        }
        if (request.headers.cookie === "session=fixture") {
          return Effect.succeed({ ...session, method: "browser-session-cookie" });
        }
        return Effect.fail(new ServerAuthMissingCredentialError({}));
      }),
  }),
);
const appLayer = HttpRouter.serve(routes, {
  disableListenLog: true,
  disableLogger: true,
}).pipe(Layer.provideMerge(services), Layer.provideMerge(NodeHttpServer.layerTest));

it.live("serves run HTTP and restores undo captures with the current broker scope", () =>
  Effect.gen(function* () {
    const anonymous = yield* HttpClient.HttpClient;
    expect((yield* anonymous.get(RUNS_HTTP_PREFIX)).status).toBe(401);
    const anotherSubject = yield* anonymous.execute(
      HttpClientRequest.get(RUNS_HTTP_PREFIX).pipe(
        HttpClientRequest.setHeader("authorization", "Bearer generic-fixture"),
      ),
    );
    expect(anotherSubject.status).toBe(403);
    expect(yield* anotherSubject.json).toMatchObject({ error: "desktop_required" });
    const cookieSession = yield* anonymous.execute(
      HttpClientRequest.get(RUNS_HTTP_PREFIX).pipe(
        HttpClientRequest.setHeader("cookie", "session=fixture"),
      ),
    );
    expect(cookieSession.status).toBe(403);
    expect(yield* cookieSession.json).toMatchObject({ error: "bearer_required" });
    const client = anonymous.pipe(
      HttpClient.mapRequest(HttpClientRequest.setHeader("authorization", "Bearer desktop-fixture")),
    );
    const runs = yield* RunService;
    const ledger = yield* ApprovalLedger;
    const executeWithPacing = <A, E>(request: Effect.Effect<A, E>) =>
      request.pipe(
        Effect.timeout(Duration.seconds(10)),
        Effect.tapError((error) =>
          Effect.gen(function* () {
            const [approvals, steps] = yield* Effect.all([ledger.list, runs.steps(runId)]);
            return yield* Effect.die(
              new Error(
                JSON.stringify({
                  error: String(error),
                  pending: approvals.pending.map((item) => ({
                    stepId: item.action.stepId,
                    tool: item.action.toolName,
                  })),
                  steps: steps.map((item) => ({
                    stepId: item.action.stepId,
                    index: item.index,
                    outcome: item.outcome._tag,
                  })),
                  invocations,
                }),
              ),
            );
          }),
        ),
      );
    const request = HttpClientRequest.post(RUNS_HTTP_PREFIX).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        title: "HTTP fixture",
        agent: "thread:thread-http-fixture",
        machine: "lewis",
        environmentId,
        threadId,
        declaredOrigins: ["https://fixture.test"],
      }),
    );
    const started = yield* client
      .execute(request)
      .pipe(Effect.flatMap((response) => response.json));
    expect(started).toMatchObject({ title: "HTTP fixture", state: "working" });
    const runId = (started as { readonly runId: AgentRunId }).runId;
    const list = yield* client
      .get(RUNS_HTTP_PREFIX)
      .pipe(Effect.flatMap((response) => response.json));
    expect(list).toMatchObject({ runs: [{ runId }] });
    const finished = yield* client
      .execute(
        HttpClientRequest.post(`${RUNS_HTTP_PREFIX}/${runId}/finish`).pipe(
          HttpClientRequest.bodyJsonUnsafe({ state: "finished" }),
        ),
      )
      .pipe(Effect.flatMap((response) => response.json));
    expect(finished).toMatchObject({ receipt: { runId, canMakeReplay: false } });
    const samples = [
      stepRecord(runId, "http-url-step", 0, {
        _tag: "Url",
        tabId: PreviewTabId.make("http-fixture-tab"),
        url: "https://fixture.test/before",
      }),
      stepRecord(runId, "http-form-step", 1, {
        _tag: "FormValues",
        tabId: PreviewTabId.make("http-fixture-tab"),
        fields: [{ locator: "#customer", value: "fixture-42" }],
      }),
      stepRecord(runId, "http-native-step", 2, {
        _tag: "NativeValue",
        window: "window-fixture" as never,
        ref: "field",
        before: "before",
      }),
    ] as const;
    yield* Effect.forEach(samples, (step) => runs.appendStep(runId, step));
    yield* ledger.put(
      decodeApprovalGrant({
        id: "grant-http-fixture",
        effect: "allow",
        agent: { _tag: "Agent", agent: samples[0].action.agent },
        site: { _tag: "Sites", origins: ["https://fixture.test"] },
        coverage: { _tag: "Classes", classes: ["navigate", "input"] },
        window: { _tag: "Run", runId },
        createdAt: "2026-11-17T12:00:00.000Z",
        createdOn: "t3",
        revokedAt: null,
      }),
    );
    const decidedAt = yield* Clock.currentTimeMillis;
    expect(
      ledger.decide(
        { ...samples[0].action, risk: "navigate", operation: "undo" },
        {
          nowMs: decidedAt,
          personaId: null,
          recipient: null,
        },
      ).verdict,
    ).toBe("allow");
    for (const stepId of ["http-url-step", "http-form-step"]) {
      const response = yield* executeWithPacing(
        client.execute(
          HttpClientRequest.post(`${RUNS_HTTP_PREFIX}/${runId}/undo`).pipe(
            HttpClientRequest.bodyJsonUnsafe({ stepId }),
          ),
        ),
      ).pipe(Effect.flatMap((result) => result.json));
      expect(response).toEqual({ undone: true });
    }
    expect(invocations).toEqual([
      {
        operation: "navigate",
        input: { url: "https://fixture.test/before" },
        tabId: PreviewTabId.make("http-fixture-tab"),
      },
      {
        operation: "type",
        input: { selector: "#customer", text: "fixture-42", clear: true },
        tabId: PreviewTabId.make("http-fixture-tab"),
      },
    ]);
    const unsupported = yield* executeWithPacing(
      client.execute(
        HttpClientRequest.post(`${RUNS_HTTP_PREFIX}/${runId}/undo`).pipe(
          HttpClientRequest.bodyJsonUnsafe({ stepId: "http-native-step" }),
        ),
      ),
    );
    expect(unsupported.status).toBe(500);
    expect(invocations).toHaveLength(2);
    const checkpoint = yield* runs.checkpoint(runId);
    expect(checkpoint?.url).toBe("https://fixture.test");
    const scrubbed = yield* client
      .get(`${RUNS_HTTP_PREFIX}/${runId}/scrub?step=1`)
      .pipe(Effect.flatMap((response) => response.json));
    expect(scrubbed).toMatchObject({ position: { stepNumber: 1 } });
  }).pipe(Effect.provide(appLayer), Effect.scoped),
);
