import { describe, expect, it } from "@effect/vitest";
import { FILES_AREA } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { makeAreaBridge } from "./areaRegistry.ts";

describe("wave 2 area bridge", () => {
  it.effect("dispatches decoded input to the lane handler and encodes its output", () =>
    Effect.gen(function* () {
      const sent: Array<{ channel: string; payload: unknown }> = [];
      const bridge = makeAreaBridge((channel, payload) =>
        Effect.sync(() => void sent.push({ channel, payload })),
      );
      yield* bridge.register(FILES_AREA, {
        clients: () => Effect.succeed([{ slug: "acme" as never, name: "Acme Corp" }]),
      });
      const clients = yield* bridge.dispatch({
        area: "files",
        method: "clients",
        input: undefined,
      });
      expect(clients).toEqual([{ slug: "acme", name: "Acme Corp" }]);
      yield* bridge.emit(FILES_AREA, "downloadPlaced", {
        path: "/tmp/wheelhouse-files/acme/General/Other/2026-11-17 report.pdf",
        client: "acme" as never,
        project: null,
        kind: "Other",
        reason: "intent",
        origin: null,
        placedAt: "2026-11-17T12:00:00.000Z" as never,
      });
      expect(sent).toEqual([
        {
          channel: "slp-browser:area-event",
          payload: {
            area: "files",
            event: "downloadPlaced",
            payload: {
              path: "/tmp/wheelhouse-files/acme/General/Other/2026-11-17 report.pdf",
              client: "acme",
              project: null,
              kind: "Other",
              reason: "intent",
              origin: null,
              placedAt: "2026-11-17T12:00:00.000Z",
            },
          },
        },
      ]);
    }),
  );

  it.effect("refuses unknown areas, unregistered methods and bad input", () =>
    Effect.gen(function* () {
      const bridge = makeAreaBridge(() => Effect.void);
      yield* bridge.register(FILES_AREA, { reveal: () => Effect.void });
      const outcome = (raw: unknown) =>
        bridge
          .dispatch(raw)
          .pipe(Effect.match({ onFailure: (error) => error._tag, onSuccess: () => "ok" }));
      expect(yield* outcome({ area: "nope", method: "reveal", input: {} })).toBe("SchemaError");
      expect(yield* outcome({ area: "files", method: "clients", input: undefined })).toBe(
        "AreaNotRegisteredError",
      );
      expect(yield* outcome({ area: "files", method: "reveal", input: { path: 123 } })).toBe(
        "SchemaError",
      );
      expect(
        yield* outcome({ area: "files", method: "reveal", input: { path: "/tmp/file.pdf" } }),
      ).toBe("ok");
    }),
  );
});
