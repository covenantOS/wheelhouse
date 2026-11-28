import { type AgentKey, missionThumbnailRoute } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

const MISSION_THUMBNAIL_TTL_MS = 10_000;

interface ThumbnailEntry {
  readonly imageDataUrl: string;
  readonly receivedAt: number;
}

const missionThumbnailPath = (agent: AgentKey): string => missionThumbnailRoute(agent);

export class MissionThumbnailRegistry extends Context.Service<
  MissionThumbnailRegistry,
  {
    readonly put: (agent: AgentKey, imageDataUrl: string) => Effect.Effect<void>;
    readonly get: (agent: AgentKey) => Effect.Effect<string | null>;
    readonly path: (agent: AgentKey) => Effect.Effect<string | null>;
  }
>()("t3/fork/mission/MissionThumbnailRegistry") {}

export const makeMissionThumbnailRegistry = Effect.sync(() => {
  const entries = new Map<AgentKey, ThumbnailEntry>();
  const current = (agent: AgentKey, now: number): ThumbnailEntry | null => {
    const entry = entries.get(agent) ?? null;
    if (entry !== null && now - entry.receivedAt > MISSION_THUMBNAIL_TTL_MS) {
      entries.delete(agent);
      return null;
    }
    return entry;
  };
  return MissionThumbnailRegistry.of({
    put: Effect.fn("MissionThumbnailRegistry.put")((agent, imageDataUrl) =>
      Effect.map(Clock.currentTimeMillis, (receivedAt) => {
        entries.set(agent, { imageDataUrl, receivedAt });
      }),
    ),
    get: Effect.fn("MissionThumbnailRegistry.get")((agent) =>
      Effect.map(Clock.currentTimeMillis, (now) => current(agent, now)?.imageDataUrl ?? null),
    ),
    path: Effect.fn("MissionThumbnailRegistry.path")((agent) =>
      Effect.map(Clock.currentTimeMillis, (now) =>
        current(agent, now) === null ? null : missionThumbnailPath(agent),
      ),
    ),
  });
});

export const layer = Layer.effect(MissionThumbnailRegistry, makeMissionThumbnailRegistry);
