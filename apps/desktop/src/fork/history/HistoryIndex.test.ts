// @effect-diagnostics globalDate:off globalDateInEffect:off globalConsoleInEffect:off nodeBuiltinImport:off - the bench seeds wall-clock visits and prints its measurement.
// oxlint-disable t3code/no-wall-clock-in-tests -- the benches measure elapsed time on purpose; they run only behind WHEELHOUSE_BENCH=1.
import * as NodeFS from "node:fs";
import * as NodeSqlite from "node:sqlite";

import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { HISTORY_EMBEDDING_MODEL } from "@t3tools/contracts";

import { BROWSER_STORE_MIGRATIONS } from "../browser/store/migrations.ts";
import { makeOnnxEmbedder, type Embedder } from "./Embedder.ts";
import { HistoryIndex, ftsQuery, isExcludedUrl, readableText } from "./HistoryIndex.ts";
import { parseTimeFilter } from "./TimeParse.ts";
import { WordPieceTokenizer, normalize, preTokenize } from "./Tokenizer.ts";

const MODEL_DIR = process.env.WHEELHOUSE_EMBED_MODEL_DIR;
const BENCH = process.env.WHEELHOUSE_BENCH === "1";
const BENCH_OUT = process.env.WHEELHOUSE_BENCH_OUT ?? "/tmp";
const ORT_DIR = process.env.WHEELHOUSE_ORT_DIR;

/** A deterministic stand-in so the index's own logic is tested without the model. */
const fakeEmbedder = (): Embedder => ({
  model: HISTORY_EMBEDDING_MODEL,
  dimensions: 8,
  embed: (texts) =>
    Effect.succeed(
      texts.map((text) => {
        const vector = new Float32Array(8);
        for (const word of text.toLowerCase().split(/[^a-z]+/)) {
          if (word === "") continue;
          let hash = 0;
          for (const char of word) hash = (hash * 31 + char.charCodeAt(0)) % 8;
          vector[hash] = (vector[hash] ?? 0) + 1;
        }
        let sum = 0;
        for (const value of vector) sum += value * value;
        const length = Math.sqrt(sum) || 1;
        for (let index = 0; index < vector.length; index += 1) {
          vector[index] = (vector[index] ?? 0) / length;
        }
        return vector;
      }),
    ),
});

/** The store's own schema, so the index is tested against the tables migration 4 creates. */
const openDb = (): NodeSqlite.DatabaseSync => {
  const db = new NodeSqlite.DatabaseSync(":memory:");
  for (const migration of BROWSER_STORE_MIGRATIONS) db.exec(migration.sql);
  return db;
};

/** What the store's `recordVisit` writes: the visit, its readable text and the FTS entry. */
const seedVisit = (
  db: NodeSqlite.DatabaseSync,
  input: { url: string; title: string; text: string; visitedAt: string },
): number => {
  const historyId = Number(
    db
      .prepare("INSERT INTO history (url, title, visitedAt, transition) VALUES (?, ?, ?, 'link')")
      .run(input.url, input.title, input.visitedAt).lastInsertRowid,
  );
  db.prepare("INSERT INTO history_text (historyId, text, capturedAt) VALUES (?, ?, ?)").run(
    historyId,
    input.text,
    input.visitedAt,
  );
  return historyId;
};

describe("history text capture", () => {
  it("caps the text at 1.5k characters and collapses whitespace", () => {
    const text = readableText(`${"word ".repeat(1_000)}\n\n  more`);
    assert.isAtMost(text.length, 1_500);
    assert.notInclude(text, "\n");
  });

  it("never captures a bank, health or mail origin", () => {
    assert.isTrue(isExcludedUrl("https://www.chase.com/account"));
    assert.isTrue(isExcludedUrl("https://mychart.example.org/results"));
    assert.isTrue(isExcludedUrl("https://mail.google.com/mail/u/0"));
    assert.isFalse(isExcludedUrl("https://docs.example.com/guide"));
  });

  it("quotes an FTS query so a stray character cannot break it", () => {
    assert.strictEqual(ftsQuery("invoice reconciliation"), '"invoice"* OR "reconciliation"*');
    assert.isNull(ftsQuery("a !"));
  });
});

describe("time parse", () => {
  const now = new Date("2026-11-17T14:00:00.000Z");

  it("understands last week and removes the phrase from the query", () => {
    const filter = parseTimeFilter("invoice last week", now);
    assert.strictEqual(filter.cleaned, "invoice");
    assert.strictEqual(filter.phrase, "last week");
    assert.isNotNull(filter.fromMs);
  });

  it("understands yesterday as a closed day", () => {
    const filter = parseTimeFilter("yesterday permit", now);
    assert.strictEqual(filter.cleaned, "permit");
    assert.isNotNull(filter.fromMs);
    assert.isNotNull(filter.toMs);
  });

  it("understands a month name and a relative count", () => {
    assert.strictEqual(parseTimeFilter("in october estimate", now).cleaned, "estimate");
    assert.strictEqual(parseTimeFilter("3 days ago dispatch", now).cleaned, "dispatch");
  });

  it("leaves a query with no time phrase alone", () => {
    const filter = parseTimeFilter("quarterly invoice", now);
    assert.strictEqual(filter.cleaned, "quarterly invoice");
    assert.isNull(filter.fromMs);
  });
});

describe("history index", () => {
  it.effect("finds a page by a word in its captured text", () =>
    Effect.gen(function* () {
      const db = openDb();
      const index = new HistoryIndex({ db, embedder: fakeEmbedder() });
      const reconcile = seedVisit(db, {
        url: "https://docs.example.com/reconcile",
        title: "Reconciling invoices",
        text: "At the end of each quarter, reconcile every invoice against the ledger.",
        visitedAt: "2026-11-16T10:00:00.000Z",
      });
      yield* index.indexVisit({
        historyId: reconcile,
        url: "https://docs.example.com/reconcile",
        text: "At the end of each quarter, reconcile every invoice against the ledger.",
      });
      const pizza = seedVisit(db, {
        url: "https://news.example.com/pizza",
        title: "Best pizza",
        text: "Where to eat in Tampa.",
        visitedAt: "2026-11-16T11:00:00.000Z",
      });
      yield* index.indexVisit({
        historyId: pizza,
        url: "https://news.example.com/pizza",
        text: "Where to eat in Tampa.",
      });
      const matches = yield* index.search({ query: "ledger", limit: 5 });
      assert.strictEqual(matches[0]?.url, "https://docs.example.com/reconcile");
      assert.strictEqual(matches[0]?.via, "both");
    }),
  );

  it.effect("skips an excluded origin and a page with no text", () =>
    Effect.gen(function* () {
      const db = openDb();
      const index = new HistoryIndex({ db, embedder: fakeEmbedder() });
      const bank = yield* index.indexVisit({
        historyId: 1,
        url: "https://www.chase.com/account",
        text: "Balance 1000",
      });
      const empty = yield* index.indexVisit({
        historyId: 2,
        url: "https://docs.example.com/blank",
        text: "   ",
      });
      assert.isNull(bank);
      assert.isNull(empty);
      assert.strictEqual((yield* index.search({ query: "balance", limit: 5 })).length, 0);
    }),
  );

  it.effect("narrows by time", () =>
    Effect.gen(function* () {
      const db = openDb();
      const index = new HistoryIndex({
        db,
        embedder: fakeEmbedder(),
        now: () => new Date("2026-11-17T14:00:00.000Z"),
      });
      const old = seedVisit(db, {
        url: "https://docs.example.com/old",
        title: "Old invoice",
        text: "invoice from a while ago",
        visitedAt: "2026-10-01T10:00:00.000Z",
      });
      yield* index.indexVisit({
        historyId: old,
        url: "https://docs.example.com/old",
        text: "invoice from a while ago",
      });
      const recentVisit = seedVisit(db, {
        url: "https://docs.example.com/new",
        title: "New invoice",
        text: "invoice from this week",
        visitedAt: "2026-11-16T10:00:00.000Z",
      });
      yield* index.indexVisit({
        historyId: recentVisit,
        url: "https://docs.example.com/new",
        text: "invoice from this week",
      });
      const recent = yield* index.search({ query: "invoice last week", limit: 5 });
      assert.deepStrictEqual(
        recent.map((match) => match.url),
        ["https://docs.example.com/new"],
      );
    }),
  );
});

describe("tokenizer", () => {
  it("lowercases, strips accents and splits punctuation", () => {
    assert.strictEqual(normalize("Café, INVOICE!"), "cafe, invoice!");
    assert.deepStrictEqual(preTokenize("a-b c"), ["a", "-", "b", "c"]);
  });

  it("splits a word into word pieces", () => {
    const tokenizer = new WordPieceTokenizer({
      model: {
        type: "WordPiece",
        unk_token: "[UNK]",
        continuing_subword_prefix: "##",
        max_input_chars_per_word: 100,
        vocab: { "[PAD]": 0, "[UNK]": 100, "[CLS]": 101, "[SEP]": 102, invoice: 1, "##s": 2 },
      },
    });
    assert.deepStrictEqual(tokenizer.wordPieces("invoices"), ["invoice", "##s"]);
    assert.deepStrictEqual(tokenizer.tokenize("invoices"), [101, 1, 2, 102]);
  });
});

/** A fixed 384-dimension vector, so the scan can be timed without loading the model. */
const fixedEmbedder = (): Embedder => {
  const vector = new Float32Array(384);
  for (let index = 0; index < 384; index += 1) vector[index] = Math.sin(index) / 20;
  return {
    model: HISTORY_EMBEDDING_MODEL,
    dimensions: 384,
    embed: (texts) => Effect.succeed(texts.map(() => vector)),
  };
};

describe.skipIf(!BENCH)("vector scan at 50,000 pages", () => {
  it.effect("loads and scans 50,000 vectors in one pass", () =>
    Effect.gen(function* () {
      const db = openDb();
      const index = new HistoryIndex({ db, embedder: fixedEmbedder() });
      const insert = db.prepare(
        "INSERT INTO history (url, title, visitedAt, transition) VALUES (?, ?, ?, 'link')",
      );
      const insertVector = db.prepare(
        "INSERT INTO history_vectors (historyId, model, vector, textSha256, embeddedAt) VALUES (?, ?, ?, '', ?)",
      );
      const payload = new Uint8Array(388);
      for (let position = 0; position < 50_000; position += 1) {
        insert.run(
          `https://site-${String(position % 997)}.example/page-${String(position)}`,
          `Page ${String(position)}`,
          new Date(Date.UTC(2026, 0, 1) + position * 60_000).toISOString(),
        );
        for (let dimension = 0; dimension < 384; dimension += 1) {
          payload[dimension] = (position * 31 + dimension * 7) % 256;
        }
        new DataView(payload.buffer).setFloat32(384, 0.01, true);
        insertVector.run(
          position + 1,
          HISTORY_EMBEDDING_MODEL,
          payload,
          "2026-11-17T00:00:00.000Z",
        );
      }
      const loadStarted = performance.now();
      const loaded = yield* index.warmVectors();
      const loadMs = performance.now() - loadStarted;
      const scanStarted = performance.now();
      const matches = yield* index.search({ query: "page", limit: 10 });
      const scanMs = performance.now() - scanStarted;
      const measurement =
        `50k vectors: loaded ${String(loaded)} in ${loadMs.toFixed(0)} ms, ` +
        `first query ${scanMs.toFixed(0)} ms, ${String(matches.length)} results`;
      console.info(measurement);
      yield* Effect.sync(() => {
        NodeFS.writeFileSync(`${BENCH_OUT}/scan-bench.txt`, `${measurement}\n`);
      });
      assert.isAtLeast(loaded, 50_000);
      assert.isBelow(scanMs, 500);
    }),
  );
});

/**
 * The acceptance bench: 50,000 seeded pages, one paraphrase query, the seeded page must land in
 * the top three. It needs the real model, so it runs only when the model directory is set.
 */
describe("semantic history at 50,000 pages", () => {
  // oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- the 50k acceptance bench needs the real ONNX model, which is not in the repo.
  it.effect.skipIf(MODEL_DIR === undefined)(
    "finds a seeded page by paraphrase in the top 3 of 50,000",
    () =>
      Effect.gen(function* () {
        const embedder = yield* makeOnnxEmbedder({
          modelDir: MODEL_DIR as string,
          ...(ORT_DIR === undefined ? {} : { runtimeDir: ORT_DIR }),
          batchSize: 32,
        });
        const db = openDb();
        const index = new HistoryIndex({ db, embedder });

        const subjects = [
          "invoice",
          "permit",
          "estimate",
          "dispatch",
          "warranty",
          "supplier",
          "payroll",
          "inspection",
          "crew",
          "parts",
        ];
        const verbs = [
          "reconcile",
          "schedule",
          "approve",
          "review",
          "submit",
          "track",
          "update",
          "close",
          "file",
          "audit",
        ];
        const objects = [
          "for the Tampa office",
          "for the Clearwater job",
          "for the quarter",
          "for the new client",
          "for the service van",
          "for the warehouse",
          "for the night shift",
          "for the warranty claim",
          "for the supplier order",
          "for the inspection report",
        ];
        const insert = db.prepare(
          "INSERT INTO history (url, title, visitedAt, transition) VALUES (?, ?, ?, 'link')",
        );
        const insertText = db.prepare(
          "INSERT INTO history_text (historyId, text, capturedAt) VALUES (?, ?, ?)",
        );
        const total = 50_000;
        const seededIndex = 31_337;
        const seededTitle = "Quarterly invoice reconciliation for the Tampa office";
        const seededText =
          "How to reconcile every invoice at the end of each quarter for the Tampa office, step by step.";
        for (let position = 0; position < total; position += 1) {
          const title =
            position === seededIndex
              ? seededTitle
              : `${verbs[position % verbs.length]} ${subjects[(position * 7) % subjects.length]} ${
                  objects[(position * 13) % objects.length]
                } ${String(position)}`;
          insert.run(
            `https://site-${String(position % 997)}.example/page-${String(position)}`,
            title,
            new Date(Date.UTC(2026, 0, 1) + position * 60_000).toISOString(),
          );
          insertText.run(
            position + 1,
            position === seededIndex
              ? seededText
              : `A page about ${title.toLowerCase()}, with notes and a short summary.`,
            "2026-11-17T00:00:00.000Z",
          );
        }

        const started = performance.now();
        let embedded = 0;
        for (;;) {
          const count = yield* index.embedPending(2_000);
          embedded += count;
          if (count === 0) break;
        }
        const embedMs = performance.now() - started;
        assert.isAtLeast(embedded, total);

        yield* index.warmVectors();
        const queryStarted = performance.now();
        const matches = yield* index.search({
          query: "how do I square up all the bills at the end of the quarter for the Tampa branch",
          limit: 10,
        });
        const queryMs = performance.now() - queryStarted;
        const rank = matches.findIndex((match) =>
          match.url.endsWith(`page-${String(seededIndex)}`),
        );
        const measurement =
          `50k pages: embedded ${String(embedded)} in ${(embedMs / 1_000).toFixed(1)} s, ` +
          `query ${queryMs.toFixed(1)} ms, seeded rank ${String(rank + 1)}`;
        console.info(measurement);
        yield* Effect.sync(() => {
          NodeFS.writeFileSync(`${BENCH_OUT}/history-bench.txt`, `${measurement}\n`);
        });
        assert.isAtLeast(rank, 0, "the seeded page must be in the results");
        assert.isBelow(rank, 3, `the seeded page must be in the top 3, was ${String(rank + 1)}`);
        assert.isBelow(queryMs, 1_000);
      }),
    { timeout: 1_800_000 },
  );
});
