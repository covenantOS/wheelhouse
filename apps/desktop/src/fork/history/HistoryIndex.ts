// @effect-diagnostics globalDate:off globalDateInEffect:off - history is ranked against wall-clock time.
import type * as NodeSqlite from "node:sqlite";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  HISTORY_EMBEDDING_MODEL,
  HISTORY_TEXT_MAX_CHARS,
  type SemanticHistoryMatch,
} from "@t3tools/contracts";

import {
  EMBEDDING_DIMENSIONS,
  dotQuantized,
  embeddingText,
  quantize,
  type Embedder,
} from "./Embedder.ts";
import { parseTimeFilter, type TimeFilter } from "./TimeParse.ts";

export type HistoryDatabase = Pick<NodeSqlite.DatabaseSync, "exec" | "prepare">;

export class HistoryError extends Schema.TaggedError<HistoryError>()("HistoryError", {
  operation: Schema.String,
  message: Schema.String,
}) {}

/**
 * The text and the vectors live beside the store's own `history` table: migration 4 creates
 * `history_text` and its FTS index, and the store's `recordVisit` writes them in the same call as
 * the visit. This index only embeds that text and searches it.
 */

/** Origins whose text is never captured: banks, health, mail bodies. */
const EXCLUDED_ORIGIN_PATTERNS: ReadonlyArray<RegExp> = [
  /(^|\.)(bank|banking|chase|wellsfargo|bankofamerica|citi|capitalone)\./i,
  /(^|\.)(health|mychart|patient|medical|kaiser|epic)\./i,
  /(^|\.)(mail\.google|outlook\.(office|live)|mail\.yahoo|proton\.me|fastmail)\./i,
];

export const isExcludedUrl = (url: string): boolean => {
  let host: string;
  try {
    host = new URL(url).host;
  } catch {
    return true;
  }
  return EXCLUDED_ORIGIN_PATTERNS.some((pattern) => pattern.test(host));
};

export const readableText = (raw: string): string =>
  raw.replace(/\s+/g, " ").trim().slice(0, HISTORY_TEXT_MAX_CHARS);

/** Every vector in one flat block, so a scan is a tight loop and not 50,000 object reads. */
interface VectorBlock {
  readonly ids: Int32Array;
  readonly bytes: Int8Array;
  readonly scales: Float32Array;
  readonly count: number;
}

interface CandidateRow {
  readonly id: number;
  readonly url: string;
  readonly title: string;
  readonly visitedAt: string;
}

export interface HistoryIndexOptions {
  readonly db: HistoryDatabase;
  readonly embedder: Embedder;
  readonly now?: () => Date;
}

/**
 * Semantic history. A query runs three ways at once: FTS5 over the
 * title, URL and captured text; a brute-force cosine over the int8 vectors; and a time parse
 * ("last week") that narrows both. The results merge into one ranked list. Nothing leaves the
 * machine: the model is local and the store is a file.
 */
export class HistoryIndex {
  private vectors: VectorBlock | null = null;
  private readonly options: HistoryIndexOptions;

  constructor(options: HistoryIndexOptions) {
    this.options = options;
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  /**
   * Embeds the readable text the store recorded with the visit. The store owns the `history` row,
   * the `history_text` row and the FTS entry, so this is not a second writer.
   */
  indexVisit(input: {
    readonly historyId: number;
    readonly url: string;
    readonly text: string;
  }): Effect.Effect<number | null, HistoryError> {
    if (isExcludedUrl(input.url) || readableText(input.text) === "") return Effect.succeed(null);
    return this.embedPending(1).pipe(Effect.as(input.historyId));
  }

  /** Embeds rows that have text but no vector yet. Returns how many it wrote. */
  embedPending(limit: number): Effect.Effect<number, HistoryError> {
    const self = this;
    return Effect.gen(function* () {
      const rows = self.options.db
        .prepare(
          `SELECT h.id AS id, h.url AS url, h.title AS title, t.text AS text
           FROM history h JOIN history_text t ON t.historyId = h.id
           LEFT JOIN history_vectors v ON v.historyId = h.id
           WHERE v.historyId IS NULL LIMIT ?`,
        )
        .all(limit) as unknown as ReadonlyArray<{
        id: number;
        url: string;
        title: string;
        text: string;
      }>;
      if (rows.length === 0) return 0;
      const vectors = yield* self.options.embedder
        .embed(rows.map((row) => embeddingText({ title: row.title, url: row.url, text: row.text })))
        .pipe(
          Effect.mapError(
            (cause) => new HistoryError({ operation: "embed", message: cause.message }),
          ),
        );
      const statement = self.options.db.prepare(
        `INSERT INTO history_vectors (historyId, model, vector, textSha256, embeddedAt)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(historyId) DO UPDATE SET vector = excluded.vector, embeddedAt = excluded.embeddedAt`,
      );
      const embeddedAt = self.now().toISOString();
      rows.forEach((row, index) => {
        const vector = vectors[index];
        if (vector === undefined) return;
        const { bytes, scale } = quantize(vector);
        const payload = new Uint8Array(bytes.length + 4);
        payload.set(bytes, 0);
        new DataView(payload.buffer).setFloat32(bytes.length, scale, true);
        statement.run(row.id, HISTORY_EMBEDDING_MODEL, payload, "", embeddedAt);
      });
      self.vectors = null;
      return rows.length;
    }).pipe(Effect.withSpan("HistoryIndex.embedPending"));
  }

  private loadVectors(): VectorBlock {
    if (this.vectors !== null) return this.vectors;
    const rows = this.options.db
      .prepare("SELECT historyId, vector FROM history_vectors")
      .all() as unknown as ReadonlyArray<{ historyId: number; vector: Uint8Array }>;
    const count = rows.length;
    const ids = new Int32Array(count);
    const bytes = new Int8Array(count * EMBEDDING_DIMENSIONS);
    const scales = new Float32Array(count);
    rows.forEach((row, index) => {
      const payload = row.vector;
      ids[index] = row.historyId;
      const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
      scales[index] = view.getFloat32(payload.byteLength - 4, true);
      const offset = index * EMBEDDING_DIMENSIONS;
      for (let dimension = 0; dimension < EMBEDDING_DIMENSIONS; dimension += 1) {
        bytes[offset + dimension] = (payload[dimension] ?? 128) - 128;
      }
    });
    this.vectors = { ids, bytes, scales, count };
    return this.vectors;
  }

  /** Loads the vectors now, so the first query does not pay for the read. */
  warmVectors(): Effect.Effect<number> {
    return Effect.sync(() => this.loadVectors().count);
  }

  search(input: {
    readonly query: string;
    readonly limit: number;
  }): Effect.Effect<ReadonlyArray<SemanticHistoryMatch>, HistoryError> {
    const self = this;
    return Effect.gen(function* () {
      const filter: TimeFilter = parseTimeFilter(input.query, self.now());
      const terms = filter.cleaned.trim();
      const scores = new Map<number, { text: number; vector: number }>();
      const bump = (id: number, key: "text" | "vector", value: number) => {
        const entry = scores.get(id) ?? { text: 0, vector: 0 };
        entry[key] = Math.max(entry[key], value);
        scores.set(id, entry);
      };

      if (terms !== "") {
        const match = ftsQuery(terms);
        if (match !== null) {
          const rows = self.options.db
            .prepare(
              `SELECT h.id AS id, bm25(history_fts) AS rank FROM history_fts
               JOIN history h ON h.id = history_fts.rowid
               WHERE history_fts MATCH ? ORDER BY rank LIMIT 200`,
            )
            .all(match) as unknown as ReadonlyArray<{ id: number; rank: number }>;
          for (const row of rows) bump(row.id, "text", 1 / (1 + Math.max(0, row.rank)));
          const textRows = self.options.db
            .prepare(
              `SELECT t.historyId AS id, bm25(history_text_fts) AS rank FROM history_text_fts
               JOIN history_text t ON t.historyId = history_text_fts.rowid
               WHERE history_text_fts MATCH ? ORDER BY rank LIMIT 200`,
            )
            .all(match) as unknown as ReadonlyArray<{ id: number; rank: number }>;
          for (const row of textRows) bump(row.id, "text", 1 / (1 + Math.max(0, row.rank)));
        }

        const queryVector = (yield* self.options.embedder
          .embed([terms])
          .pipe(
            Effect.mapError(
              (cause) => new HistoryError({ operation: "embed", message: cause.message }),
            ),
          ))[0];
        if (queryVector !== undefined) {
          const block = self.loadVectors();
          const scored: Array<{ id: number; score: number }> = [];
          for (let index = 0; index < block.count; index += 1) {
            const score = dotQuantized(
              queryVector,
              block.bytes.subarray(
                index * EMBEDDING_DIMENSIONS,
                (index + 1) * EMBEDDING_DIMENSIONS,
              ),
              block.scales[index] ?? 1,
            );
            if (score > 0.35) scored.push({ id: block.ids[index] ?? 0, score });
          }
          scored.sort((left, right) => right.score - left.score);
          for (const row of scored.slice(0, 200)) bump(row.id, "vector", row.score);
        }
      }

      const ids = [...scores.keys()];
      if (ids.length === 0) return [];
      const placeholders = ids.map(() => "?").join(",");
      const rows = self.options.db
        .prepare(`SELECT id, url, title, visitedAt FROM history WHERE id IN (${placeholders})`)
        .all(...ids) as unknown as ReadonlyArray<CandidateRow>;
      const nowMs = self.now().getTime();
      const matches: SemanticHistoryMatch[] = [];
      for (const row of rows) {
        const visitedMs = Date.parse(row.visitedAt);
        if (filter.fromMs !== null && visitedMs < filter.fromMs) continue;
        if (filter.toMs !== null && visitedMs > filter.toMs) continue;
        const entry = scores.get(row.id);
        if (entry === undefined) continue;
        const ageDays = Math.max(0, (nowMs - visitedMs) / 86_400_000);
        const recency = 1 / (1 + ageDays / 30);
        const score = entry.vector * 0.6 + entry.text * 0.3 + recency * 0.1;
        matches.push({
          url: row.url as SemanticHistoryMatch["url"],
          title: row.title as SemanticHistoryMatch["title"],
          visitedAt: row.visitedAt,
          score,
          via: entry.vector > 0 && entry.text > 0 ? "both" : entry.vector > 0 ? "vector" : "text",
        });
      }
      return matches.toSorted((left, right) => right.score - left.score).slice(0, input.limit);
    }).pipe(Effect.withSpan("HistoryIndex.search"));
  }
}

/** FTS5 wants its own quoting; a bare user string can be a syntax error. */
export const ftsQuery = (terms: string): string | null => {
  const words = terms
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 1)
    .slice(0, 12);
  if (words.length === 0) return null;
  return words.map((word) => `"${word}"*`).join(" OR ");
};
