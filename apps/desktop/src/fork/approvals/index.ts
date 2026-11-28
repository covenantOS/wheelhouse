import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  APPROVALS_AREA,
  APPROVALS_HTTP_PREFIX,
  ApprovalGrant,
  ListApprovalsResult,
} from "@t3tools/contracts";

import { AgentLink, AgentLinkError, layerAgentLink } from "../browser/agents/AgentLeaseRegistry.ts";
import { AreaHandlerError, WheelhouseAreaBridge } from "../areas/areaRegistry.ts";

const ServerFailure = Schema.Struct({ message: Schema.String });
const decodeServerFailure = Schema.decodeUnknownOption(ServerFailure);
const isAgentLinkError = Schema.is(AgentLinkError);
const decodeList = Schema.decodeUnknownEffect(ListApprovalsResult);
const decodeGrant = Schema.decodeUnknownEffect(ApprovalGrant);

const failure = (method: string) => (cause: unknown) => {
  const server = isAgentLinkError(cause) ? decodeServerFailure(cause.cause) : Option.none();
  const message = Option.match(server, {
    onNone: () => "The approval server did not answer. Try again.",
    onSome: (body) => body.message,
  });
  return new AreaHandlerError({ area: "approvals", method, message });
};

const route = (path: string) => `${APPROVALS_HTTP_PREFIX}${path}`;

/**
 * the approvals area. The desktop holds the bearer, so the
 * renderer's list, answer, mode, revoke, end-all and settings calls go through the server's
 * approval routes; the server's ledger stays the single source of truth.
 */
export const registerApprovalsArea = Layer.effectDiscard(
  Effect.gen(function* () {
    const link = yield* AgentLink;
    const bridge = yield* WheelhouseAreaBridge;

    yield* bridge.register(APPROVALS_AREA, {
      list: () =>
        link.get(route("")).pipe(Effect.flatMap(decodeList), Effect.mapError(failure("list"))),
      answer: (input) =>
        link.post(route("/answer"), input).pipe(Effect.asVoid, Effect.mapError(failure("answer"))),
      startMode: (input) =>
        link
          .post(route("/modes"), input)
          .pipe(Effect.flatMap(decodeGrant), Effect.mapError(failure("startMode"))),
      revoke: (input) =>
        link.post(route("/revoke"), input).pipe(Effect.asVoid, Effect.mapError(failure("revoke"))),
      endAllWindows: () =>
        link
          .post(route("/end-all"), {})
          .pipe(Effect.asVoid, Effect.mapError(failure("endAllWindows"))),
      updateSettings: (input) =>
        link
          .post(route("/settings"), input)
          .pipe(Effect.asVoid, Effect.mapError(failure("updateSettings"))),
    });
  }),
);

export const layer = registerApprovalsArea.pipe(Layer.provideMerge(layerAgentLink));
