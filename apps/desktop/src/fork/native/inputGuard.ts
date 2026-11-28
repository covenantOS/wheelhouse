/**
 * The global input mutex and human pause: one input action at a time machine-wide, and any human
 * input (an OS input tick the agent did not cause, or a foreign foreground) pauses until resume.
 */

export type GuardRefusal = "human-active" | "stopped";

export interface GuardVerdict {
  readonly ok: boolean;
  readonly code?: GuardRefusal;
  readonly message?: string;
}

export class InputGuard {
  private chain: Promise<void> = Promise.resolve();
  private paused = false;
  private stopped = false;
  private busy = false;
  private lastAgentTick: number | null = null;
  private lastForegroundPid: number | null | undefined = undefined;
  private allowedPids = new Set<number>();

  noteAgentTick(tick: number): void {
    this.lastAgentTick = tick;
  }

  allowPid(pid: number): void {
    this.allowedPids.add(pid);
  }

  clearPids(): void {
    this.allowedPids = new Set();
  }

  beginAgentInput(tick: number): void {
    this.busy = true;
    if (this.lastAgentTick === null) this.lastAgentTick = tick;
  }

  endAgentInput(tick: number): void {
    this.busy = false;
    this.lastAgentTick = tick;
  }

  get sending(): boolean {
    return this.busy;
  }

  /**
   * Called between the agent's own sends: the OS input clock moved without the agent, or the
   * foreground belongs to a process the agent is not driving.
   */
  humanSince(tick: number, foregroundPid: number | null): boolean {
    if (this.lastAgentTick !== null && tick !== this.lastAgentTick) return true;
    return (
      foregroundPid !== null && this.allowedPids.size > 0 && !this.allowedPids.has(foregroundPid)
    );
  }

  /** The background poll: decide whether an observed tick or foreground change is human. */
  observe(tick: number, foregroundPid: number | null): boolean {
    if (this.busy) return false;
    const previousForeground = this.lastForegroundPid;
    this.lastForegroundPid = foregroundPid;
    if (this.lastAgentTick === null) {
      this.lastAgentTick = tick;
      return false;
    }
    const humanInput = tick !== this.lastAgentTick;
    const foreignForeground =
      foregroundPid !== null &&
      foregroundPid !== previousForeground &&
      this.allowedPids.size > 0 &&
      !this.allowedPids.has(foregroundPid);
    return humanInput || foreignForeground;
  }

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
    this.lastAgentTick = null;
    this.lastForegroundPid = undefined;
  }

  stop(): void {
    this.stopped = true;
    this.paused = false;
  }

  reset(): void {
    this.stopped = false;
    this.paused = false;
    this.busy = false;
    this.lastAgentTick = null;
    this.lastForegroundPid = undefined;
    this.allowedPids = new Set();
  }

  get isPaused(): boolean {
    return this.paused;
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  verdict(needsInput: boolean): GuardVerdict {
    if (this.stopped)
      return { ok: false, code: "stopped", message: "The agent was stopped; no further input." };
    if (needsInput && this.paused)
      return {
        ok: false,
        code: "human-active",
        message: "A human is using the mouse or keyboard; input stays paused until Hand back.",
      };
    return { ok: true };
  }

  async withLock<T>(run: () => Promise<T>): Promise<T> {
    const previous = this.chain;
    let release!: () => void;
    this.chain = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await run();
    } finally {
      release();
    }
  }
}
