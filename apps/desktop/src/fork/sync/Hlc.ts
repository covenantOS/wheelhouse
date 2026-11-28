// @effect-diagnostics globalDate:off - a hybrid logical clock reads wall time by definition.
import { formatHlc, type HybridLogicalClock, type WheelhouseMachine } from "@t3tools/contracts";

const HLC_PATTERN = /^(\d{13})-(\d{6})-(pc|mac|lewis|cloud)$/;

export interface HlcParts {
  readonly wallMs: number;
  readonly counter: number;
  readonly machine: WheelhouseMachine;
}

function parseHlc(hlc: HybridLogicalClock): HlcParts {
  const match = HLC_PATTERN.exec(hlc);
  if (match === null) throw new Error(`Not a hybrid logical clock: ${hlc}`);
  return {
    wallMs: Number(match[1]),
    counter: Number(match[2]),
    machine: match[3] as WheelhouseMachine,
  };
}

/**
 * A hybrid logical clock. The formatted string compares
 * lexicographically, which is what `syncOpWins` relies on.
 */
export class HlcClock {
  private wallMs = 0;
  private counter = 0;
  readonly machine: WheelhouseMachine;
  private readonly now: () => number;

  constructor(machine: WheelhouseMachine, now: () => number = () => Date.now()) {
    this.machine = machine;
    this.now = now;
  }

  tick(): HybridLogicalClock {
    const wall = Math.max(this.now(), this.wallMs);
    this.counter = wall === this.wallMs ? this.counter + 1 : 0;
    this.wallMs = wall;
    return formatHlc(this.wallMs, this.counter, this.machine);
  }

  observe(remote: HybridLogicalClock): void {
    const parts = parseHlc(remote);
    if (parts.wallMs > this.wallMs) {
      this.wallMs = parts.wallMs;
      this.counter = parts.counter + 1;
      return;
    }
    if (parts.wallMs === this.wallMs) {
      this.counter = Math.max(this.counter, parts.counter) + 1;
      return;
    }
    this.counter += 1;
  }

  peek(): HybridLogicalClock {
    return formatHlc(this.wallMs, this.counter, this.machine);
  }
}
