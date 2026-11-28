import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { BUNDLED_PRELUDES } from "./bundledPreludes.ts";
import { makeFabricService } from "./FabricService.ts";
import { BUILT_IN_PERSONAS, loadPersonas } from "./personas.ts";

it.layer(NodeServices.layer)("preludes", (describe) => {
  describe.effect(
    "the server carries every prelude byte for byte (keep bundledPreludes.ts synced with fork/preludes)",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const preludes = path.resolve(import.meta.dirname, "../../../../../fork/preludes");
        const files = (yield* fs.readDirectory(preludes)).filter(
          (name) => name.endsWith(".md") && name !== "README.md",
        );
        expect(Object.keys(BUNDLED_PRELUDES).toSorted()).toEqual(files.toSorted());
        for (const name of files) {
          expect(BUNDLED_PRELUDES[name]).toBe(yield* fs.readFileString(path.join(preludes, name)));
        }
      }),
  );
});

it("a bundled server with no prelude folder still offers every built-in persona", () => {
  const loaded = loadPersonas(null, BUILT_IN_PERSONAS, BUNDLED_PRELUDES);
  expect(
    loaded.filter((entry) => entry.preludeText === null).map((entry) => entry.persona.id),
  ).toEqual([]);
  const available = makeFabricService()
    .personas([])
    .filter((entry) => entry.available);
  expect(available).toHaveLength(BUILT_IN_PERSONAS.length);
});
