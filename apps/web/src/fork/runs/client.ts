import {
  AgentRunId,
  ReplayScript,
  RunCheckpoint,
  RunReceipt,
  RunSummary,
  StepRecord,
  type ActionStepId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Dispatch, SetStateAction } from "react";

import { readDesktopPrimaryBearerToken } from "~/environments/primary/desktopAuth";
import { resolvePrimaryEnvironmentHttpUrl } from "~/environments/primary/target";
import type { DebugCommand, RunActions } from "../mission/run/RunDetail";

export interface RunDetailResponse {
  readonly summary: RunSummary;
  readonly steps: ReadonlyArray<StepRecord>;
  readonly receipt: RunReceipt | null;
  readonly checkpoint: RunCheckpoint | null;
}

const RunsResponse = Schema.Struct({ runs: Schema.Array(RunSummary) });
const DetailResponse = Schema.Struct({
  summary: RunSummary,
  steps: Schema.Array(StepRecord),
  receipt: Schema.NullOr(RunReceipt),
  checkpoint: Schema.NullOr(RunCheckpoint),
});

async function init(method: string, body?: unknown): Promise<RequestInit> {
  const bearer = await readDesktopPrimaryBearerToken();
  return {
    method,
    credentials: bearer ? "omit" : "include",
    headers: {
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
}

async function request<A>(
  path: string,
  method: string,
  body: unknown,
  decode: (value: unknown) => Option.Option<A>,
): Promise<A> {
  const response = await fetch(
    resolvePrimaryEnvironmentHttpUrl(`/api/slp-browser/runs${path}`),
    await init(method, body),
  );
  if (!response.ok) throw new Error(`Run request failed: ${response.status}`);
  const result = decode(await response.json());
  if (Option.isNone(result)) throw new Error("Run response did not match the contract.");
  return result.value;
}

export const fetchRuns = (): Promise<ReadonlyArray<RunSummary>> =>
  request("", "GET", undefined, Schema.decodeUnknownOption(RunsResponse)).then((body) => body.runs);

export const fetchRun = (runId: AgentRunId): Promise<RunDetailResponse> =>
  request(
    `/${encodeURIComponent(runId)}`,
    "GET",
    undefined,
    Schema.decodeUnknownOption(DetailResponse),
  );

const post = (runId: AgentRunId, suffix: string, body: unknown) =>
  request(
    `/${encodeURIComponent(runId)}${suffix}`,
    "POST",
    body,
    Schema.decodeUnknownOption(Schema.Any),
  );

const controlRun = (runId: AgentRunId, control: DebugCommand) =>
  post(runId, "/control", { control });
const undoRunStep = (runId: AgentRunId, stepId: ActionStepId | string) =>
  post(runId, "/undo", { stepId });
const makeReplay = (runId: AgentRunId) =>
  request(
    `/${encodeURIComponent(runId)}/replay`,
    "POST",
    {},
    Schema.decodeUnknownOption(Schema.Struct({ script: ReplayScript })),
  );
export const draftSop = (runId: AgentRunId) => post(runId, "/sop", {});

export function createRunActions(setNotice?: Dispatch<SetStateAction<string | null>>): RunActions {
  const safely = (operation: Promise<unknown>, success: string) => {
    void operation.then(
      () => setNotice?.(success),
      () => setNotice?.("The run action could not be completed."),
    );
  };
  return {
    debug: (runId, command) => safely(controlRun(runId as AgentRunId, command), "Debugger updated"),
    undo: (stepId, runId) => {
      if (runId) safely(undoRunStep(runId as AgentRunId, stepId), "Write undone");
    },
    makeReplay: (runId) => safely(makeReplay(runId as AgentRunId), "Replay saved"),
  };
}
