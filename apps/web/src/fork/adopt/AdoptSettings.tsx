/* oxlint-disable shadcn/no-unknown-classes -- Bring-over classes are defined in adopt.css. */
import { useId, useState } from "react";

import { previewAdopt, runAdopt, skipAdopt, useAdopt } from "./client";
import {
  STATUS_LABEL,
  adoptedSummary,
  linkSteps,
  pendingChanges,
  reentryLine,
  type AdoptItem,
} from "./model";

import "../design/tokens.css";
import "../design/design.css";
import "./adopt.css";

function ItemRow({
  item,
  replace,
  onReplace,
}: {
  readonly item: AdoptItem;
  readonly replace: boolean;
  readonly onReplace: (next: boolean) => void;
}) {
  const checkId = useId();
  return (
    <li className="whad-row">
      <div>
        <div className="whad-row-label">{item.label}</div>
        <div className="whad-row-detail">{item.detail}</div>
      </div>
      {item.status === "conflict" || item.status === "overwrite" ? (
        <label className="whad-check" htmlFor={checkId}>
          <input
            id={checkId}
            type="checkbox"
            checked={replace}
            onChange={(event) => onReplace(event.target.checked)}
          />
          Replace mine
        </label>
      ) : (
        <span className="whad-chip" data-status={item.status}>
          {STATUS_LABEL[item.status]}
        </span>
      )}
    </li>
  );
}

export function AdoptSettings() {
  const { status, preview, result, busy, error } = useAdopt();
  const [replace, setReplace] = useState<ReadonlySet<string>>(new Set());

  const toggle = (key: string, on: boolean) => {
    const next = new Set(replace);
    if (on) next.add(key);
    else next.delete(key);
    setReplace(next);
  };

  const source = status?.source;
  const found = source?.found === true;
  const items = preview?.items ?? [];
  const reentry = (result ?? preview ?? status)?.reentry ?? [];
  const notCopied = (result ?? preview ?? status)?.notCopied ?? [];
  const waiting = status === null && error === null;

  return (
    <section className="whad" aria-label="Bring over my T3 Code setup">
      <header>
        <h3 className="whad-title">Bring over my T3 Code setup</h3>
        <p className="whad-lead">
          Copies your agents, custom models, model order, favorites and enabled switches from T3
          Code Nightly on this machine. Keys and sign-ins are never copied.
        </p>
      </header>

      {error === null ? null : (
        <p className="whad-error" role="alert">
          {error}
        </p>
      )}

      {waiting ? <p className="whad-note">Looking for T3 Code…</p> : null}
      {source !== undefined && !found ? (
        <p className="whad-note">No T3 Code settings were found on this machine.</p>
      ) : null}

      {found ? (
        <div className="whad-actions">
          <button
            type="button"
            className="whad-button"
            data-quiet="true"
            disabled={busy}
            onClick={() => void previewAdopt([...replace])}
          >
            {preview === null ? "See what would change" : "Check again"}
          </button>
          <button
            type="button"
            className="whad-button"
            disabled={busy || (preview !== null && pendingChanges(items) === 0)}
            onClick={() => void runAdopt([...replace])}
          >
            {status?.adoptedAt === null ? "Bring it over" : "Bring over again"}
          </button>
          {status?.adoptedAt === null && status.dismissedAt === null ? (
            <button
              type="button"
              className="whad-button"
              data-quiet="true"
              disabled={busy}
              onClick={() => void skipAdopt()}
            >
              Not now
            </button>
          ) : null}
        </div>
      ) : null}

      {result === null ? null : <p className="whad-note">{adoptedSummary(result)}</p>}

      {items.length > 0 ? (
        <ul className="whad-list">
          {items.map((item) => (
            <ItemRow
              key={item.key}
              item={item}
              replace={replace.has(item.key) || item.status === "overwrite"}
              onReplace={(next) => toggle(item.key, next)}
            />
          ))}
        </ul>
      ) : null}

      {reentry.length > 0 ? (
        <div>
          <h4 className="whad-title">Enter these again</h4>
          <p className="whad-note">
            These were stored in T3 Code's secret store or a secret provider, so they were left
            empty here.
          </p>
          <ul className="whad-steps">
            {reentry.map((entry) => (
              <li key={`${entry.itemKey}/${entry.field}`}>{reentryLine(entry)}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {notCopied.length > 0 ? (
        <div>
          <h4 className="whad-title">Not copied</h4>
          <ul className="whad-steps">
            {notCopied.map((entry) => (
              <li key={entry.name}>
                <strong>{entry.name}</strong>: {entry.reason}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {(preview?.notes ?? []).map((note) => (
        <p key={note} className="whad-note">
          {note}
        </p>
      ))}

      <div>
        <h4 className="whad-title">See your T3 Code threads here</h4>
        <p className="whad-note">
          Link T3 Code as an environment instead of importing its projects.
          {source?.found === true && source.link.origin !== null
            ? ` T3 Code Nightly is ${source.link.running ? "running" : "not running"} at ${source.link.origin}.`
            : ""}
        </p>
        <ol className="whad-steps">
          {linkSteps(source?.found === true ? source.link : null).map((step) => (
            <li key={step.title}>
              <strong>{step.title}.</strong> {step.body}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
