import {
  ActionStepId,
  ActionTarget,
  AgentKey,
  AgentRunId,
  BrowserOrigin,
  EnvironmentId,
  Postcondition,
  ProviderInstanceId,
  RUNS_HTTP_PREFIX,
  SiteManualEdit,
  ThreadId,
  UndoCapture,
  WheelhouseMachine,
  type RunState,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { HttpRouter, HttpServerRequest } from "effect/http";

import * as PreviewAutomationBroker from "../../mcp/PreviewAutomationBroker.ts";
import type { AgentCaller } from "../browser/agents/AgentControl.ts";
import { browserToolFailure, type BrowserToolFailure } from "../browser/agents/errors.ts";
import type { McpThreadInvocationScope } from "../../mcp/McpInvocationContext.ts";
import { desktopOnly } from "../http/routeAuth.ts";
import { json, readBody } from "../secrets/http.ts";
import { RunService, type RunControl } from "./RunService.ts";

const failure = (area: string) => (error: unknown) =>
  Effect.succeed(json({ error: area, message: String(error) }, 500));

const runId = Effect.map(HttpRouter.params, (params) => AgentRunId.make(params.runId ?? ""));

const StartBody = Schema.Struct({
  title: Schema.String,
  agent: AgentKey,
  machine: WheelhouseMachine,
  environmentId: EnvironmentId,
  threadId: Schema.NullOr(ThreadId),
  declaredOrigins: Schema.Array(BrowserOrigin),
  plan: Schema.optional(
    Schema.Array(
      Schema.Struct({
        title: Schema.String,
        target: ActionTarget,
        postcondition: Schema.NullOr(Postcondition),
      }),
    ),
  ),
});

const startRoute = HttpRouter.add(
  "POST",
  RUNS_HTTP_PREFIX,
  desktopOnly(
    readBody(StartBody).pipe(
      Effect.flatMap((body) =>
        Option.isNone(body)
          ? Effect.succeed(json({ error: "bad_request" }, 400))
          : RunService.pipe(
              Effect.flatMap((runs) =>
                runs.start({
                  ...body.value,
                  plan: body.value.plan ?? [],
                  threadId: body.value.threadId ?? null,
                }),
              ),
              Effect.map((run) => json(run, 201)),
              Effect.catch(failure("start")),
            ),
      ),
    ),
  ),
);

const listRoute = HttpRouter.add(
  "GET",
  RUNS_HTTP_PREFIX,
  desktopOnly(
    RunService.pipe(
      Effect.flatMap((runs) => runs.list),
      Effect.map((runs) => json({ runs })),
      Effect.catch(failure("list")),
    ),
  ),
);

const detailRoute = HttpRouter.add(
  "GET",
  `${RUNS_HTTP_PREFIX}/:runId`,
  desktopOnly(
    Effect.gen(function* () {
      const id = yield* runId;
      const runs = yield* RunService;
      const [summary, steps, receipt, checkpoint] = yield* Effect.all([
        runs.get(id),
        runs.steps(id),
        runs.receipt(id),
        runs.checkpoint(id),
      ]);
      return summary
        ? json({ summary, steps, receipt, checkpoint })
        : json({ error: "not_found" }, 404);
    }).pipe(Effect.catch(failure("detail"))),
  ),
);

const FinishBody = Schema.Struct({ state: Schema.Literals(["finished", "failed", "stopped"]) });
const finishRoute = HttpRouter.add(
  "POST",
  `${RUNS_HTTP_PREFIX}/:runId/finish`,
  desktopOnly(
    Effect.gen(function* () {
      const body = yield* readBody(FinishBody);
      if (Option.isNone(body)) return json({ error: "bad_request" }, 400);
      const runs = yield* RunService;
      const receipt = yield* runs.finish(
        yield* runId,
        body.value.state as Extract<RunState, "finished" | "failed" | "stopped">,
      );
      return json({ receipt });
    }).pipe(Effect.catch(failure("finish"))),
  ),
);

const ControlBody = Schema.Struct({
  control: Schema.Literals(["pause", "resume", "step", "skip"]),
});
const controlRoute = HttpRouter.add(
  "POST",
  `${RUNS_HTTP_PREFIX}/:runId/control`,
  desktopOnly(
    Effect.gen(function* () {
      const body = yield* readBody(ControlBody);
      if (Option.isNone(body)) return json({ error: "bad_request" }, 400);
      const runs = yield* RunService;
      return json({ ok: yield* runs.control(yield* runId, body.value.control as RunControl) });
    }).pipe(Effect.catch(failure("control"))),
  ),
);

const scrubRoute = HttpRouter.add(
  "GET",
  `${RUNS_HTTP_PREFIX}/:runId/scrub`,
  desktopOnly(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const step = Number(new URL(request.url, "http://localhost").searchParams.get("step") ?? 1);
      const runs = yield* RunService;
      return json({ position: yield* runs.scrub(yield* runId, step) });
    }).pipe(Effect.catch(failure("scrub"))),
  ),
);

const makeReplayRoute = HttpRouter.add(
  "POST",
  `${RUNS_HTTP_PREFIX}/:runId/replay`,
  desktopOnly(
    Effect.gen(function* () {
      const runs = yield* RunService;
      const script = yield* runs.makeReplay(yield* runId);
      return json({ script }, script ? 201 : 404);
    }).pipe(Effect.catch(failure("replay"))),
  ),
);

const sopRoute = HttpRouter.add(
  "POST",
  `${RUNS_HTTP_PREFIX}/:runId/sop`,
  desktopOnly(
    Effect.gen(function* () {
      const runs = yield* RunService;
      return json({ draft: yield* runs.draftSop(yield* runId) }, 201);
    }).pipe(Effect.catch(failure("sop"))),
  ),
);

const manualRoute = HttpRouter.add(
  "GET",
  `${RUNS_HTTP_PREFIX}/manuals/:origin`,
  desktopOnly(
    Effect.gen(function* () {
      const params = yield* HttpRouter.params;
      const origin = decodeURIComponent(params.origin ?? "");
      const runs = yield* RunService;
      return json({ manual: yield* runs.manual(origin as never) });
    }).pipe(Effect.catch(failure("manual"))),
  ),
);

const editManualRoute = HttpRouter.add(
  "POST",
  `${RUNS_HTTP_PREFIX}/manuals`,
  desktopOnly(
    Effect.gen(function* () {
      const body = yield* readBody(SiteManualEdit);
      if (Option.isNone(body)) return json({ error: "bad_request" }, 400);
      const runs = yield* RunService;
      yield* runs.editManual(body.value);
      return json({ ok: true }, 201);
    }).pipe(Effect.catch(failure("manual_edit"))),
  ),
);

const scriptsRoute = HttpRouter.add(
  "GET",
  `${RUNS_HTTP_PREFIX}/replays`,
  desktopOnly(
    RunService.pipe(
      Effect.flatMap((runs) => runs.scripts),
      Effect.map((scripts) => json({ scripts })),
      Effect.catch(failure("scripts")),
    ),
  ),
);

const UndoBody = Schema.Struct({ stepId: ActionStepId });
const undoRoute = HttpRouter.add(
  "POST",
  `${RUNS_HTTP_PREFIX}/:runId/undo`,
  desktopOnly(
    Effect.gen(function* () {
      const body = yield* readBody(UndoBody);
      if (Option.isNone(body)) return json({ error: "bad_request" }, 400);
      const id = yield* runId;
      const runs = yield* RunService;
      const summary = yield* runs.get(id);
      if (!summary?.threadId) return json({ error: "undo_needs_agent_thread" }, 409);
      const threadId = summary.threadId;
      const scope: McpThreadInvocationScope = {
        environmentId: summary.environmentId,
        capabilities: new Set(["preview"]),
        issuedAt: yield* Clock.currentTimeMillis,
        requestNamespace: `mission:${id}`,
        client: undefined,
        thread: {
          threadId,
          providerInstanceId: ProviderInstanceId.make("pi"),
          providerSessionId: id,
        },
      };
      const caller: AgentCaller = {
        principal: {
          _tag: "Thread",
          threadId,
          environmentId: summary.environmentId,
          providerInstanceId: null,
        },
        display: { label: "Mission control", providerKind: null, environmentInitial: "M" },
        environmentId: summary.environmentId,
        readOnly: false,
      };
      const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
      const result = yield* runs.undo(caller, body.value.stepId, {
        action: (original, capture) => ({
          stepId: ActionStepId.make(`undo:${SecureRandom.uuidV4Unsafe()}`),
          runId: original.action.runId,
          agent: original.action.agent,
          toolName: capture._tag === "Url" ? "browser_navigate" : "browser_fill",
          operation: "undo",
          target: original.action.target,
          risk: capture._tag === "Url" ? "navigate" : "input",
          reversibility: "reversible",
          argsRedacted: {},
          preview: null,
          declaredOrigins: original.action.declaredOrigins,
          requestedAt: DateTime.formatIso(DateTime.nowUnsafe()),
        }),
        execute: (capture: UndoCapture, authorized): Effect.Effect<void, BrowserToolFailure> => {
          if (capture._tag === "Url") {
            return broker
              .invoke({
                scope,
                operation: "navigate",
                input: { url: capture.url },
                tabId: authorized.tabId ?? capture.tabId,
              })
              .pipe(
                Effect.mapError((error) =>
                  browserToolFailure("browser_unavailable", String(error)),
                ),
              );
          }
          if (capture._tag === "FormValues") {
            return Effect.forEach(capture.fields, (field) =>
              broker
                .invoke({
                  scope,
                  operation: "type",
                  input: { selector: field.locator, text: field.value, clear: true },
                  tabId: authorized.tabId ?? capture.tabId,
                })
                .pipe(
                  Effect.mapError((error) =>
                    browserToolFailure("browser_unavailable", String(error)),
                  ),
                ),
            ).pipe(Effect.asVoid);
          }
          return Effect.fail(
            browserToolFailure(
              "invalid_request",
              `Undo ${capture._tag} needs its original site or native tool.`,
            ),
          );
        },
      });
      return json({ undone: result });
    }).pipe(Effect.catch(failure("undo"))),
  ),
);

export const layerRoutes = Layer.mergeAll(
  startRoute,
  listRoute,
  finishRoute,
  controlRoute,
  scrubRoute,
  makeReplayRoute,
  sopRoute,
  manualRoute,
  editManualRoute,
  scriptsRoute,
  undoRoute,
  detailRoute,
);
