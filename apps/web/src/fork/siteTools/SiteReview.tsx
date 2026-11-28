/* oxlint-disable shadcn/no-unknown-classes -- Carbon Copy classes are defined in siteTools.css. */
import { ChevronRight, X } from "lucide-react";
import { useState, useSyncExternalStore, type FormEvent } from "react";

import type {
  SiteEndpointReview as EndpointReview,
  SiteReviewField as ReviewField,
  SiteReviewOutcome as Outcome,
} from "@t3tools/contracts";

import { areaClient } from "../history/areaClient";

import "./siteTools.css";

const PLACEHOLDER = /^\{[wk]-[0-9a-f]{8}\}$/;
const ARG = /^\{[A-Za-z][A-Za-z0-9]*\}$/;

const fieldKey = (field: ReviewField) => `${field.path}\u0000${field.type}`;

const NAME_ERRORS: Record<string, string> = {
  mismatch: "That isn't the word the site sent.",
  "bad-word": "Use letters, numbers, - or _.",
};

const reviewCache = new Map<string, ReadonlyArray<EndpointReview>>();
const reviewListeners = new Set<() => void>();
const reviewSubscribers = new Map<string, (onChange: () => void) => () => void>();

const loadReview = async (origin: string) => {
  const next = await areaClient.invoke<ReadonlyArray<EndpointReview>>("siteTools", "review", {
    origin,
  });
  reviewCache.set(origin, next ?? []);
  for (const listener of reviewListeners) listener();
};

const subscribeReview = (origin: string) => {
  let subscribe = reviewSubscribers.get(origin);
  if (subscribe === undefined) {
    subscribe = (onChange) => {
      reviewListeners.add(onChange);
      void loadReview(origin);
      return () => {
        reviewListeners.delete(onChange);
      };
    };
    reviewSubscribers.set(origin, subscribe);
  }
  return subscribe;
};

const firstToReview = (reviews: ReadonlyArray<EndpointReview>) =>
  (reviews.find((review) => review.unnamed.length > 0) ?? reviews[0])?.endpoint.id ?? null;

const hostOf = (origin: string) => {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
};

function NameInput({
  origin,
  placeholder,
  label,
  onNamed,
  onError,
}: {
  readonly origin: string;
  readonly placeholder: string;
  readonly label: string;
  readonly onNamed: () => void;
  readonly onError: (message: string | null) => void;
}) {
  const [word, setWord] = useState("");
  const [wrong, setWrong] = useState(false);
  const [busy, setBusy] = useState(false);
  const setError = (message: string | null) => {
    setWrong(message !== null);
    onError(message);
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (word.trim() === "") return;
    setBusy(true);
    const outcome = await areaClient.invoke<Outcome>("siteTools", "nameWord", {
      origin,
      placeholder,
      word: word.trim(),
    });
    setBusy(false);
    if (outcome?.ok === true) {
      setError(null);
      onNamed();
      return;
    }
    setError(NAME_ERRORS[outcome?.reason ?? ""] ?? "Couldn't save that name.");
  };
  return (
    <form className="whs-name" onSubmit={(event) => void submit(event)}>
      <input
        className={`whs-name-input${wrong ? " is-wrong" : ""}`}
        aria-label={label}
        aria-invalid={wrong}
        placeholder="name"
        size={Math.max(6, word.length + 1)}
        value={word}
        disabled={busy}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => {
          setWord(event.target.value);
          if (wrong) setError(null);
        }}
      />
    </form>
  );
}

function RouteLine({
  review,
  onChanged,
}: {
  readonly review: EndpointReview;
  readonly onChanged: () => void;
}) {
  const parts = review.endpoint.pathTemplate
    .split("/")
    .filter(Boolean)
    .map((segment, index, all) => ({
      segment,
      position: index + 1,
      path: all.slice(0, index + 1).join("/"),
    }));
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <div className="whs-route" aria-label="Route">
        {parts.map(({ segment, position, path }) => (
          <span key={path} className="whs-route-part">
            <span className="whs-route-slash">/</span>
            {PLACEHOLDER.test(segment) ? (
              <NameInput
                origin={review.endpoint.origin}
                placeholder={segment}
                label={`Name part ${position} of the route`}
                onNamed={onChanged}
                onError={setError}
              />
            ) : (
              <span className={ARG.test(segment) ? "whs-route-arg" : "whs-route-word"}>
                {segment}
              </span>
            )}
          </span>
        ))}
      </div>
      {error === null ? null : (
        <p className="whs-name-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

function KeyList({
  review,
  onChanged,
}: {
  readonly review: EndpointReview;
  readonly onChanged: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const keys = review.unnamed.filter((part) => part.kind === "key");
  return (
    <>
      <ul className="whs-keys">
        {keys.map((part) => (
          <li key={part.placeholder} className="whs-key">
            <NameInput
              origin={review.endpoint.origin}
              placeholder={part.placeholder}
              label={`Name a ${part.where.join(" and ")} key`}
              onNamed={onChanged}
              onError={setError}
            />
            <span className="whs-key-where">{part.where.join(", ")}</span>
          </li>
        ))}
      </ul>
      {error === null ? null : (
        <p className="whs-name-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

function DisclosureList({
  review,
  onChanged,
}: {
  readonly review: EndpointReview;
  readonly onChanged: () => void;
}) {
  const approved = new Set((review.disclosure ?? []).map(fieldKey));
  const [picked, setPicked] = useState<ReadonlySet<string>>(approved);
  const [busy, setBusy] = useState(false);
  const dirty = picked.size !== approved.size || [...picked].some((key) => !approved.has(key));
  if (review.fields.length === 0)
    return <p className="whs-note">No named fields yet. Name the response keys first.</p>;
  const save = async () => {
    setBusy(true);
    const fields = review.fields.filter((field) => picked.has(fieldKey(field)));
    await areaClient.invoke("siteTools", "setDisclosure", {
      endpointId: review.endpoint.id,
      fields: fields.length === 0 ? null : fields,
    });
    setBusy(false);
    onChanged();
  };
  return (
    <>
      <ul className="whs-fields">
        {review.fields.map((field) => {
          const key = fieldKey(field);
          return (
            <li key={key}>
              <label className="whs-field">
                <input
                  type="checkbox"
                  checked={picked.has(key)}
                  onChange={(event) => {
                    const next = new Set(picked);
                    if (event.target.checked) next.add(key);
                    else next.delete(key);
                    setPicked(next);
                  }}
                />
                <code>{field.path}</code>
                <span className="whs-field-type">{field.type}</span>
              </label>
            </li>
          );
        })}
      </ul>
      {dirty ? (
        <button type="button" className="whs-save" disabled={busy} onClick={() => void save()}>
          Save
        </button>
      ) : null}
    </>
  );
}

function EndpointRow({
  review,
  open,
  onToggle,
  onChanged,
}: {
  readonly review: EndpointReview;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onChanged: () => void;
}) {
  const { endpoint } = review;
  const unnamedSegments = review.unnamed.filter((part) => part.kind === "segment").length;
  const unnamedKeys = review.unnamed.filter((part) => part.kind === "key");
  const isGet = endpoint.method === "GET";
  const markRead = async (marked: boolean) => {
    await areaClient.invoke("siteTools", "markRead", { endpointId: endpoint.id, marked });
    onChanged();
  };
  return (
    <li className={`whs-review-row${open ? " is-open" : ""}`}>
      <button type="button" className="whs-review-head" aria-expanded={open} onClick={onToggle}>
        <ChevronRight size={14} className="whs-chevron" aria-hidden />
        <span className="whs-serial">{endpoint.method}</span>
        <code className="whs-review-name">{endpoint.name}</code>
        {unnamedSegments > 0 ? (
          <span className="whs-tag is-waiting">
            Name {unnamedSegments} {unnamedSegments === 1 ? "part" : "parts"}
          </span>
        ) : review.markedRead ? (
          <span className="whs-tag is-read">Read</span>
        ) : (
          <span className="whs-tag">Asks first</span>
        )}
      </button>
      {open ? (
        <div className="whs-review-body">
          <section>
            <h4 className="whs-label">Route</h4>
            <RouteLine review={review} onChanged={onChanged} />
          </section>
          {unnamedKeys.length > 0 ? (
            <section>
              <h4 className="whs-label">Keys</h4>
              <KeyList review={review} onChanged={onChanged} />
            </section>
          ) : null}
          {isGet ? (
            <section>
              <label className="whs-switch">
                <input
                  type="checkbox"
                  role="switch"
                  checked={review.markedRead}
                  onChange={(event) => void markRead(event.target.checked)}
                />
                <span>
                  Only reads
                  <span className="whs-switch-hint">Agents run it without asking.</span>
                </span>
              </label>
            </section>
          ) : null}
          <section>
            <h4 className="whs-label">Agents see</h4>
            {review.disclosure === null ? (
              <p className="whs-note">Status, counts and types only.</p>
            ) : null}
            <DisclosureList
              key={JSON.stringify(review.disclosure)}
              review={review}
              onChanged={onChanged}
            />
          </section>
        </div>
      ) : null}
    </li>
  );
}

/** Will's review of a site's learned tools: name route words and keys, mark reads, pick fields. */
export function SiteReview({
  origin,
  onClose,
}: {
  readonly origin: string;
  readonly onClose: () => void;
}) {
  const reviews = useSyncExternalStore(
    subscribeReview(origin),
    () => reviewCache.get(origin) ?? null,
  );
  const [chosenId, setChosenId] = useState<string | null>(null);
  const openId = chosenId ?? (reviews === null ? null : firstToReview(reviews));
  const reload = () => void loadReview(origin);
  return (
    <div className="whs-review wh-surface wh-surface--sheet" role="dialog" aria-label="Site tools">
      <header className="whs-review-top">
        <div>
          <h3 className="whs-review-title">Site tools</h3>
          <p className="whs-review-host">{hostOf(origin)}</p>
        </div>
        <button type="button" className="whs-icon" aria-label="Close" onClick={onClose}>
          <X size={14} />
        </button>
      </header>
      {reviews === null ? null : reviews.length === 0 ? (
        <p className="whs-note whs-review-empty">Use the site; its calls show up here.</p>
      ) : (
        <ul className="whs-review-list">
          {reviews.map((review) => (
            <EndpointRow
              key={review.endpoint.id}
              review={review}
              open={openId === review.endpoint.id}
              onToggle={() => setChosenId(openId === review.endpoint.id ? "" : review.endpoint.id)}
              onChanged={reload}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
