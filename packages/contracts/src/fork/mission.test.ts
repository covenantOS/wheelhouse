import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

const roundTrip = <S extends Schema.ConstraintCodec<unknown, unknown>>(
  schema: S,
  value: unknown,
) => {
  const decoded = Schema.decodeUnknownSync(schema)(value);
  expect(Schema.encodeSync(schema)(decoded)).toEqual(value);
  return decoded;
};

const rejects = (schema: Schema.ConstraintDecoder<unknown>, value: unknown) =>
  expect(() => Schema.decodeUnknownSync(schema)(value)).toThrow();
import {
  MISSION_HTTP_ROUTES,
  MissionFeedSnapshot,
  MissionFeedView,
  MissionScheduled,
  MissionStepView,
  MissionThumbnailPut,
  missionThumbnailRoute,
} from "./mission.ts";

describe("mission", () => {
  it("round-trips a feed snapshot with every worker field", () => {
    roundTrip(MissionFeedSnapshot, {
      revision: 12,
      workers: [
        {
          agent: "client:lewis-claude",
          label: "Claude Code on Lewis",
          machine: "lewis",
          state: "rate-limited",
          runId: "run-1",
          parentRunId: null,
          step: "Reading reviews",
          model: "morph/morph-kimik31",
          costUsd: 0.02,
          usage: [],
          resumesAt: "2026-11-17T12:01:00.000Z",
          thumbnailPath: null,
          pendingAsks: 0,
          updatedAt: "2026-11-17T12:00:00.000Z",
        },
      ],
      goals: [
        { id: "goal-1", title: "Answer GBP reviews", done: 37, total: 40, nextCheckAt: null },
      ],
      cache: [
        {
          model: "morph-dsv41flash-1017",
          uncachedInputPerMinute: 1200,
          limitPerMinute: 400_000,
          outputPerMinute: 90,
        },
      ],
      peersReachable: ["pc", "lewis"],
      generatedAt: "2026-11-17T12:00:00.000Z",
    });
    rejects(MissionFeedSnapshot, {
      revision: -1,
      workers: [],
      goals: [],
      cache: [],
      peersReachable: [],
      generatedAt: "x",
    });
  });

  it("shares run bars, steps, schedules and gated thumbnails", () => {
    roundTrip(MissionStepView, {
      runId: "run-1",
      index: 0,
      title: "Capture the result",
      at: "2026-11-17T12:00:00.000Z",
      status: "done",
      beforeThumbnail: null,
      afterThumbnail: "/run-1/after/0",
    });
    roundTrip(MissionScheduled, {
      id: "snooze:t1",
      title: "Continue review",
      machine: "lewis",
      at: "2026-11-17T13:00:00.000Z",
      kind: "snooze",
    });
    const png = "data:image/png;base64,iVBORw0KGgo=";
    roundTrip(MissionThumbnailPut, { imageDataUrl: png, capturedAt: "2026-11-17T12:00:00.000Z" });
    rejects(MissionThumbnailPut, {
      imageDataUrl: "https://example.com/raw.png",
      capturedAt: "2026-11-17T12:00:00.000Z",
    });
    expect(missionThumbnailRoute("thread:one two" as never)).toBe(
      `${MISSION_HTTP_ROUTES.thumb}/thread%3Aone%20two`,
    );
    expect(MissionFeedView).toBeDefined();
  });
});
