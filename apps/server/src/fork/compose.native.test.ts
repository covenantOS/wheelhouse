import type { NativeWindowRef, ThreadId } from "@t3tools/contracts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";

import { ActionPipeline } from "./actions/ActionPipeline.ts";
import { AgentControl } from "./browser/agents/AgentControl.ts";
import * as NativeLane from "./native/index.ts";
import * as VisionLane from "./vision/index.ts";

const WIN = "win:1:fixture" as NativeWindowRef;
const CLAIMANT = { agent: "thread:ann", threadId: "ann" as ThreadId };

const externals = Layer.mergeAll(
  Layer.succeed(ActionPipeline, {} as never),
  Layer.succeed(AgentControl, { onStopAll: () => Effect.void } as never),
  NodeFileSystem.layer,
);

const composed = VisionLane.layer.pipe(
  Layer.provideMerge(NativeLane.layer),
  Layer.provideMerge(externals),
);

it.effect(
  "the vision lane sits on the native host the native lane builds: one wire, one lease book",
  () =>
    Effect.gen(function* () {
      const host = yield* NativeLane.NativeHost;
      const vision = yield* VisionLane.Vision;
      yield* host.report({ kind: "hello", host: "PC", platform: "win32" });
      const marks = yield* Effect.forkDetach(vision.marks({ _tag: "Window", window: WIN }));
      const command = yield* host.take(30_000);
      expect(command?.payload).toMatchObject({ op: "visionMarks" });
      yield* host.settle({
        id: command!.id,
        ok: true,
        result: { imagePath: "x.png", marks: [], capture: 1 },
      });
      yield* Fiber.join(marks);
      yield* host.claimWindow(WIN, CLAIMANT, "Fixture", true);
      expect(yield* host.leases).toHaveLength(1);
    }).pipe(Effect.provide(composed)),
);
