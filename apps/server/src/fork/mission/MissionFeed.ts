import {
  OrchestratorMcpThreadListResult,
  type AgentActivitySnapshot,
  type EnvironmentId,
  type MissionWorker,
  type WheelhouseMachine,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as NodeOS from "node:os";

import * as HostProcess from "@t3tools/shared/HostProcess";

import { PeerLinks } from "../../peer/PeerLinks.ts";
import { PeerMcpClient } from "../../peer/PeerMcpClient.ts";
import { AgentControl } from "../browser/agents/AgentControl.ts";
import { readBenchHistory } from "./benchSource.ts";
import type { MissionBenchPoint, MissionFeedView } from "./feedSchema.ts";
import {
  emptySource,
  feedContentKey,
  joinMissionFeed,
  localMachine,
  machineFromText,
  sourceFromThreads,
  workersFromActivity,
  type MissionSourceResult,
} from "./joinFeed.ts";
import { MissionRunRegistry } from "./MissionRunRegistry.ts";
import { LocalThreadList } from "./LocalThreadList.ts";
import { MissionThumbnailRegistry } from "./MissionThumbnailRegistry.ts";

const LOCAL_POLL_MS = 1_000;
const PEER_POLL_MS = 15_000;
const BENCH_POLL_MS = 5 * 60_000;
const PEER_THREAD_LIMIT = 40;

export interface MissionPeer {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly machine: WheelhouseMachine;
}

/** Reads every linked environment's threads, read only. */
export interface MissionPeerReader {
  readonly read: (nowIso: string) => Effect.Effect<ReadonlyArray<MissionSourceResult>>;
}

export interface MissionFeedInputs {
  readonly machine: WheelhouseMachine;
  readonly registry: MissionRunRegistry["Service"];
  readonly thumbnails?: MissionThumbnailRegistry["Service"];
  readonly localThreads?: LocalThreadList["Service"];
  readonly activity: Effect.Effect<AgentActivitySnapshot | null>;
  readonly peers: MissionPeerReader;
  readonly bench: Effect.Effect<ReadonlyArray<MissionBenchPoint>>;
}

export class MissionFeed extends Context.Service<
  MissionFeed,
  {
    readonly current: Effect.Effect<MissionFeedView>;
    readonly changes: Stream.Stream<MissionFeedView>;
    readonly refresh: Effect.Effect<MissionFeedView>;
  }
>()("t3/fork/mission/MissionFeed") {}

export const makeMissionFeed = Effect.fn("MissionFeed.make")(function* (inputs: MissionFeedInputs) {
  const changes = yield* PubSub.sliding<MissionFeedView>(16);
  let peerResults: ReadonlyArray<MissionSourceResult> = [];
  let benchPoints: ReadonlyArray<MissionBenchPoint> = [];
  let lastPeerAt = Number.NEGATIVE_INFINITY;
  let lastBenchAt = Number.NEGATIVE_INFINITY;
  let revision = 0;
  let contentKey = "";
  let current: MissionFeedView = joinMissionFeed([], 0, DateTime.formatIso(DateTime.makeUnsafe(0)));
  const attachThumbnails = (workers: ReadonlyArray<MissionWorker>) => {
    const thumbnails = inputs.thumbnails;
    return thumbnails === undefined
      ? Effect.succeed(workers)
      : Effect.forEach(workers, (worker) =>
          thumbnails
            .path(worker.agent)
            .pipe(
              Effect.map((thumbnailPath) =>
                thumbnailPath === null ? worker : { ...worker, thumbnailPath },
              ),
            ),
        );
  };

  const collect = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const iso = DateTime.formatIso(DateTime.makeUnsafe(now));
    if (now - lastPeerAt >= PEER_POLL_MS) {
      lastPeerAt = now;
      peerResults = yield* inputs.peers.read(iso);
    }
    if (now - lastBenchAt >= BENCH_POLL_MS) {
      lastBenchAt = now;
      benchPoints = yield* inputs.bench;
    }
    const runs = yield* inputs.registry.read(now);
    const activity = yield* inputs.activity;
    const workers = activity ? workersFromActivity(activity, inputs.machine, iso) : [];
    const workersWithThumbnails = yield* attachThumbnails(workers);
    const local: MissionSourceResult = {
      ...emptySource("agent-control"),
      reachable: [inputs.machine],
      workers: workersWithThumbnails,
    };
    const threadRows =
      inputs.localThreads === undefined
        ? []
        : yield* inputs.localThreads
            .list({ limit: PEER_THREAD_LIMIT, includeSubagents: true })
            .pipe(Effect.orElseSucceed(() => []));
    const localThreadSource = sourceFromThreads("local:threads", inputs.machine, threadRows, iso);
    const localThreads = {
      ...localThreadSource,
      workers: yield* attachThumbnails(localThreadSource.workers),
    };
    const bench: MissionSourceResult = { ...emptySource("bench"), bench: benchPoints };
    const next = joinMissionFeed([runs, local, localThreads, ...peerResults, bench], revision, iso);
    const key = feedContentKey(next);
    if (key !== contentKey) {
      contentKey = key;
      revision += 1;
      current = { ...next, snapshot: { ...next.snapshot, revision } };
      yield* PubSub.publish(changes, current);
    } else {
      current = { ...current, snapshot: { ...current.snapshot, generatedAt: iso } };
    }
    return current;
  });

  yield* collect.pipe(
    Effect.andThen(Effect.sleep(Duration.millis(LOCAL_POLL_MS))),
    Effect.forever,
    Effect.forkScoped,
  );

  return MissionFeed.of({
    current: Effect.sync(() => current),
    refresh: collect,
    changes: Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.fromEffect(Effect.sync(() => current)),
          Stream.fromSubscription(subscription),
        );
      }),
    ),
  });
});

const livePeerReader = Effect.gen(function* () {
  const links = yield* Effect.serviceOption(PeerLinks);
  const client = yield* Effect.serviceOption(PeerMcpClient);
  if (Option.isNone(links) || Option.isNone(client))
    return { read: () => Effect.succeed([]) } satisfies MissionPeerReader;
  const readPeer = (peer: MissionPeer, iso: string) =>
    client.value
      .call({
        environmentId: peer.environmentId,
        tool: "t3_thread_list",
        arguments: { allProjects: true, includeSubagents: true, limit: PEER_THREAD_LIMIT },
        limits: { runtimeMode: "approval-required", interactionMode: "plan" },
        success: OrchestratorMcpThreadListResult,
      })
      .pipe(
        Effect.map((result) =>
          sourceFromThreads(`peer:${peer.environmentId}`, peer.machine, result.threads, iso),
        ),
        Effect.timeout(Duration.seconds(8)),
        Effect.orElseSucceed(() => emptySource(`peer:${peer.environmentId}`)),
      );
  return {
    read: (iso) =>
      links.value.list.pipe(
        Effect.map((summaries) =>
          summaries
            .filter((summary) => summary.status === "reachable")
            .map((summary) => ({
              environmentId: summary.environmentId,
              label: summary.label,
              machine:
                machineFromText(summary.label) ??
                machineFromText(summary.urls.join(" ")) ??
                ("cloud" as const),
            })),
        ),
        Effect.flatMap((peers) =>
          Effect.forEach(peers, (peer) => readPeer(peer, iso), { concurrency: 4 }),
        ),
        Effect.orElseSucceed(() => []),
      ),
  } satisfies MissionPeerReader;
});

export const layer = Layer.effect(
  MissionFeed,
  Effect.gen(function* () {
    const registry = yield* MissionRunRegistry;
    const control = yield* Effect.serviceOption(AgentControl);
    const peers = yield* livePeerReader;
    const localThreads = yield* Effect.serviceOption(LocalThreadList);
    const thumbnails = yield* Effect.serviceOption(MissionThumbnailRegistry);
    const machineName = yield* Config.String("SLP_WHEELHOUSE_MACHINE").pipe(Config.option);
    const benchDir = yield* Config.String("SLP_WHEELHOUSE_BENCH_DIR").pipe(Config.option);
    const wheelhouseHome = yield* Config.String("WHEELHOUSE_HOME").pipe(Config.option);
    const path = yield* Path.Path;
    const directory = Option.getOrElse(benchDir, () =>
      path.join(
        Option.getOrElse(wheelhouseHome, () =>
          path.join(NodeOS.homedir(), ".local", "share", "wheelhouse"),
        ),
        "bench",
      ),
    );
    const fileSystem = yield* FileSystem.FileSystem;
    const platform = yield* HostProcess.Platform;
    return yield* makeMissionFeed({
      machine: localMachine(Option.getOrUndefined(machineName), platform),
      registry,
      ...(Option.isSome(localThreads) ? { localThreads: localThreads.value } : {}),
      ...(Option.isSome(thumbnails) ? { thumbnails: thumbnails.value } : {}),
      activity: Option.match(control, {
        onNone: () => Effect.succeed(null),
        onSome: (service) => service.activity.pipe(Effect.orElseSucceed(() => null)),
      }),
      peers,
      bench: readBenchHistory(directory).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      ),
    });
  }),
);
