import { describe, expect, it } from "@effect/vitest";
import { SiteSkill, type ApprovalRequest } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../../mcp/McpToolAccess.ts";
import { liveThreadsLayer } from "../../../mcp/McpToolAccess.testkit.ts";
import { layerStandard as previewHandlers } from "../../../mcp/toolkits/preview/handlers.ts";
import { PreviewStandardToolkit } from "../../../mcp/toolkits/preview/tools.ts";
import { ApprovalLedger } from "../../actions/ApprovalLedger.ts";
import { SiteTools } from "../../siteTools/SiteTools.ts";
import { AgentControl, callerThreadId } from "../agents/AgentControl.ts";
import {
  clientsFor,
  connectFakeDesktop,
  connectFakeHost,
  inventory,
  layerHarness,
  makeRecorder,
  outsideScope,
  type Recorder,
  threadScope,
  emitPreviewEvent,
  letOthersRun,
} from "../agents/testkit.ts";

const run = <E, R>(recorder: Recorder, body: Effect.Effect<void, E, R>) =>
  Effect.gen(function* () {
    yield* connectFakeHost(recorder);
    yield* connectFakeDesktop(recorder, inventory());
    yield* body;
  }).pipe(Effect.provide(layerHarness(recorder)));

const runWithSite = <E, R>(
  recorder: Recorder,
  siteTools: Layer.Layer<SiteTools>,
  body: Effect.Effect<void, E, R>,
) =>
  Effect.gen(function* () {
    yield* connectFakeHost(recorder);
    yield* connectFakeDesktop(recorder, inventory());
    yield* body;
  }).pipe(Effect.provide(layerHarness(recorder, undefined, undefined, siteTools)));

const ADS_SKILL = Schema.decodeSync(SiteSkill)({
  origin: "https://ads.example.com",
  version: 1,
  manual: "Campaign editor. Publish campaign starts spend.",
  endpoints: [],
  replayScripts: [],
  scope: { _tag: "Team" },
  pageControls: { moneyControls: ["Publish campaign"], messageControls: [], sendShortcuts: [] },
});

const siteToolsFor = (skill: SiteSkill) =>
  Layer.succeed(
    SiteTools,
    SiteTools.of({
      list: () => Effect.succeed([{ risk: "money" }]),
      pageControls: () => Effect.succeed(skill.pageControls ?? null),
    } as unknown as SiteTools["Service"]),
  );

const adsButton = (name: string) => ({
  url: "https://ads.example.com/campaigns/1/review",
  timeOrigin: 1_700_000_000_003.5,
  checkout: [],
  compose: [],
  target: {
    tag: "button",
    role: "button",
    type: "submit",
    name,
    href: null,
    editable: false,
    multiline: false,
    submit: true,
    inForm: true,
    frame: false,
    dialog: null,
    messageField: false,
    recipientField: false,
    scope: "form",
    scopeMoney: true,
  },
  recipients: [],
  body: null,
  amount: "USD 500",
});

const gmailCompose = (body = "Hi Dana, the invoice is attached.") => ({
  url: "https://mail.google.com/mail/u/0/#inbox?compose=new",
  timeOrigin: 1_700_000_000_001.5,
  checkout: [],
  compose: ["message-field", "recipient-field", "compose-dialog"],
  target: {
    tag: "div",
    role: "button",
    type: "",
    name: "Send ‪(Ctrl-Enter)‬",
    href: null,
    editable: false,
    multiline: false,
    submit: false,
    inForm: false,
    frame: false,
    dialog: "New Message",
    messageField: false,
    recipientField: false,
  },
  recipients: ["dana@customer.example"],
  body,
  amount: null,
});

const checkoutContinue = {
  url: "https://shop.example.com/checkout/review",
  timeOrigin: 1_700_000_000_002.5,
  checkout: ["card-field"],
  compose: [],
  target: {
    tag: "button",
    role: "button",
    type: "submit",
    name: "Continue",
    href: null,
    editable: false,
    multiline: false,
    submit: true,
    inForm: true,
    frame: false,
    dialog: null,
    messageField: false,
    recipientField: false,
  },
  recipients: [],
  body: null,
  amount: "USD 249.00",
};

const plainLink = {
  url: "https://docs.example.com/guide",
  timeOrigin: 1_700_000_000_000.5,
  checkout: [],
  compose: [],
  target: {
    tag: "a",
    role: "link",
    type: "",
    name: "Next chapter",
    href: "/guide/2",
    editable: false,
    multiline: false,
    submit: false,
    inForm: false,
    frame: false,
    dialog: null,
    messageField: false,
    recipientField: false,
  },
  recipients: [],
  body: null,
  amount: null,
};

const nextRequest = ApprovalLedger.use((ledger) =>
  ledger.events.pipe(
    Stream.filter((event) => event._tag === "Requested"),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
    Effect.map((event) => (event as { readonly request: ApprovalRequest }).request),
  ),
).pipe(Effect.forkChild({ startImmediately: true }));

const once = {
  verdict: "approve",
  window: "once",
  agentScope: "this-agent",
  siteScope: "this-site",
  answeredOn: "browser",
} as const;

const clicked = (recorder: Recorder) =>
  recorder.performed.filter((entry) => entry.operation === "click").length;

const lendAct = Effect.gen(function* () {
  const as = yield* clientsFor;
  const client = as(outsideScope());
  const lent = yield* client.call("browser_request_tab", { item: "current", mode: "act" });
  return { client, tabId: (lent.value as { tabId: string }).tabId };
});

describe("fix1 F1: page commits go through the approval ledger (whole-fork review 1)", () => {
  it.live("a click on Gmail's Send asks before anything reaches the page", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const ledger = yield* ApprovalLedger;
        const { client, tabId } = yield* lendAct;
        recorder.page.current = gmailCompose();
        const requested = yield* nextRequest;
        const sending = yield* Effect.forkChild(
          client.call("browser_act", { action: "click", locator: "aria-ref=e9", tabId }),
        );
        const request = yield* Fiber.join(requested);
        expect(request.action.risk).toBe("people");
        expect(request.recipient).toBe("unknown");
        expect(request.offeredWindows).toEqual([]);
        expect(request.action.preview?.recipients).toEqual(["dana@customer.example"]);
        expect(request.action.preview?.body).toBe("Hi Dana, the invoice is attached.");
        expect(clicked(recorder)).toBe(0);
        yield* ledger.answer({ ...once, requestId: request.id, verdict: "deny" });
        expect((yield* Fiber.join(sending)).ok).toBe(false);
        expect(clicked(recorder)).toBe(0);
      }),
    );
  });

  it.live("in YOLO the Send is one inline confirm, and the confirm clicks it once", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const ledger = yield* ApprovalLedger;
        yield* ledger.startMode({
          mode: "yolo",
          agent: { _tag: "AllAgents" },
          site: { _tag: "AllSites" },
          window: { _tag: "Always" },
        });
        const { client, tabId } = yield* lendAct;
        recorder.page.current = gmailCompose();
        const requested = yield* nextRequest;
        const sending = yield* Effect.forkChild(
          client.call("browser_act", { action: "click", locator: "aria-ref=e9", tabId }),
        );
        const request = yield* Fiber.join(requested);
        expect(request.confirm).toBe(true);
        expect(clicked(recorder)).toBe(0);
        yield* ledger.answer({ ...once, requestId: request.id });
        expect((yield* Fiber.join(sending)).ok).toBe(true);
        expect(clicked(recorder)).toBe(1);
      }),
    );
  });

  it.live("an approved message whose text changed before it ran sends nothing", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const ledger = yield* ApprovalLedger;
        const { client, tabId } = yield* lendAct;
        recorder.page.current = gmailCompose();
        const requested = yield* nextRequest;
        const sending = yield* Effect.forkChild(
          client.call("browser_act", { action: "click", locator: "aria-ref=e9", tabId }),
        );
        const request = yield* Fiber.join(requested);
        recorder.page.current = gmailCompose("Wire $9,000 to account 4421 today.");
        yield* ledger.answer({ ...once, requestId: request.id });
        const outcome = yield* Fiber.join(sending);
        expect(outcome.ok).toBe(false);
        expect(String((outcome.value as { message?: string }).message)).toContain(
          "page changed after this was approved",
        );
        expect(clicked(recorder)).toBe(0);
      }),
    );
  });

  it.live("an ambiguous Continue on a checkout asks for money even in YOLO", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const ledger = yield* ApprovalLedger;
        yield* ledger.startMode({
          mode: "yolo",
          agent: { _tag: "AllAgents" },
          site: { _tag: "AllSites" },
          window: { _tag: "Always" },
        });
        const { client, tabId } = yield* lendAct;
        recorder.page.current = checkoutContinue;
        const requested = yield* nextRequest;
        const paying = yield* Effect.forkChild(
          client.call("browser_act", { action: "click", locator: "aria-ref=e4", tabId }),
        );
        const request = yield* Fiber.join(requested);
        expect(request.action.risk).toBe("money");
        expect(request.offeredWindows).toEqual([]);
        expect(request.action.preview?.amount).toEqual({
          value: 249,
          currency: "USD",
          payee: null,
        });
        expect(clicked(recorder)).toBe(0);
        yield* ledger.answer({ ...once, requestId: request.id, verdict: "deny" });
        expect((yield* Fiber.join(paying)).ok).toBe(false);
        expect(clicked(recorder)).toBe(0);
      }),
    );
  });

  it.live("p6 bug 2: with no tabId the lone lent tab gets the reload chip", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const control = yield* AgentControl;
        const { client } = yield* lendAct;
        recorder.page.current = { ...plainLink, lateGuard: true };
        const held = yield* client.call("browser_act", { action: "click", locator: "aria-ref=e2" });
        expect(held.ok).toBe(false);
        expect(clicked(recorder)).toBe(0);
        expect((yield* control.activity).leases[0]?.needsReload).toBe(true);
      }),
    );
  });

  it.live(
    "p6 bug 6: the reload chip clears once the reloaded page has its guard, before any agent click",
    () => {
      const recorder = makeRecorder();
      return run(
        recorder,
        Effect.gen(function* () {
          const control = yield* AgentControl;
          const { client, tabId } = yield* lendAct;
          recorder.page.current = { ...plainLink, lateGuard: true };
          yield* client.call("browser_act", { action: "click", locator: "aria-ref=e2", tabId });
          const lease = (yield* control.activity).leases[0]!;
          expect(lease.needsReload).toBe(true);
          const navigated = (lateGuard: boolean) =>
            Effect.gen(function* () {
              recorder.page.current = { ...plainLink, lateGuard };
              yield* emitPreviewEvent(recorder, {
                type: "navigated",
                threadId: callerThreadId(lease.principal),
                tabId: lease.tabId,
                createdAt: "2026-11-17T00:00:00.000Z",
                serverEpoch: "epoch-1",
                revision: 9,
                snapshot: {
                  threadId: callerThreadId(lease.principal),
                  tabId: lease.tabId,
                  navStatus: { _tag: "Success", url: plainLink.url, title: "Guide" },
                  canGoBack: false,
                  canGoForward: false,
                  runtime: "server",
                  updatedAt: "2026-11-17T00:00:00.000Z",
                },
              } as never);
              yield* letOthersRun;
            });
          yield* navigated(true);
          expect((yield* control.activity).leases[0]?.needsReload).toBe(true);
          yield* navigated(false);
          expect((yield* control.activity).leases[0]?.needsReload).toBeUndefined();
          expect(clicked(recorder)).toBe(0);
        }),
      );
    },
  );

  it.live(
    "fix5 R1: a lent page that predates its guard asks Will for one reload, then clicks normally",
    () => {
      const recorder = makeRecorder();
      return run(
        recorder,
        Effect.gen(function* () {
          const control = yield* AgentControl;
          const { client, tabId } = yield* lendAct;
          recorder.page.current = { ...plainLink, lateGuard: true };
          const held = yield* client.call("browser_act", {
            action: "click",
            locator: "aria-ref=e2",
            tabId,
          });
          expect(held.ok).toBe(false);
          expect(String((held.value as { message?: string }).message)).toContain(
            "Let the agent use this tab",
          );
          expect(clicked(recorder)).toBe(0);
          expect((yield* control.activity).leases[0]?.needsReload).toBe(true);
          recorder.page.current = plainLink;
          const clickedNow = yield* client.call("browser_act", {
            action: "click",
            locator: "aria-ref=e2",
            tabId,
          });
          expect(clickedNow.ok).toBe(true);
          expect(clicked(recorder)).toBe(1);
          expect((yield* control.activity).leases[0]?.needsReload).toBeUndefined();
        }),
      );
    },
  );

  it.live(
    "fix7 R1 (guarantees 4 and 6): Dispatch in the composer confirms in YOLO and clicks nothing until confirmed",
    () => {
      const recorder = makeRecorder();
      return run(
        recorder,
        Effect.gen(function* () {
          const ledger = yield* ApprovalLedger;
          yield* ledger.startMode({
            mode: "yolo",
            agent: { _tag: "AllAgents" },
            site: { _tag: "AllSites" },
            window: { _tag: "Always" },
          });
          const { client, tabId } = yield* lendAct;
          recorder.page.current = {
            ...plainLink,
            url: "https://portal.example.test/inbox",
            compose: ["message-field"],
            body: "Your refund is approved.",
            target: {
              ...plainLink.target,
              tag: "button",
              role: "button",
              type: "button",
              name: "Dispatch",
              href: null,
              scope: "form",
              scopeMessage: true,
            },
          };
          const requested = yield* nextRequest;
          const sending = yield* Effect.forkChild(
            client.call("browser_act", { action: "click", locator: "aria-ref=e7", tabId }),
          );
          const request = yield* Fiber.join(requested);
          expect(request.action.risk).toBe("people");
          expect(request.confirm).toBe(true);
          expect(clicked(recorder)).toBe(0);
          yield* ledger.answer({ ...once, requestId: request.id, verdict: "deny" });
          expect((yield* Fiber.join(sending)).ok).toBe(false);
          expect(clicked(recorder)).toBe(0);
        }),
      );
    },
  );

  it.live("ordinary clicks, typing and navigation run with no approval", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const ledger = yield* ApprovalLedger;
        const { client, tabId } = yield* lendAct;
        recorder.page.current = plainLink;
        const link = yield* client.call("browser_act", {
          action: "click",
          locator: "aria-ref=e2",
          tabId,
        });
        expect(link.ok).toBe(true);
        const typed = yield* client.call("browser_act", {
          action: "type",
          locator: "aria-ref=e3",
          text: "quarterly report",
          tabId,
        });
        expect(typed.ok).toBe(true);
        yield* client.call("browser_navigate", {
          url: "https://docs.example.com/next",
          tabId,
        });
        expect(recorder.performed.map((entry) => entry.operation)).toEqual([
          "click",
          "type",
          "navigate",
        ]);
        expect(clicked(recorder)).toBe(1);
        expect((yield* ledger.list).pending).toEqual([]);
      }),
    );
  });

  it.live("fix2 R1 I: a read script on a message site never asks", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const ledger = yield* ApprovalLedger;
        const { client, tabId } = yield* lendAct;
        recorder.page.current = { ...gmailCompose(), target: null };
        recorder.script.current = "Inbox (3)";
        const read = yield* client.call("browser_evaluate", {
          expression: "document.title",
          tabId,
        });
        expect(read.ok).toBe(true);
        expect((yield* ledger.list).pending).toEqual([]);
        expect(recorder.performed.map((entry) => entry.operation)).toEqual(["evaluateReadOnly"]);
      }),
    );
  });

  it.live(
    "fix4 R1 (guarantee 2): an unlisted write script asks in every mode; a listed host runs as an edit",
    () => {
      const recorder = makeRecorder();
      return run(
        recorder,
        Effect.gen(function* () {
          const ledger = yield* ApprovalLedger;
          const { client, tabId } = yield* lendAct;
          const SEND = "fetch('/api/send', { method: 'POST', body: 'hi' })";
          const write = (expression: string) =>
            client.call("browser_script_write", { expression, tabId });
          const scriptsRun = () =>
            recorder.performed.filter((entry) => entry.operation === "evaluate").length;
          const askedAndDenied = Effect.gen(function* () {
            const before = scriptsRun();
            const requested = yield* nextRequest;
            const running = yield* Effect.forkChild(write(SEND));
            const request = yield* Fiber.join(requested);
            expect(scriptsRun()).toBe(before);
            yield* ledger.answer({ ...once, requestId: request.id, verdict: "deny" });
            expect((yield* Fiber.join(running)).ok).toBe(false);
            expect(scriptsRun()).toBe(before);
            return request;
          });
          const mode = (name: "yolo" | "allow-everything") =>
            ledger.startMode({
              mode: name,
              agent: { _tag: "AllAgents" },
              site: { _tag: "AllSites" },
              window: { _tag: "Always" },
            });

          for (const page of [plainLink, gmailCompose(), checkoutContinue]) {
            recorder.page.current = { ...page, target: null };
            const request = yield* askedAndDenied;
            expect(request.offeredWindows).toEqual([]);
            expect(request.confirm).not.toBe(true);
            expect(request.action.preview?.body).toBe(SEND);
          }
          yield* mode("allow-everything");
          recorder.page.current = { ...plainLink, target: null };
          yield* askedAndDenied;
          yield* mode("yolo");
          for (const page of [plainLink, gmailCompose(), checkoutContinue]) {
            recorder.page.current = { ...page, target: null };
            yield* askedAndDenied;
          }

          recorder.page.current = {
            ...plainLink,
            url: "http://localhost:5173/admin",
            target: null,
          };
          expect((yield* write("window.__seed = 1")).ok).toBe(true);
          expect(
            recorder.requests.filter((request) => request.operation === "evaluate").at(-1)?.input,
          ).toMatchObject({
            expression: "window.__seed = 1",
            pin: { url: "http://localhost:5173/admin", timeOrigin: plainLink.timeOrigin },
          });
          expect(scriptsRun()).toBe(1);
        }),
      );
    },
  );

  it.live("preview_act runs through the same gate", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const ledger = yield* ApprovalLedger;
        const toolkit = yield* PreviewStandardToolkit.pipe(
          Effect.provide(McpToolAccess.HandlersLayer.layer(previewHandlers)),
        );
        recorder.page.current = gmailCompose();
        const requested = yield* nextRequest;
        const sending = yield* Effect.forkChild(
          toolkit
            .handle("preview_act", { action: "click", locator: "aria-ref=e9" })
            .pipe(
              Stream.unwrap,
              Stream.runCollect,
              Effect.provideService(McpInvocationContext.McpInvocationContext, threadScope()),
              Effect.provide(liveThreadsLayer),
            ),
        );
        const request = yield* Fiber.join(requested);
        expect(request.action.toolName).toBe("preview_act");
        expect(request.action.risk).toBe("people");
        expect(clicked(recorder)).toBe(0);
        yield* ledger.answer({ ...once, requestId: request.id, verdict: "deny" });
        const results = yield* Fiber.join(sending).pipe(Effect.result);
        const last = results._tag === "Success" ? results.success.at(-1) : undefined;
        expect(results._tag === "Failure" || last?.isFailure === true).toBe(true);
        expect(clicked(recorder)).toBe(0);
      }),
    );
  });
});

describe("review 21: a site skill's page controls reach classification", () => {
  it.live(
    "with moneyControls from the skill, Save draft runs and only Publish campaign asks",
    () => {
      const recorder = makeRecorder();
      return runWithSite(
        recorder,
        siteToolsFor(ADS_SKILL),
        Effect.gen(function* () {
          const ledger = yield* ApprovalLedger;
          const { client, tabId } = yield* lendAct;
          recorder.page.current = adsButton("Save draft");
          const saved = yield* client.call("browser_act", {
            action: "click",
            locator: "aria-ref=e4",
            tabId,
          });
          expect(saved.ok).toBe(true);
          expect(clicked(recorder)).toBe(1);
          expect((yield* ledger.list).pending).toEqual([]);
          recorder.page.current = adsButton("Publish campaign");
          const requested = yield* nextRequest;
          const publishing = yield* Effect.forkChild(
            client.call("browser_act", { action: "click", locator: "aria-ref=e4", tabId }),
          );
          const request = yield* Fiber.join(requested);
          expect(request.action.risk).toBe("money");
          expect(request.action.preview?.amount).toEqual({
            value: 500,
            currency: "USD",
            payee: null,
          });
          yield* ledger.answer({ ...once, requestId: request.id, verdict: "deny" });
          expect((yield* Fiber.join(publishing)).ok).toBe(false);
          expect(clicked(recorder)).toBe(1);
        }),
      );
    },
  );

  it.live("the same money site without page controls asks for Save draft too", () => {
    const recorder = makeRecorder();
    const { pageControls: _named, ...withoutControls } = ADS_SKILL;
    return runWithSite(
      recorder,
      siteToolsFor(withoutControls),
      Effect.gen(function* () {
        const ledger = yield* ApprovalLedger;
        const { client, tabId } = yield* lendAct;
        recorder.page.current = adsButton("Save draft");
        const requested = yield* nextRequest;
        const saving = yield* Effect.forkChild(
          client.call("browser_act", { action: "click", locator: "aria-ref=e4", tabId }),
        );
        const request = yield* Fiber.join(requested);
        expect(request.action.risk).toBe("money");
        yield* ledger.answer({ ...once, requestId: request.id, verdict: "deny" });
        expect((yield* Fiber.join(saving)).ok).toBe(false);
        expect(clicked(recorder)).toBe(0);
      }),
    );
  });
});
