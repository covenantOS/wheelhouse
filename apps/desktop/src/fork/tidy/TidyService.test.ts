// @effect-diagnostics globalDate:off - the test seeds wall-clock visits.
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { BrowserTitle as BrowserTitleSchema, type TidyProposal } from "@t3tools/contracts";

type BrowserTitle = typeof BrowserTitleSchema.Type;

import { SlpBrowserStore, openForTest } from "../browser/store/BrowserStore.ts";
import { TidyService } from "./TidyService.ts";
import {
  buildPrompt,
  heuristicProposal,
  makeModelProposer,
  validateProposal,
  type TidyCandidate,
  type TidyProposer,
} from "./TidyProposer.ts";

const candidate = (
  itemId: string,
  title: string,
  origin: string,
  lastShownAt: string | null = "2026-11-16T12:00:00.000Z",
): TidyCandidate => ({
  itemId: itemId as TidyCandidate["itemId"],
  title,
  origin,
  kind: "today",
  spaceId: "space-1",
  lastShownAt,
});

const storeLayer = () =>
  Layer.effect(SlpBrowserStore, openForTest({ database: new NodeSqlite.DatabaseSync(":memory:") }));

describe("tidy proposal", () => {
  it("groups three tabs of one site and renames a bare-URL title", () => {
    const proposal = heuristicProposal(
      [
        candidate("a", "https://docs.example.com/guide", "docs.example.com"),
        candidate("b", "Getting started", "docs.example.com"),
        candidate("c", "API reference", "docs.example.com"),
        candidate("d", "https://news.example.com", "news.example.com"),
      ],
      new Date("2026-11-17T04:00:00.000Z"),
    );
    const group = proposal.changes.find((change) => change._tag === "Group");
    assert.isDefined(group);
    if (group?._tag === "Group") {
      assert.deepStrictEqual([...group.itemIds], ["a", "b", "c"]);
      assert.strictEqual(group.folderTitle, "Example");
    }
    const rename = proposal.changes.find((change) => change._tag === "Rename");
    assert.isDefined(rename);
  });

  it("archives a tab nobody has shown in a week", () => {
    const proposal = heuristicProposal(
      [candidate("old", "Quarterly report", "reports.example.com", "2026-11-01T00:00:00.000Z")],
      new Date("2026-11-17T04:00:00.000Z"),
    );
    const archive = proposal.changes.find((change) => change._tag === "Archive");
    assert.isDefined(archive);
    if (archive?._tag === "Archive") assert.deepStrictEqual([...archive.itemIds], ["old"]);
  });

  it("sends titles and origins only, never page text", () => {
    const prompt = buildPrompt([candidate("a", "Getting started", "docs.example.com")]);
    assert.include(prompt, "docs.example.com");
    assert.include(prompt, "Getting started");
    assert.notInclude(prompt, "<html");
  });

  it("drops a model answer that invents item ids", () => {
    const proposal = validateProposal(
      {
        changes: [
          { tag: "Rename", itemId: "ghost", title: "Nope" },
          { tag: "Rename", itemId: "a", title: "Docs" },
          { tag: "Group", folderTitle: "Empty", itemIds: ["ghost"] },
        ],
      },
      [candidate("a", "Getting started", "docs.example.com")],
      new Date("2026-11-17T04:00:00.000Z"),
    );
    assert.strictEqual(proposal.changes.length, 1);
    assert.strictEqual(proposal.changes[0]?._tag, "Rename");
  });

  it.effect("falls back to the deterministic proposal when the model fails", () =>
    Effect.gen(function* () {
      const failing: TidyProposer = {
        propose: () => Effect.fail(new Error("model down") as never),
      };
      const emptyStore = {
        snapshot: () =>
          Effect.succeed({
            revision: 1,
            spaces: [],
            items: [],
            splits: [],
            windows: [],
            live: [],
          }),
      } as never;
      const service = new TidyService(emptyStore, failing);
      const proposal = yield* service.propose();
      assert.deepStrictEqual(proposal.changes, []);
    }),
  );

  it.effect("parses a model answer through the proposer", () =>
    Effect.gen(function* () {
      const proposer = makeModelProposer(
        () =>
          Effect.succeed(
            JSON.stringify({ changes: [{ tag: "Rename", itemId: "a", title: "Docs" }] }),
          ),
        () => new Date("2026-11-17T04:00:00.000Z"),
      );
      const proposal = yield* proposer.propose([
        candidate("a", "https://docs.example.com", "docs.example.com"),
      ]);
      assert.strictEqual(proposal.changes.length, 1);
    }),
  );
});

describe("tidy apply and undo", () => {
  it.effect("applies a batch and reverses it in one step", () =>
    Effect.gen(function* () {
      const store = yield* SlpBrowserStore;
      const space = yield* store.createSpace({ name: "Work" });
      const first = yield* store.createItem({
        kind: "today",
        spaceId: space.id,
        url: "https://docs.example.com/a",
        title: "https://docs.example.com/a",
      });
      const second = yield* store.createItem({
        kind: "today",
        spaceId: space.id,
        url: "https://docs.example.com/b",
        title: "Getting started",
      });
      const third = yield* store.createItem({
        kind: "today",
        spaceId: space.id,
        url: "https://docs.example.com/c",
        title: "API reference",
      });

      const service = new TidyService(store, {
        propose: () => Effect.succeed({ changes: [], proposedAt: "" }),
      });
      const proposal: TidyProposal = {
        changes: [
          { _tag: "Rename", itemId: first.id, title: "Docs home" as BrowserTitle },
          { _tag: "Group", folderTitle: "Docs" as BrowserTitle, itemIds: [second.id, third.id] },
        ],
        proposedAt: "2026-11-17T04:00:00.000Z",
      };

      const result = yield* service.apply(proposal);
      assert.strictEqual(result.applied, 3);

      const after = yield* store.snapshot();
      const renamed = after.items.find((item) => item.id === first.id);
      assert.strictEqual(renamed?.customTitle, "Docs home");
      const folder = after.items.find((item) => item.kind === "folder");
      assert.isDefined(folder);
      const grouped = after.items.filter((item) => item.parentId === folder?.id);
      assert.strictEqual(grouped.length, 2);

      yield* service.undo(result.undo);
      const undone = yield* store.snapshot();
      assert.strictEqual(undone.items.find((item) => item.id === first.id)?.customTitle, null);
      assert.strictEqual(undone.items.filter((item) => item.kind === "folder").length, 0);
      assert.strictEqual(undone.items.filter((item) => item.parentId !== null).length, 0);
    }).pipe(
      Effect.provide(storeLayer().pipe(Layer.provideMerge(NodeServices.layer))),
      Effect.scoped,
    ),
  );

  it.effect("archives and restores", () =>
    Effect.gen(function* () {
      const store = yield* SlpBrowserStore;
      const space = yield* store.createSpace({ name: "Work" });
      const item = yield* store.createItem({
        kind: "today",
        spaceId: space.id,
        url: "https://old.example.com",
        title: "Old",
      });
      const service = new TidyService(store, {
        propose: () => Effect.succeed({ changes: [], proposedAt: "" }),
      });
      const result = yield* service.apply({
        changes: [{ _tag: "Archive", itemIds: [item.id] }],
        proposedAt: "2026-11-17T04:00:00.000Z",
      });
      assert.strictEqual((yield* store.snapshot()).items.length, 0);
      yield* service.undo(result.undo);
      assert.strictEqual((yield* store.snapshot()).items.length, 1);
    }).pipe(
      Effect.provide(storeLayer().pipe(Layer.provideMerge(NodeServices.layer))),
      Effect.scoped,
    ),
  );
});
