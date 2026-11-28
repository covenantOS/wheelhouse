// @effect-diagnostics globalDate:off - a history query is parsed against wall-clock time.
export interface TimeFilter {
  /** The query with the time phrase removed. */
  readonly cleaned: string;
  readonly fromMs: number | null;
  readonly toMs: number | null;
  /** The phrase that was understood, for the UI to show back. */
  readonly phrase: string | null;
}

const DAY_MS = 86_400_000;

const startOfDay = (date: Date): number =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

const strip = (query: string, phrase: string): string =>
  query.replace(new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), " ").trim();

/**
 * Understands the time phrases a person types into a history search:
 * "today", "yesterday", "last week", "this month", "3 days ago", "in october", "last year". The
 * phrase is removed from the text query so FTS and the vectors see only the words.
 */
export const parseTimeFilter = (query: string, now: Date = new Date()): TimeFilter => {
  const lower = query.toLowerCase();
  const today = startOfDay(now);

  const relative = /(\d+)\s*(day|week|month|year)s?\s*ago/.exec(lower);
  if (relative !== null) {
    const count = Number(relative[1]);
    const unit = relative[2];
    const span =
      unit === "day"
        ? DAY_MS
        : unit === "week"
          ? 7 * DAY_MS
          : unit === "month"
            ? 30 * DAY_MS
            : 365 * DAY_MS;
    const from = today - count * span;
    return {
      cleaned: strip(query, relative[0]),
      fromMs: from,
      toMs: from + span,
      phrase: relative[0],
    };
  }

  if (/\btoday\b/.test(lower)) {
    return { cleaned: strip(query, "today"), fromMs: today, toMs: null, phrase: "today" };
  }
  if (/\byesterday\b/.test(lower)) {
    return {
      cleaned: strip(query, "yesterday"),
      fromMs: today - DAY_MS,
      toMs: today,
      phrase: "yesterday",
    };
  }
  if (/\blast week\b/.test(lower)) {
    return {
      cleaned: strip(query, "last week"),
      fromMs: today - 7 * DAY_MS,
      toMs: null,
      phrase: "last week",
    };
  }
  if (/\blast month\b/.test(lower)) {
    return {
      cleaned: strip(query, "last month"),
      fromMs: today - 30 * DAY_MS,
      toMs: null,
      phrase: "last month",
    };
  }
  if (/\blast year\b/.test(lower)) {
    return {
      cleaned: strip(query, "last year"),
      fromMs: today - 365 * DAY_MS,
      toMs: null,
      phrase: "last year",
    };
  }
  if (/\bthis month\b/.test(lower)) {
    return {
      cleaned: strip(query, "this month"),
      fromMs: new Date(now.getFullYear(), now.getMonth(), 1).getTime(),
      toMs: null,
      phrase: "this month",
    };
  }

  const month = new RegExp(`\\b(?:in\\s+)?(${MONTHS.join("|")})\\b`).exec(lower);
  if (month !== null) {
    const index = MONTHS.indexOf(month[1] ?? "");
    if (index >= 0) {
      const year = index > now.getMonth() ? now.getFullYear() - 1 : now.getFullYear();
      return {
        cleaned: strip(query, month[0]),
        fromMs: new Date(year, index, 1).getTime(),
        toMs: new Date(year, index + 1, 1).getTime(),
        phrase: month[0].trim(),
      };
    }
  }

  return { cleaned: query, fromMs: null, toMs: null, phrase: null };
};
