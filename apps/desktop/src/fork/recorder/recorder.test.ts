import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import type { AgentRunId } from "@t3tools/contracts";
import { desktopCdpAttached, desktopCdpDetached, desktopCdpMessage } from "../cdpTaps.ts";
import { createRecorder, recorderSource } from "./Recorder.ts";

it.effect("records only DOM and action events without a frame source", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({
      prefix: "slpb-l10-recorder-",
    });
    const owned = yield* Effect.acquireRelease(
      Effect.promise(() => createRecorder(root, fs)),
      (recorder) => Effect.promise(() => recorder.close()),
    );
    const sent: Array<{ readonly method: string; readonly params?: Record<string, unknown> }> = [];
    const debuggee = {
      sendCommand: async (method: string, params?: Record<string, unknown>) => {
        sent.push({ method, ...(params === undefined ? {} : { params }) });
        if (method === "Runtime.evaluate" && String(params?.expression).includes("cloneNode")) {
          return { result: { value: '<html><input value="not-a-secret"></html>' } };
        }
        return {};
      },
    };
    desktopCdpAttached(41, debuggee as never);
    yield* Effect.addFinalizer(() => Effect.sync(() => desktopCdpDetached(41)));
    yield* owned.service.attach(41, "run-record" as AgentRunId);
    yield* owned.service.step(41, "step-1");
    desktopCdpMessage(41, "Runtime.bindingCalled", {
      name: "__wheelhouseRunRecord",
      payload: JSON.stringify({ type: "click", selector: "#save" }),
    });
    yield* owned.service.flush;
    expect(owned.service.latest(41)).toBeNull();
    expect(yield* owned.service.frames("run-record" as AgentRunId)).toEqual([]);
    const logs = yield* owned.service.events("run-record" as AgentRunId);
    expect(yield* fs.readFileString(logs[0]!, "utf8")).toContain('"selector":"#save"');
    const files = yield* fs.readDirectory(root, { recursive: true });
    expect(files.filter((file) => /\.(?:jpe?g|png)$/i.test(file))).toEqual([]);
    expect(sent.some(({ method }) => method.toLowerCase().includes("screencast"))).toBe(false);
    expect(recorderSource).not.toContain("event.target.value");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("publishes only gated frame metadata and withholds denied frames", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({
      prefix: "slpb-l10-recorder-",
    });
    const seen: number[] = [];
    let withheld = false;
    const path = `${root}/step-1/masked-frame.jpg`;
    const owned = yield* Effect.acquireRelease(
      Effect.promise(() =>
        createRecorder(root, fs, {
          writeMaskedFrame: async ({ webContentsId }) => {
            seen.push(webContentsId);
            return withheld ? null : { path };
          },
        }),
      ),
      (recorder) => Effect.promise(() => recorder.close()),
    );
    yield* owned.service.attach(41, "run-record" as AgentRunId);
    yield* owned.service.step(41, "step-1");
    yield* owned.service.flush;
    expect(owned.service.latest(41)).toBe(path);
    expect(yield* owned.service.frames("run-record" as AgentRunId)).toEqual([path]);
    for (let index = 0; index < 2; index += 1) {
      withheld = index % 2 === 1;
      yield* owned.service.flush;
      expect(owned.service.latest(41)).toBe(withheld ? null : path);
      expect(yield* owned.service.frames("run-record" as AgentRunId)).toEqual(
        withheld ? [] : [path],
      );
    }
    expect(seen.every((id) => id === 41)).toBe(true);
  }).pipe(Effect.provide(NodeServices.layer)),
);
