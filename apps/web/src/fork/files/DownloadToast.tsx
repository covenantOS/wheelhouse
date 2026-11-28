/* oxlint-disable shadcn/no-unknown-classes -- Carbon Copy classes are defined in files.css. */
import { FileTextIcon, FolderIcon, FolderOpenIcon, Loader2Icon, XIcon } from "lucide-react";
import { useId, useState } from "react";

import type { DownloadPlacement } from "@t3tools/contracts";

import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useBrowserSnapshot } from "../history/useBrowserSnapshot";
import type { ForkItemSlotProps } from "../slots";
import {
  dismissPlacement,
  listClients,
  moveDownload,
  pauseAutoDismiss,
  resumeAutoDismiss,
  revealDownload,
  usePlacements,
  type ClientChoice,
} from "./client";
import { KINDS, crumbs, displayName, folderInput, reasonLabel } from "./model";

import "../design/tokens.css";
import "../design/design.css";
import "./files.css";

/**
 * The toast after a download: where the file went, why, and a
 * Move that re-files it and, by default, teaches a rule so the next one lands there on its own.
 */
function DownloadToast({ placement }: { readonly placement: DownloadPlacement }) {
  const [moving, setMoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [client, setClient] = useState(placement.client ?? "");
  const [project, setProject] = useState(placement.project ?? "");
  const [kind, setKind] = useState(placement.kind);
  const [teach, setTeach] = useState(true);
  const [clients, setClients] = useState<ReadonlyArray<ClientChoice>>([]);
  const titleId = useId();
  const clientListId = useId();

  const startMove = () => {
    pauseAutoDismiss(placement.path);
    setMoving(true);
    void listClients().then(setClients);
  };

  const cancelMove = () => {
    resumeAutoDismiss(placement.path);
    setMoving(false);
  };

  const submit = async () => {
    setBusy(true);
    setFailed(false);
    const moved = await moveDownload(
      placement.path,
      {
        client: folderInput(client) as DownloadPlacement["client"],
        project: folderInput(project) as DownloadPlacement["project"],
        kind,
      },
      teach,
    );
    setBusy(false);
    if (moved === null) setFailed(true);
    else cancelMove();
  };

  const path = crumbs(placement);
  return (
    <section
      className="whf-toast"
      aria-labelledby={titleId}
      onMouseEnter={() => pauseAutoDismiss(placement.path)}
      onMouseLeave={() => resumeAutoDismiss(placement.path)}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          if (moving) cancelMove();
          else dismissPlacement(placement.path);
        }
      }}
    >
      <div className="whf-head">
        <span className="whf-icon" aria-hidden>
          <FileTextIcon size={16} strokeWidth={1.75} />
        </span>
        <div className="whf-text">
          <p className="whf-line">
            <Tooltip>
              <TooltipTrigger
                render={
                  <span className="whf-name" id={titleId}>
                    {displayName(placement)}
                  </span>
                }
              />
              <TooltipPopup>{displayName(placement)}</TooltipPopup>
            </Tooltip>
            <span className="whf-reason">{reasonLabel(placement)}</span>
          </p>
          <p className="whf-path">
            <FolderIcon size={12} strokeWidth={1.75} aria-hidden />
            {path.map((part) => (
              <span key={part.id} className="whf-crumb">
                {part.label}
              </span>
            ))}
          </p>
        </div>
        {moving ? null : (
          <>
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    className="whf-close"
                    aria-label="Show in folder"
                    onClick={() => void revealDownload(placement.path)}
                  >
                    <FolderOpenIcon size={14} strokeWidth={1.75} />
                  </button>
                }
              />
              <TooltipPopup>Show in folder</TooltipPopup>
            </Tooltip>
            <button type="button" className="whf-button" onClick={startMove}>
              Move
            </button>
          </>
        )}
        <button
          type="button"
          className="whf-close"
          aria-label="Dismiss"
          onClick={() => dismissPlacement(placement.path)}
        >
          <XIcon size={14} strokeWidth={1.75} />
        </button>
      </div>
      {moving ? (
        <form
          className="whf-move"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <label className="whf-field">
            <span>Client</span>
            <input
              autoFocus
              list={clientListId}
              value={client}
              onChange={(event) => setClient(event.target.value)}
              placeholder="Personal"
              spellCheck={false}
              autoComplete="off"
            />
          </label>
          <datalist id={clientListId}>
            {clients.map((entry) => (
              <option key={entry.slug} value={entry.slug}>
                {entry.name}
              </option>
            ))}
          </datalist>
          <label className="whf-field">
            <span>Project</span>
            <input
              value={project}
              onChange={(event) => setProject(event.target.value)}
              placeholder="General"
              spellCheck={false}
              autoComplete="off"
            />
          </label>
          <label className="whf-field">
            <span>Type</span>
            <select value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}>
              {KINDS.map((entry) => (
                <option key={entry} value={entry}>
                  {entry}
                </option>
              ))}
            </select>
          </label>
          <label className="whf-check">
            <input
              type="checkbox"
              checked={teach}
              onChange={(event) => setTeach(event.target.checked)}
            />
            <span>Do this for files like this</span>
          </label>
          {failed ? <p className="whf-error">That file could not be moved.</p> : null}
          <div className="whf-actions">
            <button type="button" className="whf-button whf-button--quiet" onClick={cancelMove}>
              Cancel
            </button>
            <button type="submit" className="whf-button whf-button--primary" disabled={busy}>
              {busy ? <Loader2Icon size={13} className="whf-spin" aria-hidden /> : null}
              Move file
            </button>
          </div>
        </form>
      ) : null}
    </section>
  );
}

/** Mounted in the page overlay: shows the toasts for downloads that began on this item's site. */
export function DownloadToasts({ windowId, itemId }: ForkItemSlotProps) {
  const snapshot = useBrowserSnapshot(windowId);
  const placements = usePlacements();
  const item = snapshot?.items.find((entry) => entry.id === itemId) ?? null;
  const origin =
    item?.url != null && item.url.startsWith("http") && URL.canParse(item.url)
      ? new URL(item.url).origin
      : null;
  const mine = placements.filter(
    (placement) => snapshot === null || placement.origin === null || placement.origin === origin,
  );
  if (mine.length === 0) return null;
  return (
    <div className="whf-stack" role="region" aria-label="Downloads">
      {mine.map((placement) => (
        <DownloadToast key={placement.path} placement={placement} />
      ))}
    </div>
  );
}
