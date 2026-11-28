// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - this desktop-only host owns a Node child process and its watchdog timers outside any Effect fiber.
/**
 * Owns the UIA worker child process: forked on demand, restarted after a crash, killed by
 * `stop()` (which fails everything queued). Commands time out so a wedged UIA call cannot hang.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";

import type { WorkerCommand, WorkerEvent } from "./types.ts";

export interface WorkerHostOptions {
  readonly visionDir: string;
  readonly launchListFile: string;
  readonly commandTimeoutMs?: number;
  readonly onEvent?: (event: WorkerEvent) => void;
  readonly onReady?: (host: string, platform: string) => void;
  readonly onExit?: (code: number | null) => void;
}

interface InFlight {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_TIMEOUT_MS = 30_000;

export class NativeWorkerHost {
  private child: NodeChildProcess.ChildProcess | null = null;
  private starting: Promise<void> | null = null;
  private readonly inflight = new Map<string, InFlight>();
  private stoppedByUser = false;

  private readonly opts: WorkerHostOptions;

  constructor(opts: WorkerHostOptions) {
    this.opts = opts;
  }

  /** Fork the worker if needed and send the command; the result resolves or rejects. */
  dispatch(payload: WorkerCommand["payload"], id: string): Promise<unknown> {
    return new Promise((resolve, reject) => {
      void this.ensure()
        .then(() => {
          const child = this.child;
          if (child === null) return reject(new Error("The native worker did not start."));
          const timer = setTimeout(() => {
            this.inflight.delete(id);
            reject(new Error(`Native worker timed out on ${payload.op}.`));
          }, this.opts.commandTimeoutMs ?? DEFAULT_TIMEOUT_MS);
          this.inflight.set(id, { resolve, reject, timer });
          child.send({ id, payload } satisfies WorkerCommand);
        })
        .catch(reject);
    });
  }

  /** Hot-reload the launch allowlist without restarting. */
  setAllowlist(entries: unknown[]): void {
    this.child?.send({ type: "allowlist", entries });
  }

  private ensure(): Promise<void> {
    if (this.child !== null) return Promise.resolve();
    this.starting ??= this.start().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async start(): Promise<void> {
    // oxlint-disable-next-line t3code/no-global-process-runtime -- the host decides at the OS boundary whether the Windows worker can run.
    if (process.platform !== "win32")
      throw new Error("unsupported-platform: native window control runs on Windows only");
    const workerPath = NodePath.join(__dirname, "slp-native-worker.cjs");
    await new Promise<void>((resolve, reject) => {
      const child = NodeChildProcess.fork(workerPath, [], {
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: "1",
          WH_VISION_DIR: this.opts.visionDir,
          WH_LAUNCH_LIST: this.opts.launchListFile,
          WH_OWN_PID: String(process.pid),
        },
        stdio: ["ignore", "inherit", "inherit", "ipc"],
      });
      this.stoppedByUser = false;
      const readyTimer = setTimeout(() => {
        child.kill();
        reject(new Error("The native worker did not become ready."));
      }, 15_000);
      child.once("error", (error) => {
        clearTimeout(readyTimer);
        reject(error);
      });
      child.on("message", (raw: unknown) => {
        const msg = raw as {
          id?: string;
          ok?: boolean;
          result?: unknown;
          error?: string;
          type?: string;
          event?: WorkerEvent;
          host?: string;
          platform?: string;
        };
        if (msg.type === "ready") {
          clearTimeout(readyTimer);
          this.child = child;
          this.opts.onReady?.(msg.host ?? "windows", msg.platform ?? "win32");
          resolve();
          return;
        }
        if (msg.type === "event" && msg.event !== undefined) {
          this.opts.onEvent?.(msg.event);
          return;
        }
        if (msg.type === "fatal") {
          clearTimeout(readyTimer);
          reject(new Error(msg.error ?? "The native worker failed to start."));
          return;
        }
        if (typeof msg.id === "string") {
          const pending = this.inflight.get(msg.id);
          if (pending !== undefined) {
            this.inflight.delete(msg.id);
            clearTimeout(pending.timer);
            if (msg.ok) pending.resolve(msg.result);
            else pending.reject(new Error(msg.error ?? "The native worker failed."));
          }
        }
      });
      child.on("exit", (code) => {
        clearTimeout(readyTimer);
        if (this.child === child) this.child = null;
        const reason = this.stoppedByUser ? "Stopped by the user." : "The native worker exited.";
        for (const [id, pending] of this.inflight) {
          this.inflight.delete(id);
          clearTimeout(pending.timer);
          pending.reject(new Error(reason));
        }
        this.opts.onExit?.(code);
      });
    });
  }

  /** Kill the worker; in-flight commands reject as stopped. A later dispatch restarts it. */
  stop(): void {
    this.stoppedByUser = true;
    const child = this.child;
    this.child = null;
    this.starting = null;
    if (child !== null) child.kill();
    for (const [id, pending] of this.inflight) {
      this.inflight.delete(id);
      clearTimeout(pending.timer);
      pending.reject(new Error("Stopped by the user."));
    }
  }

  get running(): boolean {
    return this.child !== null;
  }
}
