import type { SecretJobResult } from "@t3tools/contracts";

/**
 * Job handlers keyed by kind. The secret broker owns the one long-poll loop against the server
 * and dispatches to these; the files lane registers `saveUrl` here. A handler returns a result
 * (no secret values) or throws, which becomes a generic failure.
 */
export interface BrokerJob {
  readonly _tag: string;
  readonly id: string;
  readonly [key: string]: unknown;
}

export type BrokerResult = SecretJobResult;

export type BrokerHandler = (job: BrokerJob) => Promise<BrokerResult>;

const handlers = new Map<string, BrokerHandler>();

/** @public */
export const registerBrokerHandler = (kind: string, handler: BrokerHandler): (() => void) => {
  handlers.set(kind, handler);
  return () => {
    if (handlers.get(kind) === handler) handlers.delete(kind);
  };
};

export const dispatchBrokerJob = async (job: BrokerJob): Promise<BrokerResult> => {
  const handler = handlers.get(job._tag);
  if (handler === undefined) return { id: job.id, ok: false, reason: "denied" };
  try {
    return await handler(job);
  } catch {
    return { id: job.id, ok: false, reason: "denied" };
  }
};
