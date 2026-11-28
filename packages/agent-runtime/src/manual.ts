import * as DateTime from "effect/DateTime";

import { BrowserOrigin, MANUAL_SECTIONS, type SiteManualEdit } from "@t3tools/contracts";

type BrowserOriginValue = typeof BrowserOrigin.Type;
export { MANUAL_SECTIONS };

export interface ManualSection {
  readonly section: SiteManualEdit["section"];
  readonly text: string;
}

export interface SiteManual {
  readonly origin: BrowserOriginValue;
  readonly sections: ReadonlyArray<ManualSection>;
  readonly edits: ReadonlyArray<SiteManualEdit>;
  readonly updatedAt: string;
}

export const MAX_MANUAL_SECTION_CHARS = 24_000;

export function emptyManual(
  origin: BrowserOriginValue,
  at = DateTime.formatIso(DateTime.nowUnsafe()),
): SiteManual {
  return { origin, sections: [], edits: [], updatedAt: at };
}

export function renderManual(manual: SiteManual): string {
  return `# ${manual.origin}\n\n${MANUAL_SECTIONS.map((name) => {
    const section = manual.sections.find((entry) => entry.section === name);
    return `## ${name}\n\n${section?.text.trim() || "None recorded."}`;
  }).join("\n\n")}\n`;
}

export function applyManualEdit(
  source: SiteManual,
  edit: SiteManualEdit,
  at = DateTime.formatIso(DateTime.nowUnsafe()),
): SiteManual {
  const text = edit.text.trim().slice(0, MAX_MANUAL_SECTION_CHARS);
  if (!text || edit.origin !== source.origin) return source;
  const sections = MANUAL_SECTIONS.map((section) => {
    const previous = source.sections.find((entry) => entry.section === section)?.text ?? "";
    const next =
      section !== edit.section
        ? previous
        : edit.op === "replace"
          ? text
          : `${previous.trim()}${previous.trim() ? "\n" : ""}${text}`;
    return { section, text: next.slice(-MAX_MANUAL_SECTION_CHARS) };
  });
  return {
    ...source,
    sections,
    edits: [...source.edits, edit],
    updatedAt: at,
  };
}

export function takeoverCorrection(
  origin: BrowserOriginValue,
  sourceRunId: SiteManualEdit["sourceRunId"],
  text: string,
): SiteManualEdit {
  return { origin, section: "Gotchas", op: "append", text, sourceRunId, fromTakeover: true };
}
