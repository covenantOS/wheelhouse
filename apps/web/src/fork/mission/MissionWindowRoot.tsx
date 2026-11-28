/* oxlint-disable shadcn/no-unknown-classes -- Mission classes are defined in mission.css. */
import "../design/tokens.css";
import "../design/design.css";
import "./mission.css";

import {
  MISSION_VIEWS,
  ThreadId,
  type BrowserWindowId,
  type MissionView,
  type MissionWorker,
} from "@t3tools/contracts";
import { XIcon } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import { cn } from "~/lib/utils";
import { demoFeed } from "./feed/demoFeed";
import type { MissionFeedView } from "./feed/feedSchema";
import { identityColor } from "./feed/identity";
import {
  MACHINES,
  MACHINE_LABEL,
  STATE_TONE,
  countWorkers,
  officeWorkers,
  runOf,
  stateLabel,
} from "./feed/model";
import {
  stopThreadAgent,
  useLiveMissionFeed,
  useNow,
  type FeedStatus,
} from "./feed/useMissionFeed";
import { createRunActions } from "../runs/client";
import "../runs/runs.css";
import { OfficeStage } from "./office/OfficeStage";
import type { OfficeRenderer } from "./office/officeRenderer";
import { RunDetail, type RunActions } from "./run/RunDetail";
import { BenchView } from "./views/BenchView";
import { BoardView } from "./views/BoardView";
import { CacheView } from "./views/CacheView";
import { GoalsView } from "./views/GoalsView";
import { GridView } from "./views/GridView";
import { TimelineView } from "./views/TimelineView";

const VIEW_LABEL: Record<MissionView, string> = {
  office: "Office",
  grid: "Grid",
  board: "Board",
  timeline: "Timeline",
  goals: "Goals",
  cache: "Cache and cost",
  bench: "Bench",
};

let cachedSearch: { readonly view: MissionView | null; readonly demo: number | null } | null = null;

function subscribeHashChange(listener: () => void): () => void {
  const update = () => {
    cachedSearch = null;
    listener();
  };
  window.addEventListener("hashchange", update);
  return () => window.removeEventListener("hashchange", update);
}

function readCachedSearch(): { readonly view: MissionView | null; readonly demo: number | null } {
  cachedSearch ??= readSearch();
  return cachedSearch;
}

function readSearch() {
  if (typeof window === "undefined") return { view: null, demo: null };
  const params = new URLSearchParams(window.location.search);
  const view = params.get("view");
  const demo = params.get("demo");
  return {
    view: MISSION_VIEWS.includes(view as MissionView) ? (view as MissionView) : null,
    demo: demo === null ? null : Math.min(60, Math.max(1, Number(demo) || 14)),
  };
}

const DEMO_FLIPS: ReadonlyArray<readonly [number, MissionWorker["state"], MissionWorker["state"]]> =
  [
    [0, "working", "waiting-on-human"],
    [2, "working", "rate-limited"],
  ];

/** A demo feed that changes a couple of workers every few seconds, so motion can be reviewed. */
function useDemoFeed(count: number | null, frozenNow: number | undefined): MissionFeedView | null {
  const [origin] = useState(() => frozenNow ?? Date.now());
  const [tick, setTick] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- advances the demo feed on a timer while it is shown
  useEffect(() => {
    if (count === null || frozenNow !== undefined) return;
    const timer = setInterval(() => setTick((value) => value + 1), 5_000);
    return () => clearInterval(timer);
  }, [count, frozenNow]);
  if (count === null) return null;
  const now = origin + tick * 5_000;
  const base = demoFeed({ now, count });
  const workers = base.snapshot.workers.map((worker, index) => {
    const flip = DEMO_FLIPS.find(([at]) => at === index);
    if (!flip || tick % 2 === 0) return worker;
    return {
      ...worker,
      state: flip[2],
      step: flip[2] === "waiting-on-human" ? "Send the quote to the customer?" : "Retry-After 30 s",
      pendingAsks: flip[2] === "waiting-on-human" ? 1 : 0,
      resumesAt:
        flip[2] === "rate-limited" ? new Date(now + 30_000).toISOString() : worker.resumesAt,
    };
  });
  return { ...base, snapshot: { ...base.snapshot, revision: tick + 1, workers } };
}

export interface MissionControlProps {
  readonly feed: MissionFeedView | null;
  readonly status: FeedStatus;
  readonly initialView?: MissionView;
  readonly frozenNow?: number;
  readonly frozenAt?: number;
  readonly onOfficeFrame?: (renderer: OfficeRenderer) => void;
  readonly actions?: RunActions;
}

const canStop = (worker: MissionWorker) =>
  worker.agent.startsWith("thread:") && worker.runId === null;

export function MissionControl({
  feed,
  status,
  initialView = "office",
  frozenNow,
  frozenAt,
  onOfficeFrame,
  actions,
}: MissionControlProps) {
  const now = useNow(frozenNow);
  const [view, setView] = useState<MissionView>(initialView);
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedRun, setSelectedRun] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- number keys switch views instantly, Escape closes the inspector
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, [contenteditable='true'], [role='slider']")) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const index = Number(event.key) - 1;
      if (index >= 0 && index < MISSION_VIEWS.length) {
        setView(MISSION_VIEWS[index]!);
        event.preventDefault();
      } else if (event.key === "Escape") {
        setSelected(null);
        setSelectedRun(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const workers = feed?.snapshot.workers ?? [];
  const counts = countWorkers(workers);
  const leaveBucket = Math.floor(now / 30_000);
  const inOffice = feed ? officeWorkers(feed, leaveBucket * 30_000) : [];
  const reachable = new Set(feed?.snapshot.peersReachable ?? []);

  const selectWorker = (agent: string | null) => {
    setSelected(agent);
    setSelectedRun(null);
  };
  const selectRun = (runId: string) => {
    setSelectedRun(runId);
    setSelected(null);
  };
  const onStop = (worker: MissionWorker) => {
    void stopThreadAgent(ThreadId.make(worker.agent.slice("thread:".length)));
  };

  const selectedWorker = selected
    ? (workers.find((worker) => worker.agent === selected) ?? null)
    : null;
  const inspectedRun = feed
    ? selectedRun
      ? (feed.runs.find((run) => run.runId === selectedRun) ?? null)
      : selectedWorker
        ? runOf(feed, selectedWorker)
        : null
    : null;
  const inspectedWorker =
    selectedWorker ??
    (inspectedRun ? (workers.find((worker) => worker.runId === inspectedRun.runId) ?? null) : null);
  const inspecting = inspectedWorker !== null || inspectedRun !== null;

  return (
    <div className="wh wh-mc" data-view={view}>
      <header className="wh-mc-head">
        <h1>Mission control</h1>
        <nav className="wh-mc-views" aria-label="Views" role="tablist">
          {MISSION_VIEWS.map((id, index) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={id === view}
              aria-keyshortcuts={String(index + 1)}
              onClick={() => setView(id)}
            >
              {VIEW_LABEL[id]}
            </button>
          ))}
        </nav>
        <div className="wh-mc-status">
          <span className={cn("wh-count is-canary", counts.waiting === 0 && "is-zero")}>
            <span className="wh-num">{counts.asks}</span> waiting on you
          </span>
          <span className="wh-count">
            <span className="wh-num">{counts.working}</span> working
          </span>
          <span className="wh-count">
            <span className="wh-num">{counts.paused}</span> paused
          </span>
          <span className={cn("wh-count is-red", counts.failed === 0 && "is-zero")}>
            <span className="wh-num">{counts.failed}</span> failed
          </span>
          <ul className="wh-machines" aria-label="Machines">
            {MACHINES.map((machine) => (
              <li key={machine} className={reachable.has(machine) ? "is-up" : "is-down"}>
                {MACHINE_LABEL[machine]}
                <span className="sr-only">
                  {reachable.has(machine) ? " linked" : " not linked"}
                </span>
              </li>
            ))}
          </ul>
          {status === "offline" ? <span className="wh-feed-offline">Reconnecting</span> : null}
        </div>
      </header>

      <div className={cn("wh-mc-body", inspecting && "is-inspecting")}>
        <main className="wh-mc-main" role="tabpanel" aria-label={VIEW_LABEL[view]}>
          {feed === null ? (
            <p className="wh-empty">
              {status === "offline" ? "Can't reach this machine's server." : "Connecting"}
            </p>
          ) : view === "office" ? (
            <OfficeStage
              view={feed}
              workers={inOffice}
              now={now}
              selected={selected}
              onSelect={selectWorker}
              {...(frozenAt === undefined ? {} : { frozenAt })}
              {...(onOfficeFrame ? { onFrame: onOfficeFrame } : {})}
            />
          ) : view === "grid" ? (
            <GridView
              workers={workers}
              now={now}
              selected={selected}
              onSelect={selectWorker}
              onStop={onStop}
              canStop={canStop}
            />
          ) : view === "board" ? (
            <BoardView workers={workers} now={now} selected={selected} onSelect={selectWorker} />
          ) : view === "timeline" ? (
            <TimelineView
              view={feed}
              now={now}
              selectedRun={inspectedRun?.runId ?? null}
              onSelectRun={selectRun}
            />
          ) : view === "goals" ? (
            <GoalsView goals={feed.snapshot.goals} now={now} />
          ) : view === "cache" ? (
            <CacheView view={feed} />
          ) : (
            <BenchView points={feed.bench} />
          )}
        </main>
        {feed && inspecting ? (
          <aside className="wh-inspector" aria-label="Inspector">
            <header className="wh-inspector-head">
              {inspectedWorker ? (
                <div className="wh-inspector-who">
                  <span
                    className="wh-swatch is-large"
                    style={{ background: identityColor(inspectedWorker) }}
                    aria-hidden="true"
                  />
                  <div>
                    <h2>
                      {inspectedWorker.label} <span>{inspectedWorker.model}</span>
                    </h2>
                    <p>
                      <span
                        className={cn("wh-tone-chip", `is-${STATE_TONE[inspectedWorker.state]}`)}
                      >
                        {stateLabel(inspectedWorker, now)}
                      </span>
                      <span>{MACHINE_LABEL[inspectedWorker.machine]}</span>
                    </p>
                  </div>
                </div>
              ) : inspectedRun ? (
                <h2>Run on {MACHINE_LABEL[inspectedRun.machine]}</h2>
              ) : null}
              <button
                type="button"
                className="wh-icon-button"
                onClick={() => selectWorker(null)}
                aria-label="Close inspector"
              >
                <XIcon aria-hidden="true" />
              </button>
            </header>
            {inspectedWorker?.step && !inspectedRun ? (
              <p className="wh-inspector-step">{inspectedWorker.step}</p>
            ) : null}
            {inspectedRun ? (
              <RunDetail
                view={feed}
                run={inspectedRun}
                worker={inspectedWorker}
                now={now}
                {...(actions ? { actions } : {})}
              />
            ) : (
              <p className="wh-run-empty">This agent has no recorded run yet.</p>
            )}
          </aside>
        ) : null}
      </div>
    </div>
  );
}

/** The `/mission/$windowId` window: the live feed, or `?demo=N` workers from the fixture. */
export function MissionWindowRoot(props: { readonly windowId: BrowserWindowId }) {
  const search = useSyncExternalStore(subscribeHashChange, readCachedSearch, readCachedSearch);
  const demo = useDemoFeed(search.demo, undefined);
  const live = useLiveMissionFeed(search.demo === null);
  const [notice, setNotice] = useState<string | null>(null);
  const actions = createRunActions(setNotice);
  return (
    <div data-window-id={props.windowId} className="contents">
      <MissionControl
        key={search.view ?? "office"}
        feed={demo ?? live.view}
        status={demo ? "live" : live.status}
        initialView={search.view ?? "office"}
        actions={actions}
      />
      {notice ? (
        <button
          type="button"
          className="wh-run-notice"
          role="status"
          onClick={() => setNotice(null)}
        >
          {notice}
        </button>
      ) : null}
    </div>
  );
}
