/**
 * The `human_ask` handler: one question to Will, run through the action pipeline so Stop, the
 * audit row and the run timeline apply to it like any other agent action.
 */
import { ActionStepId, type AgentAction, type JsonValue } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { ActionPipeline } from "../actions/ActionPipeline.ts";
import { browserToolFailure } from "../browser/agents/errors.ts";
import { agentKeyOf, resolveCaller } from "./caller.ts";
import { HumanService } from "./HumanService.ts";
import { HUMAN_ASK_DEFAULT_TIMEOUT_MS, HumanToolkit } from "./tools.ts";

const iso = (milliseconds: number) => DateTime.formatIso(DateTime.makeUnsafe(milliseconds));
const randomId = () => SecureRandom.uuidV4Unsafe().replaceAll("-", "");

const handlers = {
  human_ask: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("human_ask");
      const pipeline = yield* ActionPipeline;
      const human = yield* HumanService;
      const timeoutMs = input.timeoutMs ?? HUMAN_ASK_DEFAULT_TIMEOUT_MS;
      const urgency = input.urgency ?? "normal";
      const action: AgentAction = {
        stepId: ActionStepId.make(`step_${randomId()}`),
        runId: input.runId ?? null,
        agent: agentKeyOf(caller),
        toolName: "human_ask",
        operation: "human_ask",
        target:
          input.tabId === undefined
            ? { _tag: "None" }
            : { _tag: "Tab", tabId: input.tabId, origin: input.origin ?? null },
        risk: "read",
        reversibility: "reversible",
        // The question and its options are not secrets, but the answer is not logged either.
        argsRedacted: {
          kind: input.kind._tag,
          urgency,
          timeoutMs,
        } as Record<string, JsonValue>,
        preview: null,
        declaredOrigins: input.origin === undefined ? [] : [input.origin],
        requestedAt: iso(yield* Clock.currentTimeMillis) as never,
      };
      return yield* pipeline.run(caller, action, (authorized) =>
        human
          .ask({
            question: input.question,
            kind: input.kind,
            default: input.default,
            timeoutMs,
            urgency,
            agent: action.agent,
            runId: input.runId ?? null,
            origin: input.origin ?? null,
            tabId: input.tabId ?? null,
            threadId: authorized.threadId,
            risk: "read",
            allowPreAnswer: false,
            picks: input.picks ?? null,
          })
          .pipe(Effect.mapError((error) => browserToolFailure("invalid_request", String(error)))),
      );
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof HumanToolkit.tools>;

export const layerTools = McpToolAccess.toLayer(HumanToolkit, handlers);
