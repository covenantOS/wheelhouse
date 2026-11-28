/* oxlint-disable shadcn/no-unknown-classes -- Mission classes are defined in mission.css. */
import type { MissionGoal } from "@t3tools/contracts";
import type { CSSProperties } from "react";

import { formatIn } from "../feed/model";

export function GoalsView({
  goals,
  now,
}: {
  readonly goals: ReadonlyArray<MissionGoal>;
  readonly now: number;
}) {
  if (goals.length === 0)
    return (
      <p className="wh-empty">No goals yet. The bot adds one when you give it a standing target.</p>
    );
  return (
    <ol className="wh-goals">
      {goals.map((goal) => {
        const ratio = goal.total === 0 ? 0 : goal.done / goal.total;
        const met = goal.total > 0 && goal.done >= goal.total;
        return (
          <li key={goal.id} className="wh-goal">
            <div className="wh-goal-text">
              <h3>{goal.title}</h3>
              <p>
                {met
                  ? "Met"
                  : goal.nextCheckAt
                    ? `Next check ${formatIn(goal.nextCheckAt, now)}`
                    : "No check scheduled"}
              </p>
            </div>
            <div
              className="wh-goal-meter"
              role="meter"
              aria-label={goal.title}
              aria-valuemin={0}
              aria-valuemax={goal.total}
              aria-valuenow={goal.done}
              style={{ "--fill": ratio } as CSSProperties}
            >
              <span />
            </div>
            <p className="wh-goal-count wh-num">
              {goal.done}
              <span> of {goal.total}</span>
            </p>
          </li>
        );
      })}
    </ol>
  );
}
