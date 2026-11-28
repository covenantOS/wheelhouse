import { describe, expect, it } from "@effect/vitest";
import { type AgentLeaseId, PreviewTabId, ThreadId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { SessionControl } from "../../preview/SessionControl.ts";
import { AgentControl } from "./agents/AgentControl.ts";
import {
  clientsFor,
  connectFakeDesktop,
  connectFakeHost,
  emitPreviewEvent,
  hostKey,
  inventory,
  layerHarness,
  letOthersRun,
  makeRecorder,
  MIRROR_THREAD_ID,
  outsideScope,
  type Recorder,
  threadScope,
  WILL_TAB,
} from "./agents/testkit.ts";

const run = <E, R>(recorder: Recorder, body: Effect.Effect<void, E, R>) =>
  Effect.gen(function* () {
    yield* connectFakeHost(recorder);
    yield* connectFakeDesktop(recorder, inventory());
    yield* body;
  }).pipe(Effect.provide(layerHarness(recorder)));

const BACKGROUND_TAB = PreviewTabId.make("agent-tab-1");
const LOCAL_THREAD = ThreadId.make("local-thread-a");

const everyTool: ReadonlyArray<{
  readonly name: string;
  readonly params: Record<string, unknown>;
}> = [
  { name: "browser_tabs", params: {} },
  { name: "browser_request_tab", params: { item: "current", mode: "read" } },
  { name: "browser_return_tab", params: { tabId: WILL_TAB } },
  { name: "browser_handoff", params: { message: "Sign in to Mail" } },
  { name: "browser_open", params: { url: "https://example.com/private?token=secret" } },
  { name: "browser_status", params: {} },
  { name: "browser_snapshot", params: {} },
  { name: "browser_act", params: { action: "type", locator: "aria-ref=e1", text: "hunter2" } },
  { name: "browser_evaluate", params: { expression: "document.cookie" } },
  { name: "browser_wait_for", params: { text: "Inbox" } },
  { name: "browser_navigate", params: { url: "https://example.com/other?token=secret" } },
  { name: "browser_dialog", params: { accept: true } },
  { name: "browser_close", params: {} },
  { name: "browser_recording_start", params: {} },
  { name: "browser_recording_stop", params: {} },
];

type Client = ReturnType<Effect.Success<typeof clientsFor>>;

const callTool = (client: Client, name: string, params: Record<string, unknown>) =>
  name === "browser_snapshot"
    ? client.read(params as never)
    : client.call(name as never, params as never);

const refusedAfter = (how: "stop" | "revoke") => {
  const recorder = makeRecorder();
  return run(
    recorder,
    Effect.gen(function* () {
      const control = yield* AgentControl;
      const client = (yield* clientsFor)(outsideScope());
      expect((yield* client.call("browser_tabs", {})).ok).toBe(true);
      const grant = (yield* control.listGrants)[0]!;
      if (how === "stop") yield* control.stopAll;
      else yield* control.revokeGrant(grant.clientId);
      const before = (yield* control.listAudit({})).length;
      const sent = recorder.requests.length;
      for (const tool of everyTool) {
        const result = yield* callTool(client, tool.name, tool.params);
        expect(result.code, tool.name).toBe(how === "stop" ? "stopped_by_user" : "no_grant");
      }
      expect(recorder.requests.length).toBe(sent);
      const after = yield* control.listAudit({});
      const rows = after.slice(0, after.length - before);
      const toolRows = rows.filter((row) => row.operation === "tool-call");
      for (const tool of everyTool) {
        const matching = toolRows.filter((row) => row.toolName === tool.name);
        expect(matching, tool.name).toHaveLength(1);
        expect(matching[0], tool.name).toMatchObject({
          result: "denied",
          reason: how === "stop" ? "stopped_by_user" : "no_grant",
          clientId: grant.clientId,
          origin: null,
        });
      }
      expect(toolRows).toHaveLength(everyTool.length);
      expect(JSON.stringify(rows)).not.toContain("secret");
      expect(JSON.stringify(rows)).not.toContain("hunter2");
    }),
  );
};

describe("a refused outside caller is audited at the entry point", () => {
  it.effect("every browser tool after Stop writes one denied row", () => refusedAfter("stop"));
  it.effect("every browser tool after revocation writes one denied row", () =>
    refusedAfter("revoke"),
  );

  it.effect("a read-only client refused a write is audited with the tool name", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const control = yield* AgentControl;
        const client = (yield* clientsFor)(outsideScope("oauth-session-ro", "read-only"));
        expect((yield* client.call("browser_open", { url: "https://example.com" })).code).toBe(
          "read_only_lease",
        );
        const rows = (yield* control.listAudit({})).filter((row) => row.operation === "tool-call");
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          toolName: "browser_open",
          result: "denied",
          reason: "read_only_lease",
        });
      }),
    );
  });
});

const openBackgroundTab = (recorder: Recorder, threadId: ThreadId, tabId = BACKGROUND_TAB) =>
  Effect.gen(function* () {
    recorder.hostTabs.set(hostKey(threadId, tabId), {
      control: new SessionControl("agent"),
      dropped: Deferred.makeUnsafe<void>(),
    });
    yield* emitPreviewEvent(recorder, {
      type: "opened",
      threadId,
      tabId,
      createdAt: "2026-11-16T00:00:00.000Z",
      serverEpoch: "epoch-1",
      revision: 3,
      snapshot: {
        threadId,
        tabId,
        navStatus: { _tag: "Idle" },
        canGoBack: false,
        canGoForward: false,
        runtime: "server",
        automationOwner: "agent",
        updatedAt: "2026-11-16T00:00:00.000Z",
      },
    });
    yield* letOthersRun;
  });

const toolCallRows = (control: AgentControl["Service"], toolName: string) =>
  control
    .listAudit({})
    .pipe(
      Effect.map((rows) =>
        rows.filter((row) => row.operation === "tool-call" && row.toolName === toolName),
      ),
    );

const gate = (recorder: Recorder, operation: string) => {
  const opened = Deferred.makeUnsafe<void>();
  recorder.gates.set(operation, opened);
  return Deferred.succeed(opened, undefined);
};

const signal = (recorder: Recorder, operation: string) => {
  const done = Deferred.makeUnsafe<void>();
  recorder.started.set(operation, done);
  return Deferred.await(done);
};

describe("Stop-raced calls record their outcome before answering the caller", () => {
  it.effect("an outside client's action on its own background tab", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const control = yield* AgentControl;
        const client = (yield* clientsFor)(outsideScope());
        expect((yield* client.call("browser_tabs", {})).ok).toBe(true);
        yield* openBackgroundTab(recorder, MIRROR_THREAD_ID);
        const started = signal(recorder, "click");
        const release = gate(recorder, "click");
        const clicking = yield* Effect.forkChild(
          client.call("browser_act", {
            action: "click",
            locator: "aria-ref=e5",
            tabId: BACKGROUND_TAB,
          }),
        );
        yield* started;
        const stopping = yield* Effect.forkChild(control.stopAll);
        yield* letOthersRun;
        yield* release;
        yield* Fiber.join(stopping);
        expect((yield* Fiber.join(clicking)).code).toBe("stopped_by_user");
        const rows = yield* toolCallRows(control, "browser_act");
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          result: "stopped",
          reason: "interrupted-may-have-taken-effect:stopped_by_user",
        });
        expect(yield* toolCallRows(control, "browser_act")).toHaveLength(1);
      }),
    );
  });

  it.effect("an outside client's action on a lent tab", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const control = yield* AgentControl;
        const client = (yield* clientsFor)(outsideScope());
        const lent = yield* client.call("browser_request_tab", { item: "current", mode: "act" });
        const { leaseId, tabId } = lent.value as { leaseId: AgentLeaseId; tabId: string };
        const started = signal(recorder, "click");
        const release = gate(recorder, "click");
        const clicking = yield* Effect.forkChild(
          client.call("browser_act", { action: "click", locator: "aria-ref=e5", tabId }),
        );
        yield* started;
        const stopping = yield* Effect.forkChild(control.stopLease(leaseId));
        yield* letOthersRun;
        yield* release;
        yield* Fiber.join(stopping);
        expect((yield* Fiber.join(clicking)).code).toBe("stopped_by_user");
        const rows = yield* toolCallRows(control, "browser_act");
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          result: "stopped",
          reason: "interrupted-may-have-taken-effect:stopped_by_user",
        });
      }),
    );
  });

  it.effect("a local thread's action on its own background tab", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const control = yield* AgentControl;
        const client = (yield* clientsFor)(threadScope(LOCAL_THREAD));
        yield* openBackgroundTab(recorder, LOCAL_THREAD);
        const started = signal(recorder, "click");
        const release = gate(recorder, "click");
        const clicking = yield* Effect.forkChild(
          client.call("browser_act", {
            action: "click",
            locator: "aria-ref=e5",
            tabId: BACKGROUND_TAB,
          }),
        );
        yield* started;
        const stopping = yield* Effect.forkChild(control.stopThread(LOCAL_THREAD));
        yield* letOthersRun;
        yield* release;
        yield* Fiber.join(stopping);
        yield* Fiber.join(clicking);
        const rows = yield* toolCallRows(control, "browser_act");
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ result: expect.stringMatching(/stopped|failed/) });
        expect(yield* toolCallRows(control, "browser_act")).toHaveLength(1);
      }),
    );
  });
});
