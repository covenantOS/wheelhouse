/**
 * File-name helpers that work on a name or a path string without touching the file system, so the
 * pure readers do not need a `Path` service. Both `/` and `\` separate folders.
 */
export const baseName = (path: string, suffix = ""): string => {
  const trimmed = path.replace(/[\\/]+$/, "");
  const name = trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1);
  return suffix !== "" && name.endsWith(suffix) && name !== suffix
    ? name.slice(0, -suffix.length)
    : name;
};

/** `.pdf` for `a/b/report.pdf`; empty when the name has no extension. */
export const extName = (path: string): string => {
  const name = baseName(path);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot);
};
