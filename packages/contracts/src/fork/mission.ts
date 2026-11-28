/**
 * Mission control: one feed joining local runs, agent control,
 * threads on linked environments, bot jobs, goals, scheduled tasks and cache figures, drawn as the
 * office, grid, board, timeline, goals, cache and bench views.
 */
import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { AgentKey, AgentRunId, GoalId, WheelhouseMachine } from "./agentIds.ts";
import { defineArea } from "./areas.ts";
import { BrowserWindowId } from "./browser.ts";
import { ModelUsage, RunReceipt, RunState } from "./runs.ts";

/** @public */
export const MISSION_VIEWS = [
  "office",
  "grid",
  "board",
  "timeline",
  "goals",
  "cache",
  "bench",
] as const;
export const MissionView = Schema.Literals(MISSION_VIEWS);
export type MissionView = typeof MissionView.Type;

export const MissionWorker = Schema.Struct({
  agent: AgentKey,
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  machine: WheelhouseMachine,
  state: RunState,
  runId: Schema.NullOr(AgentRunId),
  parentRunId: Schema.NullOr(AgentRunId),
  step: Schema.NullOr(Schema.String.check(Schema.isMaxLength(256))),
  model: Schema.NullOr(Schema.String.check(Schema.isMaxLength(128))),
  costUsd: Schema.NullOr(Schema.Finite),
  usage: Schema.Array(ModelUsage),
  resumesAt: Schema.NullOr(IsoDateTime),
  thumbnailPath: Schema.NullOr(Schema.String.check(Schema.isMaxLength(4_096))),
  pendingAsks: NonNegativeInt,
  updatedAt: IsoDateTime,
});
export type MissionWorker = typeof MissionWorker.Type;

export const MissionGoal = Schema.Struct({
  id: GoalId,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  done: NonNegativeInt,
  total: NonNegativeInt,
  nextCheckAt: Schema.NullOr(IsoDateTime),
});
export type MissionGoal = typeof MissionGoal.Type;

export const MissionCacheModel = Schema.Struct({
  model: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  uncachedInputPerMinute: NonNegativeInt,
  limitPerMinute: Schema.NullOr(NonNegativeInt),
  outputPerMinute: NonNegativeInt,
});
export type MissionCacheModel = typeof MissionCacheModel.Type;

export const MissionFeedSnapshot = Schema.Struct({
  revision: NonNegativeInt,
  workers: Schema.Array(MissionWorker),
  goals: Schema.Array(MissionGoal),
  cache: Schema.Array(MissionCacheModel),
  peersReachable: Schema.Array(WheelhouseMachine),
  generatedAt: IsoDateTime,
});
export type MissionFeedSnapshot = typeof MissionFeedSnapshot.Type;

export const MissionRunBar = Schema.Struct({
  runId: AgentRunId,
  parentRunId: Schema.NullOr(AgentRunId),
  agent: AgentKey,
  machine: WheelhouseMachine,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  state: RunState,
  startedAt: IsoDateTime,
  finishedAt: Schema.NullOr(IsoDateTime),
  preludeChanged: Schema.Boolean,
  prefixTokens: Schema.NullOr(NonNegativeInt),
  newTokensPerTurn: Schema.NullOr(NonNegativeInt),
  costUsd: Schema.NullOr(Schema.Finite),
});
export type MissionRunBar = typeof MissionRunBar.Type;

export const MissionStepStatus = Schema.Literals([
  "pending",
  "running",
  "done",
  "failed",
  "skipped",
]);
export type MissionStepStatus = typeof MissionStepStatus.Type;

export const MissionStepView = Schema.Struct({
  runId: AgentRunId,
  index: NonNegativeInt,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  at: IsoDateTime,
  status: MissionStepStatus,
  beforeThumbnail: Schema.NullOr(Schema.String.check(Schema.isMaxLength(4_096))),
  afterThumbnail: Schema.NullOr(Schema.String.check(Schema.isMaxLength(4_096))),
});
export type MissionStepView = typeof MissionStepView.Type;

export const MissionScheduledKind = Schema.Literals(["scheduled", "goal", "snooze", "retry"]);
export type MissionScheduledKind = typeof MissionScheduledKind.Type;

export const MissionScheduled = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  machine: WheelhouseMachine,
  at: IsoDateTime,
  kind: MissionScheduledKind,
});
export type MissionScheduled = typeof MissionScheduled.Type;

export const MissionBenchPoint = Schema.Struct({
  night: TrimmedNonEmptyString.check(Schema.isMaxLength(10)),
  task: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  passed: NonNegativeInt,
  total: NonNegativeInt,
  wallMs: NonNegativeInt,
  cacheHit: Schema.NullOr(Schema.Finite),
});
export type MissionBenchPoint = typeof MissionBenchPoint.Type;

export const MissionFeedView = Schema.Struct({
  snapshot: MissionFeedSnapshot,
  runs: Schema.Array(MissionRunBar),
  steps: Schema.Array(MissionStepView),
  receipts: Schema.Array(RunReceipt),
  scheduled: Schema.Array(MissionScheduled),
  bench: Schema.Array(MissionBenchPoint),
});
export type MissionFeedView = typeof MissionFeedView.Type;

/** @public */
export const MISSION_HTTP_ROUTES = {
  feed: "/api/slp-browser/mission/feed",
  events: "/api/slp-browser/mission/events",
  thumb: "/api/slp-browser/mission/thumb",
  thumbByAgent: "/api/slp-browser/mission/thumb/:agent",
} as const;

export const MissionThumbnailPut = Schema.Struct({
  imageDataUrl: Schema.String.check(
    Schema.isMaxLength(4_000_000),
    Schema.isPattern(/^data:image\/png;base64,/),
  ),
  capturedAt: IsoDateTime,
});
export type MissionThumbnailPut = typeof MissionThumbnailPut.Type;

export const MissionThumbnailResult = Schema.Struct({
  imageDataUrl: Schema.String.check(
    Schema.isMaxLength(4_000_000),
    Schema.isPattern(/^data:image\/png;base64,/),
  ),
});
export type MissionThumbnailResult = typeof MissionThumbnailResult.Type;

export const missionThumbnailRoute = (agent: AgentKey): string =>
  `${MISSION_HTTP_ROUTES.thumb}/${encodeURIComponent(agent)}`;

export const OpenMissionWindowInput = Schema.Struct({ view: Schema.NullOr(MissionView) });
export type OpenMissionWindowInput = typeof OpenMissionWindowInput.Type;

/** @public */
export const MISSION_AREA = defineArea({
  area: "mission",
  methods: {
    open: { input: OpenMissionWindowInput, output: BrowserWindowId },
  },
  events: {},
});
