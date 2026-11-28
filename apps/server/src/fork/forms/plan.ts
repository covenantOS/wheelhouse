/**
 * The fill plan: for each scanned field, what it asks for, the
 * value from the best source with its provenance, or the reason it stays empty. Pure: it sees
 * facts and field descriptors, and returns marker-keyed values for the desktop to type plus a
 * value-free summary for the model.
 */
import type { FormFillField, ProvenanceChip } from "@t3tools/contracts";
import {
  classifyField,
  fieldLabel,
  type CanonicalKey,
  type RefusedKind,
  type ScannedField,
} from "./fieldMap.ts";
import type { FactMap } from "./facts.ts";

const MIN_FILL_CONFIDENCE = 0.6;

export type SkipReason =
  | RefusedKind
  | "already-filled"
  | "unknown-field"
  | "too-long"
  | "no-option";

export interface FillSummaryEntry {
  readonly marker: string;
  readonly label: string;
  readonly key: CanonicalKey;
  readonly source: "keystone" | "flow" | "vault" | "prefs" | "human";
  readonly detail: string;
  readonly updatedAt: string | null;
  readonly confidence: number;
}

export interface NeedEntry {
  readonly marker: string;
  readonly label: string;
  readonly key: CanonicalKey | null;
  readonly type: string;
  readonly required: boolean;
  readonly reason: "no-value" | "low-confidence";
}

export interface FillPlan {
  readonly fields: ReadonlyArray<FormFillField>;
  readonly chips: ReadonlyArray<ProvenanceChip>;
  readonly filled: ReadonlyArray<FillSummaryEntry>;
  readonly skipped: ReadonlyArray<{
    readonly marker: string;
    readonly label: string;
    readonly reason: SkipReason;
  }>;
  readonly needs: ReadonlyArray<NeedEntry>;
}

const matchOption = (options: ReadonlyArray<string>, value: string): string | null => {
  const wanted = value.trim().toLowerCase();
  return (
    options.find((option) => option.trim().toLowerCase() === wanted) ??
    options.find((option) => option.toLowerCase().startsWith(wanted)) ??
    null
  );
};

export const planFill = (
  fields: ReadonlyArray<ScannedField>,
  facts: FactMap,
  options: { readonly overwrite?: boolean } = {},
): FillPlan => {
  const toType: FormFillField[] = [];
  const chips: ProvenanceChip[] = [];
  const filled: FillSummaryEntry[] = [];
  const skipped: Array<{ marker: string; label: string; reason: SkipReason }> = [];
  const needs: NeedEntry[] = [];
  for (const field of fields) {
    const label = fieldLabel(field);
    const cls = classifyField(field);
    if (cls.kind === "refused") {
      skipped.push({ marker: field.marker, label, reason: cls.why });
      continue;
    }
    if (cls.kind === "unknown") {
      if (field.required && !field.filled) {
        needs.push({
          marker: field.marker,
          label,
          key: null,
          type: field.type,
          required: true,
          reason: "no-value",
        });
      } else {
        skipped.push({ marker: field.marker, label, reason: "unknown-field" });
      }
      continue;
    }
    if (field.filled && options.overwrite !== true) {
      skipped.push({ marker: field.marker, label, reason: "already-filled" });
      continue;
    }
    const fact = facts[cls.key];
    if (fact === undefined) {
      needs.push({
        marker: field.marker,
        label,
        key: cls.key,
        type: field.type,
        required: field.required,
        reason: "no-value",
      });
      continue;
    }
    const confidence = Math.min(cls.confidence, fact.confidence);
    if (confidence < MIN_FILL_CONFIDENCE) {
      needs.push({
        marker: field.marker,
        label,
        key: cls.key,
        type: field.type,
        required: field.required,
        reason: "low-confidence",
      });
      continue;
    }
    let value = fact.value;
    if (field.tag === "select") {
      const option = matchOption(field.options, value);
      if (option === null) {
        skipped.push({ marker: field.marker, label, reason: "no-option" });
        continue;
      }
      value = option;
    }
    if (field.maxLength !== null && value.length > field.maxLength) {
      skipped.push({ marker: field.marker, label, reason: "too-long" });
      continue;
    }
    toType.push({ marker: field.marker, value });
    chips.push({
      marker: field.marker,
      label,
      source: fact.source,
      detail: fact.detail,
      updatedAt: fact.updatedAt,
    });
    filled.push({
      marker: field.marker,
      label,
      key: cls.key,
      source: fact.source,
      detail: fact.detail,
      updatedAt: fact.updatedAt,
      confidence,
    });
  }
  return { fields: toType, chips, filled, skipped, needs };
};

/** The one `human_ask` form for everything the autopilot left empty. */
export const humanFormFor = (needs: ReadonlyArray<NeedEntry>): Record<string, unknown> | null => {
  if (needs.length === 0) return null;
  return {
    type: "object",
    properties: Object.fromEntries(
      needs.map((need) => [
        need.marker,
        {
          type: "string",
          title: need.label,
          ...(need.key === null ? {} : { description: need.key }),
        },
      ]),
    ),
    required: needs.filter((need) => need.required).map((need) => need.marker),
  };
};
