import type { DownloadPlacement, FileKind } from "@t3tools/contracts";
import { FILE_KINDS, GENERAL_PROJECT_FOLDER, PERSONAL_CLIENT_FOLDER } from "@t3tools/contracts";

export const KINDS: ReadonlyArray<FileKind> = FILE_KINDS;

const REASON_LABEL: Record<DownloadPlacement["reason"], string> = {
  intent: "As asked",
  rule: "Your rule",
  "origin-client": "From the site",
  "flow-task": "From Flow",
  mime: "By file type",
  default: "No match yet",
};

export const reasonLabel = (placement: DownloadPlacement): string => REASON_LABEL[placement.reason];

const clientLabel = (placement: DownloadPlacement): string =>
  placement.client ?? PERSONAL_CLIENT_FOLDER;

const projectLabel = (placement: DownloadPlacement): string =>
  placement.project ?? GENERAL_PROJECT_FOLDER;

/** `kincaid-electric` reads as Kincaid Electric. */
const prettySlug = (slug: string): string =>
  slug.includes("-") && !/\s/.test(slug)
    ? slug
        .split("-")
        .filter(Boolean)
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(" ")
    : slug;

/** `Kincaid Electric / Panel upgrade / Invoices`, the folder crumbs the toast shows. */
export const crumbs = (
  placement: DownloadPlacement,
): ReadonlyArray<{ readonly id: string; readonly label: string }> => [
  { id: "client", label: prettySlug(clientLabel(placement)) },
  { id: "project", label: projectLabel(placement) },
  { id: "kind", label: placement.kind },
];

const fileNameOf = (placement: DownloadPlacement): string =>
  placement.path.split(/[\\/]/).pop() ?? placement.path;

/** The sorter prefixes the date; the toast shows the name the site gave. */
export const displayName = (placement: DownloadPlacement): string =>
  fileNameOf(placement).replace(/^\d{4}-\d{2}-\d{2} /, "");

/** Newest first, three at most: a burst of downloads never walls the page. */
export const pushPlacement = (
  list: ReadonlyArray<DownloadPlacement>,
  placement: DownloadPlacement,
): ReadonlyArray<DownloadPlacement> =>
  [placement, ...list.filter((entry) => entry.path !== placement.path)].slice(0, 3);

export const folderInput = (value: string): string | null => {
  const clean = value
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return clean === "" || clean === PERSONAL_CLIENT_FOLDER || clean === GENERAL_PROJECT_FOLDER
    ? null
    : clean.slice(0, 120);
};
