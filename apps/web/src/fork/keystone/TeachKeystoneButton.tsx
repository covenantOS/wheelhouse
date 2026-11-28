import type { ActiveTeachSession, KeystoneExecutionTarget } from "@t3tools/contracts";
import { CircleDotIcon, CloudIcon, LaptopIcon, LockIcon, SquareIcon } from "lucide-react";

import { Button } from "~/components/ui/button";

import {
  finishTeachKeystone,
  setKeystoneExecutionTarget,
  startTeachKeystone,
  useKeystoneUiState,
  type CompiledTeachSummary,
} from "./client";

export interface TeachKeystoneButtonProps {
  readonly activeTeach?: ActiveTeachSession | null | undefined;
  readonly executionTarget?: KeystoneExecutionTarget | undefined;
  readonly lastCompiled?: CompiledTeachSummary | null | undefined;
  readonly defaultGoal?: string | undefined;
  readonly busy?: boolean | undefined;
  readonly error?: string | null | undefined;
  readonly onStartTeach?: ((goal: string) => void) | undefined;
  readonly onFinishTeach?: ((recordingId: string) => void) | undefined;
  readonly onChangeTarget?: ((target: KeystoneExecutionTarget) => void) | undefined;
}

const DEFAULT_TEACH_GOAL = "Record task on active tab";

/**
 * One-click "Teach Keystone" toolbar control with local secret scrubbing and execution target
 * toggle: Local ($0 compute) vs Keystone Computer (background cloud compute).
 */
export function TeachKeystoneButton(props: TeachKeystoneButtonProps) {
  const ui = useKeystoneUiState();
  const activeTeach = props.activeTeach === undefined ? ui.status.activeTeach : props.activeTeach;
  const target = props.executionTarget ?? ui.status.cloud.executionTarget;
  const lastCompiled = props.lastCompiled === undefined ? ui.lastCompiled : props.lastCompiled;
  const busy = props.busy ?? ui.busy;
  const errorMessage = props.error !== undefined ? props.error : ui.error;

  const handleStart = () => {
    const goal = props.defaultGoal ?? DEFAULT_TEACH_GOAL;
    if (props.onStartTeach !== undefined) {
      props.onStartTeach(goal);
      return;
    }
    void startTeachKeystone(goal);
  };

  const handleFinish = () => {
    if (activeTeach === null) return;
    if (props.onFinishTeach !== undefined) {
      props.onFinishTeach(activeTeach.recordingId);
      return;
    }
    void finishTeachKeystone(activeTeach.recordingId);
  };

  const handleTarget = (next: KeystoneExecutionTarget) => {
    if (props.onChangeTarget !== undefined) {
      props.onChangeTarget(next);
      return;
    }
    void setKeystoneExecutionTarget(next);
  };

  return (
    <div data-keystone-teach-control="" className="flex items-center gap-1.5">
      {activeTeach === null ? (
        <Button
          size="xs"
          variant="outline"
          disabled={busy}
          onClick={handleStart}
          aria-label="Teach Keystone on this tab"
        >
          <CircleDotIcon className="size-3.5" aria-hidden="true" />
          <span>Teach Keystone</span>
        </Button>
      ) : (
        <div className="flex items-center gap-1.5 rounded-md border border-warning/40 bg-warning-surface px-2 py-0.5 text-xs">
          <LockIcon className="size-3 shrink-0 text-warning-foreground" aria-hidden="true" />
          <span className="font-medium text-foreground">
            Teaching ({activeTeach.eventCount} steps)
          </span>
          <span className="text-muted-foreground">Secrets stay local</span>
          <Button
            size="xs"
            variant="default"
            disabled={busy}
            onClick={handleFinish}
            aria-label="Finish teaching Keystone"
          >
            <SquareIcon className="size-3" aria-hidden="true" />
            <span>Finish</span>
          </Button>
        </div>
      )}

      <div
        role="group"
        aria-label="Keystone execution target"
        className="inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5 text-2xs"
      >
        <button
          type="button"
          aria-pressed={target === "local"}
          aria-label="Local (this computer + your subscriptions, $0 compute)"
          onClick={() => handleTarget("local")}
          className={
            target === "local"
              ? "inline-flex items-center gap-1 rounded bg-background px-1.5 py-0.5 font-medium text-foreground shadow-xs"
              : "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground hover:text-foreground"
          }
        >
          <LaptopIcon className="size-3" aria-hidden="true" />
          <span>Local ($0 compute)</span>
        </button>
        <button
          type="button"
          aria-pressed={target === "keystone_computer"}
          aria-label="Keystone Computer (background cloud compute)"
          onClick={() => handleTarget("keystone_computer")}
          className={
            target === "keystone_computer"
              ? "inline-flex items-center gap-1 rounded bg-background px-1.5 py-0.5 font-medium text-foreground shadow-xs"
              : "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground hover:text-foreground"
          }
        >
          <CloudIcon className="size-3" aria-hidden="true" />
          <span>Keystone Computer</span>
        </button>
      </div>

      {lastCompiled !== null && activeTeach === null ? (
        <span data-keystone-teach-summary="" className="text-2xs text-muted-foreground">
          Saved {lastCompiled.toolName} ({lastCompiled.stepCount} steps,{" "}
          {lastCompiled.scrubbedCount} scrubbed)
        </span>
      ) : null}

      {errorMessage ? (
        <span role="alert" data-keystone-teach-error="" className="text-2xs text-destructive">
          {errorMessage}
        </span>
      ) : null}
    </div>
  );
}
