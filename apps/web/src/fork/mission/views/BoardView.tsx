/* oxlint-disable shadcn/no-unknown-classes -- Mission classes are defined in mission.css. */
import type { MissionWorker, RunState } from "@t3tools/contracts";

import { cn } from "~/lib/utils";
import { identityColor } from "../feed/identity";
import { MACHINE_LABEL, formatAgo, formatCost, stateLabel } from "../feed/model";

interface Column {
  readonly id: string;
  readonly title: string;
  readonly states: ReadonlyArray<RunState>;
  readonly tone: string;
}

const COLUMNS: ReadonlyArray<Column> = [
  { id: "inbox", title: "Needs you", states: ["waiting-on-human"], tone: "canary" },
  { id: "working", title: "Working", states: ["working"], tone: "carbon" },
  {
    id: "paused",
    title: "Paused",
    states: ["snoozed", "rate-limited", "blocked"],
    tone: "graphite",
  },
  { id: "failed", title: "Failed", states: ["failed"], tone: "red" },
  { id: "done", title: "Done", states: ["finished", "stopped"], tone: "green" },
];

export function BoardView({
  workers,
  now,
  selected,
  onSelect,
}: {
  readonly workers: ReadonlyArray<MissionWorker>;
  readonly now: number;
  readonly selected: string | null;
  readonly onSelect: (agent: string) => void;
}) {
  return (
    <div className="wh-board">
      {COLUMNS.map((column) => {
        const cards = workers.filter((worker) => column.states.includes(worker.state));
        const asks = cards.reduce((sum, worker) => sum + Math.max(1, worker.pendingAsks), 0);
        return (
          <section
            key={column.id}
            className={cn("wh-board-col", `is-${column.tone}`)}
            aria-label={column.title}
          >
            <h2>
              {column.title}
              <span className="wh-num">{column.id === "inbox" ? asks : cards.length}</span>
            </h2>
            {cards.length === 0 ? (
              <p className="wh-board-empty">
                {column.id === "inbox" ? "Nothing needs you." : "None"}
              </p>
            ) : (
              <ul>
                {cards.map((worker) => (
                  <li key={worker.agent}>
                    <button
                      type="button"
                      className={cn("wh-card", worker.agent === selected && "is-selected")}
                      onClick={() => onSelect(worker.agent)}
                    >
                      <span className="wh-card-who">
                        <span
                          className="wh-swatch"
                          style={{ background: identityColor(worker) }}
                          aria-hidden="true"
                        />
                        <strong>{worker.label}</strong>
                        <span>{MACHINE_LABEL[worker.machine]}</span>
                        {worker.pendingAsks > 1 ? (
                          <span className="wh-card-asks">{worker.pendingAsks} asks</span>
                        ) : null}
                      </span>
                      <span className="wh-card-step">{worker.step ?? stateLabel(worker, now)}</span>
                      <span className="wh-card-meta">
                        <span>
                          {column.id === "paused"
                            ? stateLabel(worker, now)
                            : formatAgo(worker.updatedAt, now)}
                        </span>
                        {worker.costUsd !== null ? (
                          <span className="wh-num">{formatCost(worker.costUsd)}</span>
                        ) : null}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}
