/**
 * The human-input client on the phone. The phone reads the same
 * inbox the browser reads, over the device hub, so a question lands on whichever device Will
 * holds.
 */
import type { DeviceHubAccess } from "@t3tools/client-runtime/state/deviceHubAccess";
import type { HumanAnswer, HumanAskId, HumanBatchVerdict } from "@t3tools/contracts";

export const HUMAN_API_PATH = "/api/slp-browser/human";

/** What the phone needs to reach the fork server. */
export interface HumanAccess {
  readonly httpBase: string;
  readonly query: Readonly<Record<string, string>>;
  readonly credentials: boolean;
}

/**
 * The device hub URL carries the environment's host. The human API sits beside it on the same
 * origin, and the ticket travels as a query parameter because a fetch cannot set an auth header
 * the relay would accept.
 */
export function humanUrl(access: HumanAccess, path: string): string {
  const origin = new URL(access.httpBase).origin;
  const url = new URL(`${HUMAN_API_PATH}${path}`, origin);
  for (const [key, value] of Object.entries(access.query)) url.searchParams.set(key, value);
  return url.toString();
}

export function humanRequestInit(
  access: HumanAccess,
  method: "GET" | "POST",
  body?: unknown,
): RequestInit {
  return {
    method,
    credentials: access.credentials ? "include" : "omit",
    headers:
      body === undefined
        ? { accept: "application/json" }
        : {
            accept: "application/json",
            "content-type": "application/json",
          },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
}

export async function humanFetch<A>(
  access: HumanAccess,
  path: string,
  init: RequestInit,
): Promise<A | null> {
  try {
    const response = await fetch(humanUrl(access, path), init);
    if (!response.ok) return null;
    return (await response.json()) as A;
  } catch {
    return null;
  }
}

export interface HumanAnswerInput {
  readonly askId: HumanAskId;
  readonly value: unknown;
  readonly batch?: ReadonlyArray<HumanBatchVerdict> | null;
  readonly remember?: "none" | "site" | "agent";
}

/** The answer the phone sends. The phone always answers on the phone. */
export function humanAnswerBody(input: HumanAnswerInput): HumanAnswer {
  return {
    askId: input.askId,
    answeredOn: "phone",
    value: (input.value ?? null) as HumanAnswer["value"],
    batch: input.batch ?? null,
    remember: input.remember ?? "none",
    answeredAt: new Date().toISOString() as HumanAnswer["answeredAt"],
    undoableUntil: null,
  };
}

export async function answerFromPhone(
  access: HumanAccess,
  input: HumanAnswerInput,
): Promise<boolean> {
  const result = await humanFetch<{ readonly ok: boolean }>(
    access,
    "/answer",
    humanRequestInit(access, "POST", humanAnswerBody(input)),
  );
  return result !== null;
}

/**
 * Stops a run from the phone. The server ends the agent's thread and settles every open ask of
 * that run, so the run is over before the phone shows the receipt.
 */
export async function stopRunFromPhone(
  access: HumanAccess,
  input: {
    readonly runId?: string | null;
    readonly threadId?: string | null;
    readonly leaseId?: string | null;
    readonly all?: boolean;
  },
): Promise<{ readonly ok: boolean; readonly stopped: number; readonly threads: number } | null> {
  return await humanFetch(
    access,
    "/stop",
    humanRequestInit(access, "POST", {
      runId: input.runId ?? undefined,
      threadId: input.threadId ?? undefined,
    }),
  );
}

export async function notePhonePresence(access: HumanAccess): Promise<boolean> {
  const result = await humanFetch<{ readonly ok: boolean }>(
    access,
    "/presence",
    humanRequestInit(access, "POST", { device: "phone" }),
  );
  return result !== null;
}

export function toDeviceHubAccess(access: DeviceHubAccess | null): HumanAccess | null {
  if (access === null) return null;
  return { httpBase: access.httpBase, query: access.query, credentials: access.credentials };
}
