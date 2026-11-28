import { useEffect, useReducer, useState } from "react";

import type { ArcImportProgress, ArcImportResult, SlpBrowserBridge } from "@t3tools/contracts";

import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { cn } from "~/lib/utils";

import {
  allCountsMatch,
  canStart,
  countRows,
  initialWizardState,
  progressFraction,
  progressLabel,
  toImportOptions,
  warningCopy,
  wizardReducer,
} from "./importWizard.logic.ts";

export interface ImportWizardProps {
  readonly bridge: SlpBrowserBridge;
  readonly onDone?: () => void;
}

const StepHeading = ({ children }: { readonly children: string }) => (
  <h2 className="text-lg font-semibold text-foreground">{children}</h2>
);

const OptionRow = (props: {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly onChange: (checked: boolean) => void;
}) => (
  <div className="flex items-start gap-3 py-2">
    <Checkbox
      id={props.id}
      checked={props.checked}
      disabled={props.disabled}
      onCheckedChange={(checked) => props.onChange(checked === true)}
    />
    <div className="grid gap-0.5">
      <Label htmlFor={props.id}>{props.label}</Label>
      {props.hint === undefined ? null : (
        <p className="text-sm text-muted-foreground">{props.hint}</p>
      )}
    </div>
  </div>
);

export function ImportWizard({ bridge, onDone }: ImportWizardProps) {
  const [state, dispatch] = useReducer(wizardReducer, undefined, initialWizardState);
  const [picking, setPicking] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reads Arc's install from the desktop bridge, which is outside React.
  useEffect(() => {
    let cancelled = false;
    bridge.detectArc().then(
      (detection) => {
        if (!cancelled) dispatch({ type: "detected", detection });
      },
      (error: unknown) => {
        if (!cancelled) {
          dispatch({
            type: "detect-failed",
            message: error instanceof Error ? error.message : "Arc could not be checked.",
          });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [bridge]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the progress bar in step with the bridge's event stream while mounted.
  useEffect(() => {
    return bridge.onImportProgress((progress: ArcImportProgress) => {
      dispatch({ type: "progress", progress });
    });
  }, [bridge]);

  const start = async () => {
    dispatch({ type: "started" });
    try {
      const result = (await bridge.importArc(toImportOptions(state.options))) as
        | ArcImportResult
        | undefined;
      if (result === undefined) {
        dispatch({ type: "failed", message: "The import returned nothing." });
        return;
      }
      dispatch({ type: "finished", result });
    } catch (error) {
      dispatch({
        type: "failed",
        message: error instanceof Error ? error.message : "The import failed.",
      });
    }
  };

  const pickFile = async () => {
    setPicking(true);
    const path = await bridge.pickPasswordFile().finally(() => setPicking(false));
    if (path !== null) {
      dispatch({
        type: "option-changed",
        options: { passwordsCsvPath: path, includePasswords: true },
      });
    }
  };

  if (state.step === "detect") {
    return (
      <div className="grid gap-2 p-6">
        <StepHeading>Looking for Arc</StepHeading>
        <p className="text-sm text-muted-foreground">Reading Arc's data folder.</p>
      </div>
    );
  }

  if (state.step === "error") {
    return (
      <div className="grid gap-4 p-6">
        <StepHeading>Import stopped</StepHeading>
        <p className="text-sm text-destructive">{state.error}</p>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => dispatch({ type: "restart" })}>
            Try again
          </Button>
        </div>
      </div>
    );
  }

  if (state.step === "running") {
    const fraction = progressFraction(state.progress);
    return (
      <div className="grid gap-4 p-6">
        <StepHeading>Importing from Arc</StepHeading>
        <p className="text-sm text-muted-foreground">{progressLabel(state.progress)}</p>
        <div
          className="h-1.5 w-full overflow-hidden rounded-full bg-secondary"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(fraction * 100)}
        >
          <div
            className="h-full rounded-full bg-primary transition-[width] duration-200"
            style={{ width: `${Math.round(fraction * 100)}%` }}
          />
        </div>
      </div>
    );
  }

  if (state.step === "done" && state.result !== null) {
    const rows = countRows(state.result.imported, state.detection?.counts ?? null);
    const matches = allCountsMatch(rows);
    return (
      <div className="grid gap-5 p-6">
        <div className="grid gap-1">
          <StepHeading>Imported from Arc</StepHeading>
          <p className="text-sm text-muted-foreground">
            {matches
              ? "Every count matches Arc."
              : "Some counts differ from Arc. The rows below show where."}
          </p>
        </div>
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-muted-foreground">
              <th className="py-1 font-medium">Item</th>
              <th className="py-1 text-right font-medium">Arc</th>
              <th className="py-1 text-right font-medium">Imported</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className="border-t border-border/60">
                <td className="py-1.5">{row.label}</td>
                <td className="py-1.5 text-right tabular-nums text-muted-foreground">
                  {row.arc === null ? "n/a" : row.arc.toLocaleString()}
                </td>
                <td
                  className={cn(
                    "py-1.5 text-right tabular-nums",
                    row.matches ? "text-foreground" : "text-destructive",
                  )}
                >
                  {row.imported.toLocaleString()}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {state.result.warnings.length === 0 ? null : (
          <ul className="grid gap-1 text-sm text-muted-foreground">
            {warningCopy(state.result.warnings).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
        <div className="flex justify-end">
          <Button onClick={onDone}>Done</Button>
        </div>
      </div>
    );
  }

  const detection = state.detection;
  if (detection === null || !detection.found) {
    return (
      <div className="grid gap-4 p-6">
        <StepHeading>Arc was not found</StepHeading>
        <p className="text-sm text-muted-foreground">
          Install Arc on this PC, or open it once so it writes its data folder.
        </p>
        <div>
          <Button variant="outline" onClick={() => dispatch({ type: "restart" })}>
            Check again
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="grid gap-5 p-6">
      <div className="grid gap-1">
        <StepHeading>Import from Arc</StepHeading>
        <p className="text-sm text-muted-foreground">
          {detection.counts === null
            ? "Arc's sidebar could not be read."
            : `${detection.counts.spaces} spaces, ${detection.counts.pinned} pinned, ${detection.counts.favorites} favorites, ${detection.counts.passwords} passwords.`}
        </p>
      </div>

      <div className="grid">
        <OptionRow
          id="import-today"
          label="Today tabs"
          hint="Tabs that are open in Arc right now."
          checked={state.options.includeTodayTabs}
          onChange={(checked) =>
            dispatch({ type: "option-changed", options: { includeTodayTabs: checked } })
          }
        />
        <OptionRow
          id="import-cookies"
          label="Cookies"
          hint="Keeps you signed in to the sites you use in Arc."
          checked={state.options.includeCookies}
          onChange={(checked) =>
            dispatch({ type: "option-changed", options: { includeCookies: checked } })
          }
        />
        <OptionRow
          id="import-passwords"
          label="Passwords"
          hint={
            detection.passwordsNeedCsv
              ? "Arc encrypts these with a key only Arc can read. Export them from Arc's password settings and pick the file."
              : "Copied from Arc and encrypted with this PC's key store."
          }
          checked={state.options.includePasswords}
          disabled={detection.passwordsNeedCsv && state.options.passwordsCsvPath === null}
          onChange={(checked) =>
            dispatch({ type: "option-changed", options: { includePasswords: checked } })
          }
        />
      </div>

      <div className="grid gap-2">
        <Label htmlFor="password-file">Password file</Label>
        <div className="flex gap-2">
          <Input
            id="password-file"
            value={state.options.passwordsCsvPath ?? ""}
            placeholder="Arc's password CSV, or a Bitwarden export"
            onChange={(event) =>
              dispatch({
                type: "option-changed",
                options: {
                  passwordsCsvPath: event.target.value === "" ? null : event.target.value,
                },
              })
            }
          />
          <Button variant="outline" disabled={picking} onClick={() => void pickFile()}>
            Browse
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">
          Optional. Arc's CSV or an unencrypted Bitwarden JSON or CSV export.
        </p>
      </div>

      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button disabled={!canStart(state)} onClick={() => void start()}>
          Import
        </Button>
      </div>
    </div>
  );
}
