import type { AgentRunId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as DesktopAppIdentity from "../../app/DesktopAppIdentity.ts";
import { registerDesktopCdpTap, type DesktopCdpTap } from "../cdpTaps.ts";
import { createGatedFrameWriter } from "../secrets/pixelGate.ts";

const RUNS_RECORDER_TAP = "fork-runs-recorder";
const BINDING_NAME = "__wheelhouseRunRecord";

type Send = (method: string, params?: Record<string, unknown>) => Promise<unknown>;

interface ActiveRecording {
  readonly runId: AgentRunId;
  stepId: string;
}

export interface GatedFrameWriter {
  readonly writeMaskedFrame: (
    recording: ActiveRecording & { readonly webContentsId: number; readonly directory: string },
  ) => Promise<{ readonly path: string } | null>;
}

export class RecorderError extends Schema.TaggedError<RecorderError>()("RunRecorderError", {
  operation: Schema.String,
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

export class RunRecorder extends Context.Service<
  RunRecorder,
  {
    readonly attach: (webContentsId: number, runId: AgentRunId) => Effect.Effect<void>;
    readonly step: (webContentsId: number, stepId: string) => Effect.Effect<string, RecorderError>;
    readonly detach: (webContentsId: number) => Effect.Effect<void, RecorderError>;
    readonly latest: (webContentsId: number) => string | null;
    readonly flush: Effect.Effect<void, RecorderError>;
    readonly frames: (runId: AgentRunId) => Effect.Effect<ReadonlyArray<string>, RecorderError>;
    readonly events: (runId: AgentRunId) => Effect.Effect<ReadonlyArray<string>, RecorderError>;
  }
>()("@t3tools/desktop/fork/recorder/Recorder/RunRecorder") {}

const safe = (value: string) => value.replace(/[^A-Za-z0-9_.:-]/g, "-").slice(0, 180);

export const recorderSource = `(() => {
  if (window.__wheelhouseRunRecorderInstalled) return;
  window.__wheelhouseRunRecorderInstalled = true;
  const selector = (node) => {
    if (!(node instanceof Element)) return "document";
    if (node.id) return "#" + CSS.escape(node.id);
    const part = node.localName + (node.getAttribute("data-testid") ? "[data-testid=" + JSON.stringify(node.getAttribute("data-testid")) + "]" : "");
    return node.parentElement ? selector(node.parentElement) + ">" + part : part;
  };
  const send = (type, data) => {
    const binding = window.${BINDING_NAME};
    if (binding) binding(JSON.stringify({ type, at: Date.now(), ...data }));
  };
  const capture = (type) => (event) => send(type, {
    selector: selector(event.target),
    checked: event.target instanceof HTMLInputElement && event.target.type === "checkbox" ? event.target.checked : undefined,
    x: event instanceof MouseEvent ? event.clientX : undefined,
    y: event instanceof MouseEvent ? event.clientY : undefined
  });
  document.addEventListener("click", capture("click"), true);
  document.addEventListener("input", capture("input"), true);
  document.addEventListener("change", capture("change"), true);
  document.addEventListener("keydown", (event) => send("keydown", { selector: selector(event.target), key: event.key }), true);
  let mutations = [];
  const observer = new MutationObserver((records) => {
    mutations.push(...records.slice(0, 100).map((record) => ({
      selector: selector(record.target),
      added: record.addedNodes.length,
      removed: record.removedNodes.length,
      attribute: record.attributeName,
      text: record.type === "characterData" ? String(record.target.textContent || "").slice(0, 2000) : undefined
    })));
    if (mutations.length > 1000) mutations = mutations.slice(-1000);
  });
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  setInterval(() => {
    if (mutations.length === 0) return;
    const batch = mutations;
    mutations = [];
    send("mutations", { records: batch });
  }, 250);
  send("navigation", { url: location.href });
})();`;

const DOM_SNAPSHOT = `(() => {
  const clone = document.documentElement.cloneNode(true);
  for (const input of clone.querySelectorAll("input, textarea")) {
    input.value = "";
    input.textContent = "";
    input.removeAttribute("value");
  }
  for (const node of clone.querySelectorAll("[data-wheelhouse-secret], [type=password]")) {
    node.textContent = "";
    node.removeAttribute("value");
  }
  return clone.outerHTML;
})()`;

const runFs = <A>(operation: Effect.Effect<A, PlatformError.PlatformError>) =>
  Effect.runPromise(operation);

export async function createRecorder(
  root: string,
  fs: FileSystem.FileSystem,
  gatedFrameWriter: GatedFrameWriter | null = null,
) {
  const active = new Map<number, ActiveRecording>();
  const senders = new Map<number, Send>();
  const paths = new Map<number, { runId: AgentRunId; stepId: string; path: string }>();
  await runFs(fs.makeDirectory(root, { recursive: true }));

  const directory = (recording: ActiveRecording) =>
    `${root}/${safe(recording.runId)}/${safe(recording.stepId)}`;

  const pending = new Set<Promise<unknown>>();
  const track = (operation: Promise<unknown>) => {
    pending.add(operation);
    void operation.catch(() => undefined);
  };

  const flush = async () => {
    const writes = [...pending];
    await Promise.all(writes);
    for (const operation of writes) pending.delete(operation);
    if (gatedFrameWriter === null) return;
    await Promise.all(
      [...active.entries()].map(async ([id, recording]) => {
        const frame = await gatedFrameWriter.writeMaskedFrame({
          ...recording,
          webContentsId: id,
          directory: directory(recording),
        });
        if (frame === null) {
          paths.delete(id);
          return;
        }
        paths.set(id, { runId: recording.runId, stepId: recording.stepId, path: frame.path });
      }),
    );
  };

  const appendEvent = async (id: number, payload: string) => {
    const recording = active.get(id);
    if (!recording || payload.length > 2_000_000) return;
    await runFs(fs.makeDirectory(directory(recording), { recursive: true }));
    await runFs(
      fs.writeFileString(`${directory(recording)}/events.jsonl`, `${payload}\n`, { flag: "a" }),
    );
  };

  const captureDom = async (id: number) => {
    const recording = active.get(id);
    const send = senders.get(id);
    if (!recording || !send) return;
    try {
      const result = (await send("Runtime.evaluate", {
        expression: DOM_SNAPSHOT,
        returnByValue: true,
      })) as {
        readonly result?: { readonly value?: string };
      };
      const html = result.result?.value;
      if (html) {
        await runFs(fs.makeDirectory(directory(recording), { recursive: true }));
        await runFs(
          fs.writeFileString(
            `${directory(recording)}/dom-${DateTime.toEpochMillis(DateTime.nowUnsafe())}.html`,
            html,
          ),
        );
      }
    } catch {
      return;
    }
  };

  const tap: DesktopCdpTap = {
    name: RUNS_RECORDER_TAP,
    attached: (id, send) => {
      senders.set(id, send);
      void send("Page.enable").catch(() => undefined);
      void send("Runtime.enable").catch(() => undefined);
      void send("Runtime.addBinding", { name: BINDING_NAME }).catch(() => undefined);
      void send("Page.addScriptToEvaluateOnNewDocument", { source: recorderSource }).catch(
        () => undefined,
      );
      void send("Runtime.evaluate", { expression: recorderSource }).catch(() => undefined);
    },
    message: (id, method, params) => {
      if (
        method === "Runtime.bindingCalled" &&
        params.name === BINDING_NAME &&
        typeof params.payload === "string"
      ) {
        track(appendEvent(id, params.payload));
      }
    },
    detached: (id) => {
      senders.delete(id);
      active.delete(id);
      paths.delete(id);
    },
  };
  const unregister = registerDesktopCdpTap(tap);
  const flusher = Effect.runFork(
    Effect.promise(() => flush().catch(() => undefined)).pipe(
      Effect.repeat(Schedule.spaced("250 millis")),
    ),
  );

  const step = async (id: number, stepId: string) => {
    const recording = active.get(id);
    if (!recording) throw new Error("Attach the run before recording a step.");
    await flush();
    recording.stepId = stepId;
    const dir = directory(recording);
    await runFs(fs.makeDirectory(dir, { recursive: true }));
    await captureDom(id);
    return dir;
  };

  const allFiles = async (runId: AgentRunId, suffix: string) => {
    const base = `${root}/${safe(runId)}`;
    let entries;
    try {
      entries = await runFs(fs.readDirectoryEntries(base));
    } catch {
      return [];
    }
    const files: string[] = [];
    for (const entry of entries) {
      if (entry.type !== "Directory") continue;
      const children = await runFs(fs.readDirectory(`${base}/${entry.name}`));
      files.push(
        ...children
          .filter((file) => file.endsWith(suffix))
          .map((file) => `${base}/${entry.name}/${file}`),
      );
    }
    return files.toSorted();
  };

  const close = async () => {
    await Effect.runPromise(Fiber.interrupt(flusher));
    await flush().catch(() => undefined);

    unregister();
    senders.clear();
    active.clear();
  };

  const service = RunRecorder.of({
    attach: Effect.fn("RunRecorder.attach")((id, runId) =>
      Effect.sync(() => {
        active.set(id, { runId, stepId: "prelude" });
        void captureDom(id).catch(() => undefined);
      }),
    ),
    step: Effect.fn("RunRecorder.step")((id, stepId) =>
      Effect.tryPromise({
        try: () => step(id, stepId),
        catch: (cause) => new RecorderError({ operation: "step", message: String(cause), cause }),
      }),
    ),
    detach: Effect.fn("RunRecorder.detach")((id) =>
      Effect.tryPromise({
        try: async () => {
          await flush();
          active.delete(id);
          paths.delete(id);
        },
        catch: (cause) => new RecorderError({ operation: "detach", message: String(cause), cause }),
      }),
    ),
    latest: (id) => paths.get(id)?.path ?? null,
    flush: Effect.tryPromise({
      try: flush,
      catch: (cause) => new RecorderError({ operation: "flush", message: String(cause), cause }),
    }),
    frames: Effect.fn("RunRecorder.frames")((runId) =>
      Effect.succeed(
        [...paths.values()].filter((frame) => frame.runId === runId).map((frame) => frame.path),
      ),
    ),
    events: Effect.fn("RunRecorder.events")((runId) =>
      Effect.tryPromise({
        try: () => allFiles(runId, ".jsonl"),
        catch: (cause) => new RecorderError({ operation: "events", message: String(cause), cause }),
      }),
    ),
  });
  return { service, close };
}

export const layer = Layer.effect(
  RunRecorder,
  Effect.gen(function* () {
    const identity = yield* DesktopAppIdentity.DesktopAppIdentity;
    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    const userData = yield* identity.resolveUserDataPath;
    const recorder = yield* Effect.acquireRelease(
      Effect.promise(() =>
        createRecorder(path.join(userData, "slp-browser", "runs"), fs, createGatedFrameWriter()),
      ),
      (owned) => Effect.promise(() => owned.close()),
    );
    return recorder.service;
  }),
);
