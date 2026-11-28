import { layer as sorter } from "./DownloadSorter.ts";

/**
 * smart download sorting. Finished downloads from
 * browser tabs are filed by client, project and kind under SLP Files; `files.moveDownload`
 * re-files one and teaches a rule; the agent's `files_save` registers its intent through the
 * secret job queue.
 */
export const layer = sorter;
