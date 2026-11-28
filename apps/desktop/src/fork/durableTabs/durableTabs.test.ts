import { expect, it } from "@effect/vitest";
import type { AgentRunId, BrowserItemId, BrowserTabSleepState } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as NodeSqlite from "node:sqlite";

import { make } from "./DurableTabs.ts";

const runId = "run-durable" as AgentRunId;
const itemId = "item-agent" as BrowserItemId;
const navigation: BrowserTabSleepState = {
  entries: [
    { url: "https://fixture.test/form", title: "Form" },
    { url: "https://fixture.test/form/2", title: "Step 2", pageState: "saved" },
  ],
  index: 1,
};
const checkpoint = {
  runId,
  planCursor: 1,
  variables: { customer: "42" },
  url: "https://fixture.test/form/2" as const,
  lastPageMapHash: null,
  savedAt: "2026-11-17T12:00:00.000Z",
};

const fixture = () => {
  const db = new NodeSqlite.DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE items (id TEXT PRIMARY KEY, kind TEXT NOT NULL); INSERT INTO items VALUES ('item-agent', 'agent');",
  );
  return db;
};

const history = () => {
  const calls: unknown[] = [];
  return {
    calls,
    history: {
      getAllEntries: () => [],
      getActiveIndex: () => -1,
      restore: (options: unknown) => calls.push(options),
    },
  };
};

it.effect("resumes the same tab after a store kill with navigation and cursor intact", () =>
  Effect.gen(function* () {
    const db = fixture();
    yield* Effect.addFinalizer(() => Effect.sync(() => db.close()));
    const first = yield* make(db);
    yield* first.attach(itemId, runId, "thread:fixture");
    yield* first.saveCheckpoint(itemId, checkpoint, navigation);
    yield* first.kill(itemId, navigation);
    const second = yield* make(db);
    const saved = yield* second.load(runId);
    expect(saved?.checkpoint).toMatchObject({
      planCursor: 1,
      leaseOwner: "thread:fixture",
      navigation,
      variables: { customer: "42" },
    });
    const { calls, history: target } = history();
    expect(yield* second.resume(runId, target, async () => true, 3)).toEqual({
      _tag: "Resume",
      cursor: 1,
    });
    expect(calls).toEqual([{ entries: navigation.entries, index: 1 }]);
  }),
);

it.effect("does not restore or continue when the last postcondition changed", () =>
  Effect.gen(function* () {
    const db = fixture();
    yield* Effect.addFinalizer(() => Effect.sync(() => db.close()));
    const tabs = yield* make(db);
    yield* tabs.attach(itemId, runId);
    yield* tabs.saveCheckpoint(itemId, checkpoint, navigation);
    const { calls, history: target } = history();
    expect(yield* tabs.resume(runId, target, async () => false)).toEqual({
      _tag: "Changed",
      cursor: 1,
    });
    expect(calls).toEqual([]);
  }),
);

it.effect("refuses to put a durable run in a normal browser tab", () =>
  Effect.gen(function* () {
    const db = fixture();
    yield* Effect.addFinalizer(() => Effect.sync(() => db.close()));
    db.prepare("INSERT INTO items VALUES ('web', 'web')").run();
    const tabs = yield* make(db);
    const error = yield* Effect.flip(tabs.attach("web" as BrowserItemId, runId));
    expect(error.message).toContain("Durable runs require an agent tab");
  }),
);
