import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { TIDY_AREA } from "@t3tools/contracts";

import { SlpBrowserStore } from "../browser/store/BrowserStore.ts";
import { AreaHandlerError, WheelhouseAreaBridge } from "../areas/areaRegistry.ts";
import { TidyService } from "./TidyService.ts";
import { heuristicProposal, type TidyProposer } from "./TidyProposer.ts";

const areaError = (method: string) => (cause: unknown) =>
  new AreaHandlerError({ area: "tidy", method, message: String(cause) });

/**
 * smart tidy. The proposer is the deterministic one until
 * the model router is wired to a completion function; the service validates whatever a model
 * returns against the real item set, so a bad answer changes nothing.
 */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const store = yield* SlpBrowserStore;
    const bridge = yield* WheelhouseAreaBridge;

    const proposer: TidyProposer = {
      propose: (candidates) => Effect.succeed(heuristicProposal(candidates)),
    };
    const service = new TidyService(store, proposer);

    yield* bridge.register(TIDY_AREA, {
      propose: () => service.propose().pipe(Effect.mapError(areaError("propose"))),
      apply: (proposal) => service.apply(proposal).pipe(Effect.mapError(areaError("apply"))),
      undo: (entries) => service.undo(entries).pipe(Effect.mapError(areaError("undo"))),
    });
  }),
);
