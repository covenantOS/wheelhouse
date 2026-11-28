import type {
  NetworkCallSummary,
  Postcondition,
  RunCheckpoint,
  RunReceipt,
  RunSummary,
  StepRecord,
  VerificationResult,
} from "@t3tools/contracts";

export type { Postcondition, RunCheckpoint, RunReceipt, RunSummary, StepRecord };

export interface ElementObservation {
  readonly state?: "visible" | "hidden" | "checked" | "unchecked" | "enabled" | "disabled";
  readonly text?: string | null;
}

export interface StepObservation {
  readonly url?: string | null;
  readonly elements?: Readonly<Record<string, ElementObservation>>;
  readonly network?: ReadonlyArray<NetworkCallSummary & { readonly body?: unknown }>;
  readonly keystone?: Readonly<Record<string, unknown>>;
  readonly files?: Readonly<Record<string, number>>;
  readonly native?: Readonly<Record<string, string>>;
}

export interface Judge {
  readonly decide: (
    target: Extract<Postcondition, { readonly _tag: "Judge" }>,
    observation: StepObservation,
  ) => Promise<boolean>;
}

export interface VerificationAdapter extends Partial<Judge> {
  readonly observe?: () => Promise<StepObservation>;
}

export interface RunProjection {
  readonly summary: RunSummary;
  readonly steps: ReadonlyArray<StepRecord>;
  readonly receipt: RunReceipt | null;
  readonly checkpoint: RunCheckpoint | null;
}

export type { VerificationResult };
