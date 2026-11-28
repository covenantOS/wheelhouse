/* oxlint-disable shadcn/no-unknown-classes -- Carbon Copy classes are defined in human.css. */
import { Check, CircleSlash, Maximize2, Monitor, Pencil, Smartphone, X } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import type { HumanAnswer, HumanAskKind, RiskClass } from "@t3tools/contracts";

import { Stamp } from "../design/primitives/Stamp";
import { useHuman, type CoBrowseState, type HumanPresence } from "./client";
import {
  DEVICE_LABEL,
  DEMO_ASKS,
  RISK_LABEL,
  formAnswer,
  formFields,
  formReady,
  groupByRun,
  humanCard,
  initialBatchRows,
  numberAnswer,
  type BatchRowState,
  type HumanCard,
  type HumanPendingAsk,
} from "./model";

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

/** What Will chose, so the card can stamp it. */
interface StampedAnswer {
  readonly id: string;
  readonly kind: "approved" | "void";
  readonly at: number;
}

export interface HumanSheetProps {
  readonly asks: ReadonlyArray<HumanPendingAsk>;
  readonly presence?: ReadonlyArray<HumanPresence> | undefined;
  readonly cobrowse?: CoBrowseState | undefined;
  readonly stamped?: StampedAnswer | null | undefined;
  readonly onAnswer?:
    | ((
        card: HumanCard,
        value: unknown,
        remember: "none" | "site" | "agent",
        batch?: ReadonlyArray<BatchVerdict>,
      ) => void)
    | undefined;
  readonly onStop?:
    | ((target: { readonly runId: string | null; readonly threadId: string | null }) => void)
    | undefined;
  readonly onCobrowseEnabled?: ((enabled: boolean) => void) | undefined;
  readonly onGrant?: ((input: GrantInput) => void) | undefined;
  readonly onRevoke?: ((id: string) => void) | undefined;
  readonly onDismissIssued?: (() => void) | undefined;
}

export interface GrantInput {
  readonly guest: string;
  readonly guestKind: "teammate" | "teammate-agent";
  readonly target:
    | { readonly _tag: "Tab"; readonly tabId: string }
    | { readonly _tag: "Space"; readonly spaceId: string };
  readonly mode: "read" | "act";
  readonly classes: ReadonlyArray<RiskClass>;
  readonly expiresInMinutes: number;
}

export interface BatchVerdict {
  readonly rowId: string;
  readonly verdict: "approve" | "edit" | "skip";
  readonly edited: string | null;
}

function HumanSheet({
  asks,
  presence = [],
  cobrowse,
  stamped = null,
  onAnswer,
  onStop,
  onCobrowseEnabled,
  onGrant,
  onRevoke,
  onDismissIssued,
}: HumanSheetProps) {
  const cards = asks.map(humanCard);
  const groups = groupByRun(cards);
  return (
    <section className="whh-sheet wh-surface wh-surface--sheet" aria-label="Ask Will">
      <header className="whh-sheet-head">
        <h2>
          Ask Will <span className="whh-count">{cards.length}</span>
        </h2>
        <PresenceChip presence={presence} />
      </header>
      <div className="whh-groups">
        {groups.length === 0 ? <p className="whh-empty">No agent is waiting on you.</p> : null}
        {groups.map((group) => (
          <section className="whh-run" key={group.key} aria-label={`Run from ${group.agent}`}>
            <header className="whh-run-head">
              <span className="whh-agent">{group.agent}</span>
              <span className="wh-serial">{group.runId ?? group.threadId ?? "no run"}</span>
              <button
                type="button"
                className="whh-btn is-quiet"
                onClick={() => onStop?.({ runId: group.runId, threadId: group.threadId })}
              >
                Stop run
              </button>
            </header>
            {group.cards.map((card) => (
              <AskCard
                key={card.id}
                card={card}
                stamped={stamped?.id === card.id ? stamped : null}
                onAnswer={(value, remember, batch) => onAnswer?.(card, value, remember, batch)}
              />
            ))}
          </section>
        ))}
      </div>
      {cobrowse === undefined ? null : (
        <CoBrowsePanel
          state={cobrowse}
          onEnabled={onCobrowseEnabled}
          onGrant={onGrant}
          onRevoke={onRevoke}
          onDismissIssued={onDismissIssued}
        />
      )}
    </section>
  );
}

/** Where Will is, and where the ask went when nobody answered it in time. */
function PresenceChip({ presence }: { readonly presence: ReadonlyArray<HumanPresence> }) {
  const freshest = presence.reduce<HumanPresence | null>((best, entry) => {
    if (best === null || entry.lastInputAt > best.lastInputAt) return entry;
    return best;
  }, null);
  if (freshest === null) {
    return <span className="whh-chip is-idle">Waiting on your browser</span>;
  }
  return (
    <span className="whh-chip">
      {freshest.device === "phone" ? (
        <Smartphone aria-hidden="true" />
      ) : (
        <Monitor aria-hidden="true" />
      )}
      You are on {DEVICE_LABEL[freshest.device].toLowerCase()}
    </span>
  );
}

/** The chip that says the phone already took the ask. */
function EscalationChip({ card }: { readonly card: HumanCard }) {
  if (!card.escalated) return null;
  return <span className="whh-chip is-phone">Waiting on your phone</span>;
}

type RememberChoice = "none" | "site" | "agent";

const answerFor = (
  card: HumanCard,
  state: {
    readonly selected: ReadonlyArray<string>;
    readonly text: string;
    readonly number: string;
    readonly path: string;
    readonly note: string;
    readonly form: Readonly<Record<string, string>>;
  },
): unknown => {
  const kind = card.kind;
  switch (kind._tag) {
    case "Confirm":
      return true;
    case "Choice":
      return kind.multiple ? state.selected : (state.selected[0] ?? null);
    case "PickTab":
    case "PickElement":
    case "PickFile":
      return state.path.trim() !== "" ? state.path.trim() : (state.selected[0] ?? null);
    case "Text":
      return state.text;
    case "Number":
      return numberAnswer(state.number);
    case "Form":
      return formAnswer(formFields(kind.schema), state.form);
    case "Review":
      return state.note.trim() === "" ? "approved" : `changes: ${state.note.trim()}`;
    default:
      return card.ask.default;
  }
};

const answerReady = (
  card: HumanCard,
  state: {
    readonly selected: ReadonlyArray<string>;
    readonly text: string;
    readonly number: string;
    readonly path: string;
    readonly form: Readonly<Record<string, string>>;
  },
): boolean => {
  const kind = card.kind;
  switch (kind._tag) {
    case "Choice":
      return state.selected.length > 0;
    case "PickTab":
    case "PickElement":
    case "PickFile":
      return state.selected.length > 0 || state.path.trim() !== "";
    case "Text":
      return state.text.trim() !== "";
    case "Number":
      return numberAnswer(state.number) !== null;
    case "Form":
      return formReady(formFields(kind.schema), state.form);
    default:
      return true;
  }
};

function AskCard({
  card,
  stamped,
  onAnswer,
}: {
  readonly card: HumanCard;
  readonly stamped: StampedAnswer | null;
  readonly onAnswer: (
    value: unknown,
    remember: RememberChoice,
    batch?: ReadonlyArray<BatchVerdict>,
  ) => void;
}) {
  const [remember, setRemember] = useState<RememberChoice>("none");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [text, setText] = useState("");
  const [selected, setSelected] = useState<ReadonlyArray<string>>([]);
  const [number, setNumber] = useState("");
  const [path, setPath] = useState("");
  const [note, setNote] = useState("");
  const [form, setForm] = useState<Record<string, string>>({});
  const [batch, setBatch] = useState<ReadonlyArray<BatchRowState>>(() =>
    initialBatchRows(card.kind),
  );
  const [editingRow, setEditingRow] = useState<string | null>(null);
  const [desk, setDesk] = useState(false);
  const [layer, setLayer] = useState<Element | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Counts the wait down so the phone hand-off is visible before it happens.
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

  const secondsLeft = Math.max(0, Math.round((card.expiresAt - nowMs) / 1000));
  const phoneInSeconds = Math.max(0, Math.round((card.escalatesAt - nowMs) / 1000));
  const kind = card.kind;
  const state = { selected, text, number, path, note, form };
  const ready = answerReady(card, state);

  const setBatchRow = (rowId: string, next: BatchRowState) =>
    setBatch((current) => current.map((entry) => (entry.row.id === rowId ? next : entry)));
  const setAllRows = (verdict: "approve" | "skip") =>
    setBatch((current) => current.map((entry) => ({ ...entry, verdict, edited: null })));
  const sendBatch = () =>
    onAnswer(
      card.ask.default,
      remember,
      batch.map((entry) => ({ rowId: entry.row.id, verdict: entry.verdict, edited: entry.edited })),
    );
  const approved = batch.filter((entry) => entry.verdict !== "skip").length;

  const pick = (id: string, multiple: boolean) =>
    setSelected((current) =>
      multiple
        ? current.includes(id)
          ? current.filter((entry) => entry !== id)
          : [...current, id]
        : [id],
    );

  const body = (() => {
    switch (kind._tag) {
      case "Confirm":
        return (
          <div className="whh-pair">
            <button
              type="button"
              className="whh-btn is-primary"
              onClick={() => onAnswer(true, remember)}
            >
              Yes
            </button>
            <button type="button" className="whh-btn" onClick={() => onAnswer(false, remember)}>
              No
            </button>
          </div>
        );
      case "Choice":
        return (
          <div
            className="whh-options"
            role={kind.multiple ? "group" : "radiogroup"}
            aria-label="Options"
          >
            {kind.options.map((option) => (
              <label className="whh-option" key={option.id}>
                <input
                  type={kind.multiple ? "checkbox" : "radio"}
                  name={`choice-${card.id}`}
                  checked={selected.includes(option.id)}
                  onChange={() => pick(option.id, kind.multiple)}
                />
                <span>{option.label}</span>
              </label>
            ))}
          </div>
        );
      case "Text":
        return kind.multiline ? (
          <textarea
            className="whh-text"
            aria-label="Your answer"
            rows={3}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        ) : (
          <input
            className="whh-text"
            aria-label="Your answer"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        );
      case "Number":
        return (
          <input
            className="whh-text"
            inputMode="decimal"
            aria-label="Your answer"
            placeholder={
              kind.min !== null && kind.max !== null ? `${kind.min} to ${kind.max}` : undefined
            }
            value={number}
            onChange={(event) => setNumber(event.target.value)}
          />
        );
      case "PickTab":
      case "PickElement":
      case "PickFile":
        return (
          <div className="whh-options" role="radiogroup" aria-label="Picks">
            {card.picks.length === 0 ? (
              <p className="whh-note">The agent sent no candidates.</p>
            ) : null}
            {card.picks.map((candidate) => (
              <label className="whh-option" key={candidate.id}>
                <input
                  type="radio"
                  name={`pick-${card.id}`}
                  checked={selected.includes(candidate.id)}
                  onChange={() => {
                    setPath("");
                    pick(candidate.id, false);
                  }}
                />
                <span>
                  {candidate.label}
                  {candidate.detail === null ? null : <small>{candidate.detail}</small>}
                </span>
              </label>
            ))}
            {kind._tag === "PickFile" ? (
              <input
                className="whh-text"
                aria-label="Or paste a file path"
                placeholder={`Or paste a path${kind.extensions.length === 0 ? "" : ` (${kind.extensions.join(", ")})`}`}
                value={path}
                onChange={(event) => {
                  setPath(event.target.value);
                  setSelected([]);
                }}
              />
            ) : null}
          </div>
        );
      case "Form":
        return (
          <div className="whh-form">
            {formFields(kind.schema).map((field) => (
              <label className="whh-field" key={field.name}>
                <span>
                  {field.title}
                  {field.required ? <em>required</em> : null}
                </span>
                <input
                  inputMode={
                    field.type === "number" || field.type === "integer" ? "decimal" : "text"
                  }
                  value={form[field.name] ?? ""}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, [field.name]: event.target.value }))
                  }
                />
              </label>
            ))}
          </div>
        );
      case "ApproveBatch":
        return (
          <>
            <BatchTable
              rows={batch}
              editingRow={editingRow}
              onEditingRow={setEditingRow}
              onChange={setBatchRow}
              onAll={setAllRows}
              onOpenDesk={() => setDesk(true)}
            />
            {desk && layer !== null
              ? createPortal(
                  <BatchDesk
                    question={card.question}
                    rows={batch}
                    onChange={setBatchRow}
                    onAll={setAllRows}
                    onClose={() => setDesk(false)}
                    onSend={() => {
                      setDesk(false);
                      sendBatch();
                    }}
                  />,
                  layer,
                )
              : null}
          </>
        );
      case "Review":
        return (
          <>
            <ReviewView kind={kind} />
            <textarea
              className="whh-text"
              aria-label="What to change"
              rows={2}
              placeholder="What should change? Leave empty if it looks right."
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          </>
        );
      default:
        return null;
    }
  })();

  return (
    <article
      className="whh-card"
      data-ask={card.id}
      data-kind={kind._tag}
      ref={(node) => setLayer(node?.closest(".whh-layer") ?? null)}
    >
      <div className="whh-card-top">
        <span className="whh-kind">{kindLabel(kind)}</span>
        <span className="wh-serial">{card.serial}</span>
      </div>
      <h3 className="whh-question">{card.question}</h3>
      <p className="whh-meta">
        {card.agent}, {card.site}
      </p>
      <EscalationChip card={card} />
      {body}
      <div className="whh-remember">
        <label>
          <input
            type="radio"
            name={`remember-${card.id}`}
            checked={remember === "site"}
            onChange={() => setRemember("site")}
          />
          Always for this site
        </label>
        <label>
          <input
            type="radio"
            name={`remember-${card.id}`}
            checked={remember === "agent"}
            onChange={() => setRemember("agent")}
          />
          Always for this agent
        </label>
      </div>
      <footer className="whh-card-foot">
        <span className="whh-fallback">Auto-answer: {card.fallback}</span>
        <span className="whh-handoff">
          {card.escalated ? "On your phone" : `Phone in ${phoneInSeconds} s`}
        </span>
        <span className="whh-timer">
          {secondsLeft > 0 ? `${secondsLeft} s left` : "Answering itself"}
        </span>
        {kind._tag === "ApproveBatch" ? (
          <button type="button" className="whh-btn is-primary" onClick={sendBatch}>
            Send {approved} of {batch.length}
          </button>
        ) : kind._tag === "Confirm" ? null : kind._tag === "Review" ? (
          <>
            <button
              type="button"
              className="whh-btn"
              disabled={note.trim() === ""}
              onClick={() => onAnswer(answerFor(card, state), remember)}
            >
              Send changes
            </button>
            <button
              type="button"
              className="whh-btn is-primary"
              onClick={() => onAnswer("approved", remember)}
            >
              Looks right
            </button>
          </>
        ) : (
          <button
            type="button"
            className="whh-btn is-primary"
            disabled={!ready}
            onClick={() => onAnswer(answerFor(card, state), remember)}
          >
            Answer
          </button>
        )}
      </footer>
      {stamped === null ? null : (
        <Stamp
          kind={stamped.kind}
          seed={card.id}
          detail={`Will, ${clock.format(stamped.at)}`}
          className="whh-stamp"
        />
      )}
    </article>
  );
}

function VerdictButtons({
  entry,
  onChange,
  onEdit,
}: {
  readonly entry: BatchRowState;
  readonly onChange: (next: BatchRowState) => void;
  readonly onEdit: () => void;
}) {
  return (
    <div className="whh-batch-actions">
      <button
        type="button"
        aria-label={`Approve ${entry.row.title}`}
        className={`whh-btn is-quiet${entry.verdict === "approve" ? " is-on" : ""}`}
        onClick={() => onChange({ ...entry, verdict: "approve", edited: null })}
      >
        <Check aria-hidden="true" /> Approve
      </button>
      <button
        type="button"
        aria-label={`Edit ${entry.row.title}`}
        className={`whh-btn is-quiet${entry.verdict === "edit" ? " is-on" : ""}`}
        onClick={onEdit}
      >
        <Pencil aria-hidden="true" /> Edit
      </button>
      <button
        type="button"
        aria-label={`Skip ${entry.row.title}`}
        className={`whh-btn is-quiet${entry.verdict === "skip" ? " is-on" : ""}`}
        onClick={() => onChange({ ...entry, verdict: "skip", edited: null })}
      >
        <CircleSlash aria-hidden="true" /> Skip
      </button>
    </div>
  );
}

function BatchTable({
  rows,
  editingRow,
  onEditingRow,
  onChange,
  onAll,
  onOpenDesk,
}: {
  readonly rows: ReadonlyArray<BatchRowState>;
  readonly editingRow: string | null;
  readonly onEditingRow: (rowId: string | null) => void;
  readonly onChange: (rowId: string, next: BatchRowState) => void;
  readonly onAll: (verdict: "approve" | "skip") => void;
  readonly onOpenDesk: () => void;
}) {
  const allApproved = rows.every((entry) => entry.verdict === "approve");
  return (
    <div className="whh-batch">
      <div className="whh-batch-tools">
        <span>{rows.length} rows</span>
        <span className="whh-batch-tool-actions">
          <button type="button" className="whh-btn is-quiet" onClick={onOpenDesk}>
            <Maximize2 aria-hidden="true" /> Review all
          </button>
          <button
            type="button"
            className="whh-btn is-quiet"
            onClick={() => onAll(allApproved ? "skip" : "approve")}
          >
            {allApproved ? "Skip all" : "Approve all"}
          </button>
        </span>
      </div>
      <div className="whh-batch-rows">
        {rows.map((entry) => (
          <div className={`whh-batch-row is-${entry.verdict}`} key={entry.row.id}>
            <div className="whh-batch-line">
              <span className="whh-batch-title">{entry.row.title}</span>
              <span className={`whh-risk is-${entry.row.risk}`}>
                {RISK_LABEL[entry.row.risk] ?? "Needs approval"}
              </span>
            </div>
            {editingRow === entry.row.id ? (
              <textarea
                className="whh-text"
                aria-label={`Edit text of ${entry.row.title}`}
                rows={2}
                value={entry.edited ?? entry.row.preview}
                onChange={(event) =>
                  onChange(entry.row.id, { ...entry, verdict: "edit", edited: event.target.value })
                }
              />
            ) : (
              <p className="whh-batch-preview">{entry.edited ?? entry.row.preview}</p>
            )}
            <VerdictButtons
              entry={entry}
              onChange={(next) => onChange(entry.row.id, next)}
              onEdit={() => {
                onEditingRow(entry.row.id);
                onChange(entry.row.id, {
                  ...entry,
                  verdict: "edit",
                  edited: entry.edited ?? entry.row.preview,
                });
              }}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

function BatchDesk({
  question,
  rows,
  onChange,
  onAll,
  onClose,
  onSend,
}: {
  readonly question: string;
  readonly rows: ReadonlyArray<BatchRowState>;
  readonly onChange: (rowId: string, next: BatchRowState) => void;
  readonly onAll: (verdict: "approve" | "skip") => void;
  readonly onClose: () => void;
  readonly onSend: () => void;
}) {
  const approved = rows.filter((entry) => entry.verdict !== "skip").length;
  return (
    <section className="whh-desk wh-surface wh-surface--sheet" aria-label="Batch review">
      <header className="whh-desk-head">
        <h2>{question}</h2>
        <span className="whh-count">{rows.length}</span>
        <span className="whh-desk-spacer" />
        <button type="button" className="whh-btn is-quiet" onClick={() => onAll("approve")}>
          Approve all
        </button>
        <button type="button" className="whh-btn is-quiet" onClick={() => onAll("skip")}>
          Skip all
        </button>
        <button type="button" className="whh-btn" onClick={onClose}>
          Close
        </button>
        <button type="button" className="whh-btn is-primary" onClick={onSend}>
          Send {approved} of {rows.length}
        </button>
      </header>
      <ol className="whh-desk-grid">
        {rows.map((entry) => (
          <li
            className={`whh-desk-row is-${entry.verdict}`}
            key={entry.row.id}
            data-row={entry.row.id}
          >
            <span
              className={`whh-desk-risk whh-risk is-${entry.row.risk}`}
              role="img"
              aria-label={RISK_LABEL[entry.row.risk] ?? "Needs approval"}
            />
            <span className="whh-desk-text">
              <strong>{entry.row.title}</strong>
              <small>{entry.edited ?? entry.row.preview}</small>
            </span>
            <span className="whh-desk-verdicts" role="group" aria-label={entry.row.title}>
              {(["approve", "skip"] as const).map((verdict) => (
                <button
                  key={verdict}
                  type="button"
                  aria-label={`${verdict === "approve" ? "Approve" : "Skip"} ${entry.row.title}`}
                  aria-pressed={entry.verdict === verdict}
                  className={`whh-desk-pick${entry.verdict === verdict ? " is-on" : ""}`}
                  onClick={() => onChange(entry.row.id, { ...entry, verdict, edited: null })}
                >
                  {verdict === "approve" ? (
                    <Check aria-hidden="true" />
                  ) : (
                    <CircleSlash aria-hidden="true" />
                  )}
                </button>
              ))}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

const keyedRows = (
  rows: ReadonlyArray<Record<string, unknown>>,
  columns: ReadonlyArray<string>,
): ReadonlyArray<{ readonly key: string; readonly row: Record<string, unknown> }> => {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const base = columns.map((column) => String(row[column] ?? "")).join("\u0000");
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { key: `${base}\u0001${count}`, row };
  });
};

function ReviewView({ kind }: { readonly kind: Extract<HumanAskKind, { _tag: "Review" }> }) {
  if (kind.view === "diff") {
    const content = kind.content as { readonly before?: string; readonly after?: string };
    return (
      <div className="whh-diff">
        <div className="whh-diff-col">
          <span>Before</span>
          <p>{content.before ?? ""}</p>
        </div>
        <div className="whh-diff-col is-after">
          <span>After</span>
          <p>{content.after ?? ""}</p>
        </div>
      </div>
    );
  }
  if (kind.view === "table") {
    const rows = Array.isArray(kind.content)
      ? (kind.content as ReadonlyArray<Record<string, unknown>>)
      : [];
    const columns = rows.length === 0 ? [] : Object.keys(rows[0] ?? {});
    return (
      <table className="whh-table">
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column}>{column}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {keyedRows(rows, columns).map(({ key, row }) => (
            <tr key={key}>
              {columns.map((column) => (
                <td key={column}>{String(row[column] ?? "")}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  return <p className="whh-note">A live tab is open for this review.</p>;
}

const GRANT_LEVELS = {
  watch: { label: "Watch only", mode: "read", classes: ["read"] },
  type: { label: "Act: move and type", mode: "act", classes: ["read", "navigate", "input"] },
  submit: {
    label: "Act: also submit forms",
    mode: "act",
    classes: ["read", "navigate", "input", "submit"],
  },
} as const satisfies Record<
  string,
  {
    readonly label: string;
    readonly mode: "read" | "act";
    readonly classes: ReadonlyArray<RiskClass>;
  }
>;

const GRANT_LENGTHS: ReadonlyArray<{ readonly minutes: number; readonly label: string }> = [
  { minutes: 15, label: "15 minutes" },
  { minutes: 30, label: "30 minutes" },
  { minutes: 60, label: "1 hour" },
  { minutes: 240, label: "4 hours" },
];

function CoBrowsePanel({
  state,
  onEnabled,
  onGrant,
  onRevoke,
  onDismissIssued,
}: {
  readonly state: CoBrowseState;
  readonly onEnabled?: ((enabled: boolean) => void) | undefined;
  readonly onGrant?: ((input: GrantInput) => void) | undefined;
  readonly onRevoke?: ((id: string) => void) | undefined;
  readonly onDismissIssued?: (() => void) | undefined;
}) {
  const [guest, setGuest] = useState("");
  const [level, setLevel] = useState<keyof typeof GRANT_LEVELS>("watch");
  const [minutes, setMinutes] = useState(30);
  const [tabId, setTabId] = useState("");
  const [open, setOpen] = useState(state.grants.length > 0);
  const expanded = open || (state.issued ?? null) !== null;
  const grants = state.grants.filter((grant) => grant.revokedAt === null);
  const revoked = state.grants.filter((grant) => grant.revokedAt !== null);
  const scope = GRANT_LEVELS[level];
  return (
    <section className="whh-cobrowse" aria-label="Co-browsing">
      <header className="whh-cobrowse-head">
        <button
          type="button"
          className="whh-cobrowse-toggle"
          aria-expanded={expanded}
          onClick={() => setOpen((current) => !current)}
        >
          <h3>Co-browsing</h3>
          <span>
            {grants.length === 0
              ? "No guests"
              : `${grants.length} guest${grants.length === 1 ? "" : "s"}`}
          </span>
        </button>
        <label className="whh-switch">
          <input
            type="checkbox"
            checked={state.enabled}
            onChange={(event) => onEnabled?.(event.target.checked)}
          />
          {state.enabled ? "On" : "Off"}
        </label>
      </header>
      {expanded ? (
        <>
          <p className="whh-note">
            {state.enabled
              ? "A teammate can join one tab you name, with only what you allow, until the grant ends or you revoke it."
              : "Off until agent control is signed off."}
          </p>
          {state.issued === null || state.issued === undefined ? null : (
            <div className="whh-secret" role="status">
              <span>Give {state.issued.guest} this code. It is shown once.</span>
              <code>{state.issued.secret}</code>
              <button type="button" className="whh-btn is-quiet" onClick={onDismissIssued}>
                Done
              </button>
            </div>
          )}
          {state.enabled ? (
            <div className="whh-grant-form">
              <input
                className="whh-text"
                aria-label="Teammate email"
                placeholder="teammate@example.com"
                value={guest}
                onChange={(event) => setGuest(event.target.value)}
              />
              <input
                className="whh-text"
                aria-label="Tab to share"
                placeholder="Tab id"
                value={tabId}
                onChange={(event) => setTabId(event.target.value)}
              />
              <select
                className="whh-text"
                aria-label="What the guest may do"
                value={level}
                onChange={(event) => setLevel(event.target.value as keyof typeof GRANT_LEVELS)}
              >
                {Object.entries(GRANT_LEVELS).map(([key, entry]) => (
                  <option key={key} value={key}>
                    {entry.label}
                  </option>
                ))}
              </select>
              <select
                className="whh-text"
                aria-label="How long the grant lasts"
                value={minutes}
                onChange={(event) => setMinutes(Number(event.target.value))}
              >
                {GRANT_LENGTHS.map((entry) => (
                  <option key={entry.minutes} value={entry.minutes}>
                    {entry.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="whh-btn is-primary"
                disabled={guest.trim() === "" || tabId.trim() === ""}
                onClick={() =>
                  onGrant?.({
                    guest: guest.trim(),
                    guestKind: "teammate",
                    target: { _tag: "Tab", tabId: tabId.trim() },
                    mode: scope.mode,
                    classes: scope.classes,
                    expiresInMinutes: minutes,
                  })
                }
              >
                Share tab
              </button>
            </div>
          ) : null}
          <ul className="whh-grants">
            {grants.map((grant) => (
              <li key={grant.id}>
                <span className="whh-grant-guest">{grant.guest}</span>
                <span className="whh-grant-scope">
                  {grant.mode === "read" ? "Watch only" : `Acts: ${grant.classes.join(", ")}`} on{" "}
                  {grant.target._tag === "Tab" ? grant.target.tabId : grant.target.spaceId}
                </span>
                <button
                  type="button"
                  className="whh-btn is-quiet"
                  onClick={() => onRevoke?.(grant.id)}
                >
                  <X aria-hidden="true" /> Revoke
                </button>
              </li>
            ))}
            {revoked.map((grant) => (
              <li key={grant.id} className="is-revoked">
                <span className="whh-grant-guest">{grant.guest}</span>
                <span className="whh-grant-scope">Revoked</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

const kindLabel = (kind: HumanAskKind): string => {
  switch (kind._tag) {
    case "Confirm":
      return "Confirm";
    case "Choice":
      return "Pick one";
    case "Text":
      return "Type an answer";
    case "Number":
      return "Type a number";
    case "PickTab":
      return "Pick a tab";
    case "PickElement":
      return "Pick an element";
    case "PickFile":
      return "Pick a file";
    case "Form":
      return "Fill the form";
    case "ApproveBatch":
      return "Approve a batch";
    case "Review":
      return "Review";
    default:
      return "Question";
  }
};

/** The live overlay. It reads the same inbox the phone reads. */
/**
 * Ask Will over the page, only while something needs Will: a waiting ask, the stamp of the one he
 * just answered, a co-browse code to hand over, or a dropped connection. An empty inbox draws
 * nothing, so it never covers a site. Co-browsing stays behind its off-by-default flag.
 */
export function HumanOverlay() {
  const human = useHuman({ device: "browser" });
  const [stamped, setStamped] = useState<StampedAnswer | null>(null);
  const needsWill =
    human.asks.length > 0 || stamped !== null || human.issued !== null || human.offline;
  if (!needsWill) return null;
  return (
    <div className="whh-layer">
      {human.offline ? (
        <div className="whh-strip" role="status">
          The inbox connection dropped. Reconnecting.
        </div>
      ) : null}
      <HumanSheet
        asks={human.asks}
        presence={human.presence}
        cobrowse={{ ...human.cobrowse, issued: human.issued }}
        onDismissIssued={human.dismissIssued}
        stamped={stamped}
        onAnswer={(card, value, remember, batch) => {
          void human
            .answer({
              askId: card.ask.id,
              value,
              remember,
              batch: batch === undefined ? null : (batch as HumanAnswer["batch"]),
            })
            .then((ok) => {
              if (!ok) return;
              setStamped({ id: card.id, kind: "approved", at: Date.now() });
              window.setTimeout(() => setStamped(null), 1_200);
            });
        }}
        onStop={({ runId, threadId }) => {
          void human.stopRun({ runId: runId ?? undefined, threadId: threadId ?? undefined });
        }}
        onCobrowseEnabled={(enabled) => void human.setCobrowseEnabled(enabled)}
        onGrant={(input) => void human.grantCobrowse(input)}
        onRevoke={(id) => void human.revokeCobrowse(id)}
      />
    </div>
  );
}

const DEMO_PRESENCE: ReadonlyArray<HumanPresence> = [
  { device: "browser", lastInputAt: Date.now() },
];

/** The demo sheet used for design checks and screenshots. */
export function HumanPreview({
  asks = DEMO_ASKS,
  presence = DEMO_PRESENCE,
  cobrowse = { enabled: true, grants: [], sessions: [] },
  onAnswer,
  onStop,
  onCobrowseEnabled,
  onGrant,
  onRevoke,
}: {
  readonly asks?: ReadonlyArray<HumanPendingAsk>;
  readonly presence?: ReadonlyArray<HumanPresence>;
  readonly cobrowse?: CoBrowseState;
  readonly onAnswer?: HumanSheetProps["onAnswer"];
  readonly onStop?: HumanSheetProps["onStop"];
  readonly onCobrowseEnabled?: HumanSheetProps["onCobrowseEnabled"];
  readonly onGrant?: HumanSheetProps["onGrant"];
  readonly onRevoke?: HumanSheetProps["onRevoke"];
}) {
  return (
    <div className="whh-layer">
      <HumanSheet
        asks={asks}
        presence={presence}
        cobrowse={cobrowse}
        onAnswer={onAnswer}
        onStop={onStop}
        onCobrowseEnabled={onCobrowseEnabled}
        onGrant={onGrant}
        onRevoke={onRevoke}
      />
    </div>
  );
}
