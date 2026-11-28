// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - this file is the child process entrypoint: it reads the launch list from disk and runs outside any Effect runtime.
/**
 * The native worker child process: loads the Windows driver, answers one JSON command per IPC
 * message with `{id, ok, result|error}` and pushes worker events (human input, window closed) upstream.
 */
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";

import type { NativeLaunchEntry } from "@t3tools/contracts";

import type { WorkerCommand, WorkerEvent } from "./types.ts";
import { createWindowsDriver } from "./windowsDriver.ts";
import { createWorkerCore } from "./workerCore.ts";

const VISION_DIR = process.env.WH_VISION_DIR ?? "./wheelhouse-native/vision";
const LAUNCH_LIST_FILE = process.env.WH_LAUNCH_LIST ?? "";
const OWN_PID = Number(process.env.WH_OWN_PID ?? process.ppid ?? 0);

const send = (message: unknown) => {
  if (typeof process.send === "function") process.send(message);
};

let allowlist: NativeLaunchEntry[] = [];

const loadAllowlist = async () => {
  if (LAUNCH_LIST_FILE === "") return;
  try {
    const parsed = JSON.parse(await NodeFSP.readFile(LAUNCH_LIST_FILE, "utf8")) as unknown;
    if (Array.isArray(parsed)) allowlist = parsed as NativeLaunchEntry[];
  } catch {
    // Missing or partial file: the empty allowlist refuses launches, which is the safe default.
  }
};

const main = async () => {
  await loadAllowlist();
  const driver = await createWindowsDriver(VISION_DIR);
  const core = createWorkerCore({
    driver,
    allowlist: { entries: () => allowlist },
    emit: (event: WorkerEvent) => send({ type: "event", event }),
    visionDir: VISION_DIR,
    ownPid: OWN_PID,
  });
  // oxlint-disable-next-line t3code/no-global-process-runtime -- the child process reports its own OS to the host.
  send({ type: "ready", host: NodeOS.hostname(), platform: process.platform });
  process.on("message", (raw: unknown) => {
    const message = raw as { type?: string; entries?: NativeLaunchEntry[] } & WorkerCommand;
    if (message.type === "allowlist" && Array.isArray(message.entries)) {
      allowlist = message.entries;
      return;
    }
    if (typeof message.id !== "string" || typeof message.payload !== "object") return;
    core
      .handle(message)
      .then((result) => send({ id: message.id, ok: true, result }))
      .catch((error: unknown) =>
        send({
          id: message.id,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
  });
  process.on("disconnect", () => process.exit(0));
};

main().catch((error) => {
  send({ type: "fatal", error: error instanceof Error ? error.message : String(error) });
  process.exit(1);
});
