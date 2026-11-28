import * as Layer from "effect/Layer";

import type { ForkToolkitRegistrars } from "../toolkitRegistrars.ts";
import { layer as files } from "./FilesService.ts";
import { layer as serverSorter } from "./ServerDownloadSorter.ts";
import { layerTools as handlersLayer } from "./handlers.ts";
import { FilesToolkit } from "./tools.ts";
import { layerRoutes as routes } from "./routes.ts";

/**
 * files_* tools and read for documents. The
 * desktop sorter places downloads; this side lists, reads (PDF, XLSX, CSV, DOCX), asks the desktop
 * to save a URL, uploads into a file input, and sends a file to Drive through Keystone. The sorter
 * files a copy of every download a Lewis tab completes (`serverDownloads.ts`).
 */
export const layer = Layer.mergeAll(files, serverSorter);

/** `GET /api/slp-browser/files/client?origin=`: the desktop sorter's origin-to-client lookup. */
export const layerRoutes = routes;

/** `files_list`, `files_read`, `files_save`, `files_upload`, `files_to_drive`, `read`. */
export const layerTools = (registrars: ForkToolkitRegistrars) =>
  registrars.toolkit(FilesToolkit, handlersLayer);
