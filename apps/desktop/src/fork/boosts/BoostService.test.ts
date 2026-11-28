import * as NodeSqlite from "node:sqlite";

import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { BrowserOrigin as BrowserOriginSchema, type BoostId } from "@t3tools/contracts";

import {
  BOOST_WORLD_NAME,
  applyInjection,
  planForAllOrigins,
  planInjection,
} from "./BoostInjector.ts";
import { BoostService, originOf } from "./BoostService.ts";
import { BoostStore } from "./BoostStore.ts";

type BrowserOrigin = typeof BrowserOriginSchema.Type;

const ORIGIN = "https://news.example" as BrowserOrigin;
const boostId = (value: string) => value as BoostId;

const HIDE_CSS = ".promo-banner { display: none !important; }";

/** Records every CDP command so the test can assert exactly what a boost sends. */
const recorder = () => {
  const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const send = (method: string, params?: Record<string, unknown>) => {
    calls.push({ method, ...(params === undefined ? {} : { params }) });
    if (method === "Page.getFrameTree") {
      return Promise.resolve({ frameTree: { frame: { id: "frame-1" } } });
    }
    if (method === "Page.createIsolatedWorld") {
      return Promise.resolve({ executionContextId: 7 });
    }
    return Promise.resolve({});
  };
  return { calls, send };
};

describe("boosts", () => {
  it.effect("hides an element with CSS and survives a restart", () =>
    Effect.gen(function* () {
      const file = new NodeSqlite.DatabaseSync(":memory:");
      const first = new BoostService(new BoostStore(file), () => "2026-11-17T04:00:00.000Z");
      const written = yield* first.write({
        id: boostId("boost-1"),
        origin: ORIGIN,
        name: "Hide the promo banner",
        css: HIDE_CSS,
        js: null,
        author: "agent",
      });
      assert.strictEqual(written.author, "agent");
      assert.isTrue(written.enabled);

      // A new service over the same database is what a restart looks like.
      const second = new BoostService(new BoostStore(file));
      const listed = second.list(ORIGIN);
      assert.strictEqual(listed.length, 1);
      assert.strictEqual(listed[0]?.css, HIDE_CSS);

      const plan = planInjection(listed);
      assert.strictEqual(plan.newDocument.length, 1);
      assert.include(plan.newDocument[0]?.source ?? "", "wheelhouse-boost-style");
      assert.include(plan.newDocument[0]?.source ?? "", HIDE_CSS);
    }),
  );

  it("runs JS in an isolated world, never the page's own", () => {
    const plan = planInjection([
      {
        id: boostId("boost-2"),
        origin: ORIGIN,
        name: "Collapse the sidebar",
        css: null,
        js: "document.querySelector('.sidebar')?.remove();",
        enabled: true,
        author: "agent",
        updatedAt: "2026-11-17T04:00:00.000Z",
      },
    ]);
    assert.strictEqual(plan.newDocument.length, 1);
    assert.strictEqual(plan.newDocument[0]?.worldName, BOOST_WORLD_NAME);
    assert.include(plan.newDocument[0]?.source ?? "", "querySelector");
  });

  it.effect("toggles per site and stops injecting when disabled", () =>
    Effect.gen(function* () {
      const file = new NodeSqlite.DatabaseSync(":memory:");
      const service = new BoostService(new BoostStore(file));
      yield* service.write({
        id: boostId("boost-3"),
        origin: ORIGIN,
        name: "Hide the promo banner",
        css: HIDE_CSS,
        js: null,
        author: "will",
      });
      yield* service.setEnabled(boostId("boost-3"), false);
      assert.strictEqual(service.list(ORIGIN)[0]?.enabled, false);
      assert.strictEqual(planInjection(service.list(ORIGIN)).newDocument.length, 0);
      assert.strictEqual(planForAllOrigins(service.listAll()).length, 0);

      yield* service.setEnabled(boostId("boost-3"), true);
      assert.strictEqual(planInjection(service.list(ORIGIN)).newDocument.length, 1);
    }),
  );

  it.effect("guards every origin's script so a boost never runs on another site", () =>
    Effect.gen(function* () {
      const file = new NodeSqlite.DatabaseSync(":memory:");
      const service = new BoostService(new BoostStore(file));
      yield* service.write({
        id: boostId("boost-4"),
        origin: ORIGIN,
        name: "Hide the promo banner",
        css: HIDE_CSS,
        js: null,
        author: "agent",
      });
      const scripts = planForAllOrigins(service.listAll());
      assert.strictEqual(scripts.length, 1);
      assert.include(scripts[0]?.source ?? "", `location.origin === "${ORIGIN}"`);
    }),
  );

  it("applies to the loaded document and registers for the next one", async () => {
    const { calls, send } = recorder();
    await applyInjection(send, {
      newDocument: [{ source: "/* css */" }],
      immediate: [{ source: "/* css */" }, { source: "/* js */", worldName: BOOST_WORLD_NAME }],
    });
    const methods = calls.map((call) => call.method);
    assert.deepStrictEqual(methods, [
      "Page.addScriptToEvaluateOnNewDocument",
      "Page.getFrameTree",
      "Runtime.evaluate",
      "Page.createIsolatedWorld",
      "Runtime.evaluate",
    ]);
    const isolated = calls[3]?.params;
    assert.strictEqual(isolated?.worldName, BOOST_WORLD_NAME);
    assert.strictEqual(isolated?.grantUniveralAccess, false);
    assert.strictEqual(calls[4]?.params?.contextId, 7);
  });

  it.effect("rejects a boost with no source and a non-origin scope", () =>
    Effect.gen(function* () {
      const service = new BoostService(new BoostStore(new NodeSqlite.DatabaseSync(":memory:")));
      const empty = yield* Effect.exit(
        service.write({
          id: boostId("boost-5"),
          origin: ORIGIN,
          name: "Nothing",
          css: null,
          js: null,
          author: "agent",
        }),
      );
      assert.strictEqual(empty._tag, "Failure");
      const scoped = yield* Effect.exit(
        service.write({
          id: boostId("boost-6"),
          origin: "https://example.com/path" as BrowserOrigin,
          name: "Too wide",
          css: HIDE_CSS,
          js: null,
          author: "agent",
        }),
      );
      assert.strictEqual(scoped._tag, "Failure");
    }),
  );

  it("reads the origin from a URL and refuses non-web schemes", () => {
    assert.strictEqual(originOf("https://news.example/a/b?c=1"), ORIGIN);
    assert.strictEqual(originOf("file:///etc/passwd"), null);
    assert.strictEqual(originOf("not a url"), null);
  });
});
