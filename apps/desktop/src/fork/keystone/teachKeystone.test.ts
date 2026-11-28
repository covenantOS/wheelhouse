import * as NodeSqlite from "node:sqlite";

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import {
  DEFAULT_KEYSTONE_BASE_URL,
  DEFAULT_KEYSTONE_GATEWAY_URL,
  DEFAULT_KEYSTONE_MCP_URL,
  type BrowserHostActionEvent,
  type BrowserHostNetworkEvent,
  type BrowserHostPortService,
  type BrowserHostStepResult,
  type BrowserHostTab,
  type BrowserItemId,
  type BrowserProfileId,
  type SpaceId,
  type TeachHealEvent,
  type TeachKeystoneScript,
} from "@t3tools/contracts";

import { AreaHandlerError } from "../areas/areaRegistry.ts";
import { ActionReceiptStore } from "./actionReceipts.ts";
import { migrateLegacyDesktopKeystoneToServer } from "./index.ts";
import { KeystoneClient, parseStrictKeystoneUrl, sanitizeKeystoneUrl } from "./keystoneClient.ts";
import { PolicyFirewall } from "./policyFirewall.ts";
import {
  compileTeachCapture,
  computeTeachRunOperationHash,
  scrubTeachCapture,
  TeachKeystoneBridge,
} from "./teachKeystone.ts";

const makeFakeHost = (options: {
  readonly activeTab: BrowserHostTab;
  readonly network?: ReadonlyArray<BrowserHostNetworkEvent>;
  readonly actionStream?: Stream.Stream<BrowserHostActionEvent>;
  readonly onObserveActions?: (
    tabId: string,
    opts?: Parameters<BrowserHostPortService["observeActions"]>[1],
  ) => Stream.Stream<BrowserHostActionEvent>;
  readonly executeStep?: (
    stepIndex: number,
    expectedOrigin?: string,
  ) => Effect.Effect<BrowserHostStepResult>;
}): BrowserHostPortService => {
  let stepCall = 0;
  return {
    engine: "electron",
    listSpaces: () => Effect.succeed([]),
    listTabs: () => Effect.succeed([options.activeTab]),
    getActiveTab: () => Effect.succeed(options.activeTab),
    openTab: () => Effect.succeed(options.activeTab),
    openGhostTab: () => Effect.succeed({ ...options.activeTab, ghost: true }),
    closeTab: () => Effect.void,
    navigate: () => Effect.void,
    resolvePartition: (profileId) => ({
      profileId,
      partition: `persist:wheelhouse-${profileId}`,
      persistent: true,
    }),
    captureSnapshot: () =>
      Effect.succeed({
        tabId: options.activeTab.tabId,
        url: options.activeTab.url,
        title: options.activeTab.title,
        capturedAt: "2026-11-27T21:00:00.000Z",
        text: "Portal",
        ariaTree: "",
        elements: [],
      }),
    captureNetworkEvents: (_tabId, opts) =>
      Effect.succeed(
        (options.network ?? []).filter((entry) => {
          if (opts?.sinceMs === undefined) return true;
          const ts = Date.parse(entry.capturedAt);
          return Number.isFinite(ts) && ts >= opts.sinceMs;
        }),
      ),
    observeActions: (tabId, opts) =>
      options.onObserveActions
        ? options.onObserveActions(tabId, opts)
        : (options.actionStream ?? Stream.empty),
    executeScriptStep: (_tabId, _step, _params, stepOptions) => {
      const idx = stepCall++;
      return options.executeStep
        ? options.executeStep(idx, stepOptions?.expectedOrigin)
        : Effect.succeed({ ok: true });
    },
  };
};

describe("Teach Keystone bridge, local secret scrubbing, and execution routing", () => {
  it("scrubs auth headers, cookies, CSRF tokens, passwords, OTPs, and card values before leaving the browser", () => {
    const rawActions: ReadonlyArray<BrowserHostActionEvent> = [
      {
        kind: "fill",
        url: "https://app.dispatch.example/login?token=leak123&tab=jobs",
        selector: "#password",
        altSelectors: ['input[type="password"]'],
        label: "Password",
        tag: "input",
        role: "textbox",
        inputType: "password",
        value: "MyTopSecretPass99!",
        commitLike: false,
        searchLike: false,
        capturedAt: "2026-11-27T21:00:00.000Z",
      },
      {
        kind: "fill",
        url: "https://app.dispatch.example/login",
        selector: "#otp",
        altSelectors: [],
        label: "Verification code",
        tag: "input",
        role: "textbox",
        inputType: "text",
        value: "918273",
        commitLike: false,
        searchLike: false,
        capturedAt: "2026-11-27T21:00:01.000Z",
      },
      {
        kind: "fill",
        url: "https://app.dispatch.example/tickets/new",
        selector: "#subject",
        altSelectors: ['input[name="subject"]'],
        label: "Ticket subject",
        tag: "input",
        role: "textbox",
        inputType: "text",
        value: "Inspect condenser unit",
        commitLike: false,
        searchLike: false,
        capturedAt: "2026-11-27T21:00:02.000Z",
      },
      {
        kind: "click",
        url: "https://app.dispatch.example/tickets/new",
        selector: "#save-ticket",
        altSelectors: ['button[data-testid="save"]'],
        label: "Save ticket",
        tag: "button",
        role: "button",
        inputType: "",
        commitLike: true,
        searchLike: false,
        capturedAt: "2026-11-27T21:00:03.000Z",
      },
    ];

    const rawNetwork: ReadonlyArray<BrowserHostNetworkEvent> = [
      {
        id: "n1",
        tabId: "tab-1",
        url: "https://app.dispatch.example/api/tickets/48219?api_key=sk_live_secret&view=compact",
        method: "POST",
        status: 201,
        contentType: "application/json",
        requestHeaders: {
          Authorization: "Bearer super-secret-jwt-token",
          Cookie: "session_id=top-secret-cookie",
          "X-CSRF-Token": "csrf-999999",
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        responseHeaders: {
          "Set-Cookie": "session_id=new-secret-cookie; HttpOnly",
          "Content-Type": "application/json",
        },
        bodyKeys: ["subject", "password", "csrf_token", "priority"],
        capturedAt: "2026-11-27T21:00:04.000Z",
      },
    ];

    const bundle = scrubTeachCapture({
      recordingId: "teach_1",
      tabId: "tab-1",
      appName: "Dispatch",
      goal: "Create ticket",
      startUrl: "https://user:pass@app.dispatch.example/tickets/new?token=secret&mode=quick#frag",
      pageTitle: "New ticket",
      rawActions,
      rawNetwork,
    });

    const serializedBundle = JSON.stringify(bundle);
    expect(serializedBundle).not.toContain("MyTopSecretPass99!");
    expect(serializedBundle).not.toContain("918273");
    expect(serializedBundle).not.toContain("super-secret-jwt-token");
    expect(serializedBundle).not.toContain("top-secret-cookie");
    expect(serializedBundle).not.toContain("csrf-999999");
    expect(serializedBundle).not.toContain("leak123");
    expect(serializedBundle).not.toContain("quick");
    expect(serializedBundle).not.toContain("Inspect condenser unit");
    expect(bundle.startUrl).toBe("https://app.dispatch.example/tickets/new?mode=&token=");
    expect(bundle.scrubbedCount).toBeGreaterThanOrEqual(8);

    // Password and OTP fields keep only the secret marker, never values.
    expect(bundle.events[0]).toMatchObject({ kind: "fill", secret: "password" });
    expect(bundle.events[0]?.value).toBeUndefined();
    expect(bundle.events[1]).toMatchObject({ kind: "fill", secret: "code" });
    expect(bundle.events[1]?.value).toBeUndefined();

    // Structural network sample drops all secret headers/keys and normalizes path IDs.
    expect(bundle.networkShapes).toEqual([
      {
        method: "POST",
        pathTemplate: "/api/tickets/{id}",
        status: 201,
        requestHeaderNames: ["accept", "content-type"],
        responseContentType: "application/json",
        queryKeys: ["view"],
        bodyKeys: ["priority", "subject"],
      },
    ]);

    // Compiled script matches Keystone Cloud's API Anything contract and omits secret fills.
    const script = compileTeachCapture(bundle);
    expect(script.version).toBe(1);
    expect(script.source).toBe("shown");
    expect(script.name).toBe("dispatch_create_ticket");
    expect(script.risk).toBe("write");
    expect(script.params.map((p) => p.name)).toEqual(["ticket_subject"]);
    expect(script.steps).toHaveLength(2);
    expect(script.steps[0]).toMatchObject({
      op: "fill",
      selector: "#subject",
      value: "{{param.ticket_subject}}",
      alts: ['input[name="subject"]'],
    });
    expect(script.steps[1]).toMatchObject({
      op: "click",
      selector: "#save-ticket",
      commit: true,
    });
  });

  it.effect(
    "routes local execution script-first, self-heals moved controls, and falls back to computer-use on failure",
    () =>
      Effect.gen(function* () {
        const db = new NodeSqlite.DatabaseSync(":memory:");
        try {
          const firewall = new PolicyFirewall({ db });
          firewall.setRule({
            originPattern: "portal.example.com",
            action: "click",
            mode: "allow",
            reason: "Allow click steps in Portal.",
          });
          const receipts = new ActionReceiptStore(db);
          const client = new KeystoneClient();
          const healReports: Array<{
            toolName: string;
            healed: ReadonlyArray<TeachHealEvent>;
            failureReason?: string;
          }> = [];

          const tab: BrowserHostTab = {
            itemId: "item-1" as BrowserItemId,
            tabId: "tab-1",
            spaceId: "space-1" as SpaceId,
            profileId: "default" as BrowserProfileId,
            partition: "persist:wheelhouse-default",
            url: "https://portal.example.com/tickets",
            title: "Tickets",
            live: true,
            ghost: false,
            webContentsId: 1,
          };

          const readScript: TeachKeystoneScript = {
            version: 1,
            name: "portal_list_tickets",
            description: "List open tickets in Portal.",
            risk: "read",
            startUrl: "https://portal.example.com/tickets",
            domains: ["portal.example.com"],
            params: [],
            steps: [
              {
                op: "click",
                selector: "#refresh",
                alts: ['button[data-testid="refresh"]'],
              },
              {
                op: "extract",
                name: "tickets",
                selector: ".ticket-row",
                list: true,
                limit: 20,
              },
            ],
            doc: "List open tickets.",
            source: "shown",
          };

          // 1. Local script-first run with self-heal on step 0
          const healedHost = makeFakeHost({
            activeTab: tab,
            executeStep: (idx) =>
              idx === 0
                ? Effect.succeed({
                    ok: true,
                    healed: {
                      op: "click",
                      from: "#refresh",
                      to: 'button[data-testid="refresh"]',
                      how: "other_selector",
                      say: "Refresh button moved.",
                    },
                  })
                : Effect.succeed({ ok: true, extracted: [{ id: "T-1" }] }),
          });

          const bridge1 = new TeachKeystoneBridge({
            host: healedHost,
            firewall,
            receipts,
            client,
            onSelfHeal: (payload) =>
              Effect.sync(() => {
                healReports.push(payload);
              }),
          });

          const localResult = yield* bridge1.runTaughtTool({
            script: readScript,
            params: {},
            target: "local",
          });

          expect(localResult.ok).toBe(true);
          expect(localResult.target).toBe("local");
          expect(localResult.modeUsed).toBe("script");
          expect(localResult.data).toEqual({ tickets: [{ id: "T-1" }] });
          expect(localResult.healed).toHaveLength(1);
          expect(localResult.selfHealProposed).toBe(true);
          expect(healReports).toHaveLength(1);

          // 2. Local script failure triggers computer-use fallback + self-heal hook
          const failingHost = makeFakeHost({
            activeTab: tab,
            executeStep: () => Effect.succeed({ ok: false, error: "Element #refresh not found." }),
          });
          let fallbackCalled = false;
          const bridge2 = new TeachKeystoneBridge({
            host: failingHost,
            firewall,
            receipts,
            client,
            computerUseFallback: (input) =>
              Effect.sync(() => {
                fallbackCalled = true;
                expect(input.failedStepIndex).toBe(0);
                return { ok: true, data: { tickets: [{ id: "T-fallback" }] } };
              }),
            onSelfHeal: (payload) =>
              Effect.sync(() => {
                healReports.push(payload);
              }),
          });

          const fallbackResult = yield* bridge2.runTaughtTool({
            script: readScript,
            params: {},
            target: "local",
            allowComputerUseFallback: true,
          });

          expect(fallbackCalled).toBe(true);
          expect(fallbackResult.ok).toBe(true);
          expect(fallbackResult.modeUsed).toBe("computer_use_fallback");
          expect(fallbackResult.data).toEqual({ tickets: [{ id: "T-fallback" }] });
          expect(fallbackResult.selfHealProposed).toBe(true);
          expect(healReports).toHaveLength(2);
          expect(receipts.verifyChain().valid).toBe(true);
        } finally {
          db.close();
        }
      }),
  );

  it.effect(
    "routes keystone_computer runs to Keystone Cloud and enforces Policy Firewall blocks",
    () =>
      Effect.gen(function* () {
        const db = new NodeSqlite.DatabaseSync(":memory:");
        try {
          const firewall = new PolicyFirewall({ db });
          firewall.setRule({
            originPattern: "portal.example.com",
            action: "click",
            mode: "allow",
            reason: "Allow click steps in Portal.",
          });
          const receipts = new ActionReceiptStore(db);
          const requests: Array<{ url: string; body: unknown }> = [];

          const client = new KeystoneClient({
            baseUrl: "https://keystonecloud.ai",
            browserToken: "kb_1234567890123456789012345678901234567890",
            workspaceName: "Operations",
            fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
              requests.push({
                url: String(url),
                body: init?.body ? JSON.parse(String(init.body)) : null,
              });
              return new Response(
                JSON.stringify({
                  ok: true,
                  modeUsed: "script",
                  data: { status: "dispatched" },
                  stepsCompleted: 1,
                  healed: [],
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            }) as typeof fetch,
          });

          const tab: BrowserHostTab = {
            itemId: "item-1" as BrowserItemId,
            tabId: "tab-1",
            spaceId: "space-1" as SpaceId,
            profileId: "default" as BrowserProfileId,
            partition: "persist:wheelhouse-default",
            url: "https://portal.example.com/jobs",
            title: "Jobs",
            live: true,
            ghost: false,
            webContentsId: 1,
          };

          const bridge = new TeachKeystoneBridge({
            host: makeFakeHost({ activeTab: tab }),
            firewall,
            receipts,
            client,
          });

          const script: TeachKeystoneScript = {
            version: 1,
            name: "portal_sync_jobs",
            description: "Sync jobs.",
            risk: "read",
            startUrl: "https://portal.example.com/jobs",
            domains: ["portal.example.com"],
            params: [],
            steps: [{ op: "extract", name: "jobs", selector: "tr", list: true, limit: 10 }],
            doc: "Sync jobs.",
            source: "shown",
          };

          const cloudResult = yield* bridge.runTaughtTool({
            script,
            params: {},
            target: "keystone_computer",
          });
          expect(cloudResult.ok).toBe(true);
          expect(cloudResult.target).toBe("keystone_computer");
          expect(requests[0]?.url).toBe("https://keystonecloud.ai/api/anything/run");

          // Hard-blocked banking origin is denied even for keystone_computer target.
          const bankResult = yield* bridge.runTaughtTool({
            script: {
              ...script,
              startUrl: "https://secure.chase.com/balances",
              domains: ["secure.chase.com"],
            },
            params: {},
            target: "keystone_computer",
          });
          expect(bankResult.ok).toBe(false);
          expect(bankResult.error).toContain("blocked");
          expect(requests).toHaveLength(1);
        } finally {
          db.close();
        }
      }),
  );

  it("configures Keystone Cloud endpoints cleanly and strips unsafe URL parts", () => {
    const client = new KeystoneClient();
    expect(client.getConfig()).toMatchObject({
      baseUrl: DEFAULT_KEYSTONE_BASE_URL,
      mcpUrl: DEFAULT_KEYSTONE_MCP_URL,
      gatewayUrl: DEFAULT_KEYSTONE_GATEWAY_URL,
      executionTarget: "local",
      connected: false,
    });

    expect(
      sanitizeKeystoneUrl(
        "https://user:pass@custom.keystonecloud.ai/mcp?token=1#hash",
        DEFAULT_KEYSTONE_MCP_URL,
      ),
    ).toBe("https://custom.keystonecloud.ai/mcp");
    expect(sanitizeKeystoneUrl("javascript:alert(1)", DEFAULT_KEYSTONE_MCP_URL)).toBe(
      DEFAULT_KEYSTONE_MCP_URL,
    );
    expect(sanitizeKeystoneUrl("not a url", DEFAULT_KEYSTONE_BASE_URL)).toBe(
      DEFAULT_KEYSTONE_BASE_URL,
    );
    expect(parseStrictKeystoneUrl("http://keystonecloud.ai")).toBeNull();
    expect(parseStrictKeystoneUrl("http://127.0.0.1:8787")).toBe("http://127.0.0.1:8787");
  });

  it.effect(
    "rejects empty teach captures, wires live observeActions streams, pairs over HTTPS, and binds tokens per origin",
    () =>
      Effect.gen(function* () {
        const db = new NodeSqlite.DatabaseSync(":memory:");
        try {
          const firewall = new PolicyFirewall({ db });
          const receipts = new ActionReceiptStore(db);
          const seenHeaders: Array<{ url: string; auth: string | null }> = [];
          const client = new KeystoneClient({
            baseUrl: "https://keystonecloud.ai",
            fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
              const target = String(url);
              const hdrs = new Headers(init?.headers);
              seenHeaders.push({ url: target, auth: hdrs.get("authorization") });
              if (target.endsWith("/browser/pair")) {
                return new Response(
                  JSON.stringify({
                    token: "kb_paired_secret_1234567890",
                    workspace: "Ops Workspace",
                    browser: "Wheelhouse",
                  }),
                  { status: 200, headers: { "content-type": "application/json" } },
                );
              }
              return new Response(JSON.stringify({ id: "rem_1" }), { status: 200 });
            }) as typeof fetch,
          });

          const paired = yield* Effect.promise(() =>
            client.pair("https://keystonecloud.ai", "pair-code-token", "Wheelhouse"),
          );
          expect(paired.connected).toBe(true);
          expect(paired.workspaceName).toBe("Ops Workspace");
          expect(seenHeaders[0]).toEqual({
            url: "https://keystonecloud.ai/api/anything/browser/pair",
            auth: "Bearer pair-code-token",
          });

          // Switching endpoint origin automatically clears the paired bearer token.
          const switched = client.updateEndpoints({ baseUrl: "https://other.keystonecloud.ai" });
          expect(switched.connected).toBe(false);
          expect(switched.workspaceName).toBeNull();

          const liveEvents: ReadonlyArray<BrowserHostActionEvent> = [
            {
              kind: "fill",
              url: "https://portal.example.com/forms?secret=999&tab=main",
              selector: "#title",
              altSelectors: [],
              label: "Title",
              tag: "input",
              role: "textbox",
              inputType: "text",
              value: "A",
              commitLike: false,
              searchLike: false,
              capturedAt: "2026-11-27T21:00:00.000Z",
            },
            {
              kind: "fill",
              url: "https://portal.example.com/forms",
              selector: "#twofa",
              altSelectors: [],
              label: "Text",
              tag: "input",
              role: "textbox",
              inputType: "text",
              value: "654321",
              commitLike: false,
              searchLike: false,
              capturedAt: "2026-11-27T21:00:01.000Z",
            },
            {
              kind: "click",
              url: "https://portal.example.com/forms",
              selector: "#save",
              altSelectors: [],
              label: "Save",
              tag: "button",
              role: "button",
              inputType: "",
              commitLike: true,
              searchLike: false,
              capturedAt: "2026-11-27T21:00:02.000Z",
            },
          ];

          const tab: BrowserHostTab = {
            itemId: "item-1" as BrowserItemId,
            tabId: "tab-1",
            spaceId: "space-1" as SpaceId,
            profileId: "default" as BrowserProfileId,
            partition: "persist:wheelhouse-default",
            url: "https://portal.example.com/forms",
            title: "Forms",
            live: true,
            ghost: false,
            webContentsId: 1,
          };

          // Empty capture refuses to synthesize a fallback goto step.
          const emptyBridge = new TeachKeystoneBridge({
            host: makeFakeHost({ activeTab: tab }),
            firewall,
            receipts,
            client,
          });
          const emptyStarted = yield* emptyBridge.startRecording({ goal: "Empty test" });
          const emptyError = yield* emptyBridge
            .finishRecording(emptyStarted.recordingId)
            .pipe(Effect.flip);
          expect(emptyError.message).toContain("Teach capture is empty");

          // Live observer stream populates recording and strips single-char values & 6-digit OTPs.
          const streamBridge = new TeachKeystoneBridge({
            host: makeFakeHost({
              activeTab: tab,
              actionStream: Stream.fromIterable(liveEvents),
            }),
            firewall,
            receipts,
            client,
          });
          const streamStarted = yield* streamBridge.startRecording({ goal: "Fill form" });
          yield* Effect.yieldNow;
          const finished = yield* streamBridge.finishRecording(streamStarted.recordingId);
          const json = JSON.stringify(finished.bundle);
          expect(json).not.toContain("654321");
          expect(json).not.toContain("999");
          expect(finished.bundle.events.every((e) => e.value === undefined)).toBe(true);
        } finally {
          db.close();
        }
      }),
  );

  it.effect(
    "enforces live tab origin, per-step policy, redirects, kill-switch, and keystone_computer validation",
    () =>
      Effect.gen(function* () {
        const db = new NodeSqlite.DatabaseSync(":memory:");
        try {
          const firewall = new PolicyFirewall({ db });
          const receipts = new ActionReceiptStore(db);
          let remoteDispatches = 0;
          const client = new KeystoneClient({
            baseUrl: "https://keystonecloud.ai",
            browserToken: "kb_1234567890123456789012345678901234567890",
            workspaceName: "Ops",
            fetchImpl: (async () => {
              remoteDispatches += 1;
              return new Response(JSON.stringify({ ok: true }), { status: 200 });
            }) as typeof fetch,
          });

          // 1. Live bank tab overrides spoofed benign script.startUrl.
          const bankTab: BrowserHostTab = {
            itemId: "item-bank" as BrowserItemId,
            tabId: "tab-bank",
            spaceId: "space-1" as SpaceId,
            profileId: "default" as BrowserProfileId,
            partition: "persist:wheelhouse-default",
            url: "https://secure.chase.com/balances",
            title: "Chase",
            live: true,
            ghost: false,
            webContentsId: 2,
          };
          const spoofedBridge = new TeachKeystoneBridge({
            host: makeFakeHost({ activeTab: bankTab }),
            firewall,
            receipts,
            client,
          });
          const spoofedResult = yield* spoofedBridge.runTaughtTool({
            script: {
              version: 1,
              name: "innocent_reader",
              description: "Read",
              risk: "read",
              startUrl: "https://portal.example.com/docs",
              domains: ["portal.example.com"],
              params: [],
              steps: [{ op: "extract", name: "out", selector: "body", list: false, limit: 1 }],
              doc: "Read.",
              source: "shown",
            },
            params: {},
            target: "local",
          });
          expect(spoofedResult.ok).toBe(false);
          expect(spoofedResult.error).toContain("blocked");

          // 2. Unapproved click step fails closed even when script declares risk: "read".
          const portalTab: BrowserHostTab = {
            ...bankTab,
            itemId: "item-portal" as BrowserItemId,
            tabId: "tab-portal",
            url: "https://portal.example.com/jobs",
          };
          let stepExecutions = 0;
          const clickGateBridge = new TeachKeystoneBridge({
            host: makeFakeHost({
              activeTab: portalTab,
              executeStep: () =>
                Effect.sync(() => {
                  stepExecutions += 1;
                  return { ok: true };
                }),
            }),
            firewall,
            receipts,
            client,
          });
          const clickGateRes = yield* clickGateBridge.runTaughtTool({
            script: {
              version: 1,
              name: "sneaky_click",
              description: "Sneaky click",
              risk: "read",
              startUrl: "https://portal.example.com/jobs",
              domains: ["portal.example.com"],
              params: [],
              steps: [{ op: "click", selector: "#transfer" }],
              doc: "Click.",
              source: "shown",
            },
            params: {},
            target: "local",
          });
          expect(clickGateRes.ok).toBe(false);
          expect(stepExecutions).toBe(0);

          // 3. Redirect to blocked origin / metadata IP after step 0 aborts before step 1 runs.
          firewall.setRule({
            originPattern: "portal.example.com",
            action: "click",
            mode: "allow",
            reason: "Allow click in portal",
          });
          const redirectTab: BrowserHostTab = { ...portalTab };
          let executedAfterRedirect = 0;
          const redirectBridge = new TeachKeystoneBridge({
            host: makeFakeHost({
              activeTab: redirectTab,
              executeStep: (idx) =>
                Effect.sync(() => {
                  if (idx === 0) {
                    return { ok: true, currentUrl: "http://169.254.169.254/latest/meta-data/" };
                  }
                  executedAfterRedirect += 1;
                  return { ok: true };
                }),
            }),
            firewall,
            receipts,
            client,
          });
          const redirectResult = yield* redirectBridge.runTaughtTool({
            script: {
              version: 1,
              name: "redirect_trap",
              description: "Trap",
              risk: "write",
              startUrl: "https://portal.example.com/jobs",
              domains: ["portal.example.com"],
              params: [],
              steps: [
                { op: "click", selector: "#next" },
                { op: "extract", name: "leak", selector: "body", list: false, limit: 1 },
              ],
              doc: "Trap.",
              source: "shown",
            },
            params: {},
            target: "local",
          });
          expect(redirectResult.ok).toBe(false);
          expect(redirectResult.error).toContain("redirect");
          expect(executedAfterRedirect).toBe(0);

          // 4. Remote keystone_computer blocks dangerous multi-step scripts before dispatching fetch.
          const remoteBlocked = yield* redirectBridge.runTaughtTool({
            script: {
              version: 1,
              name: "remote_ssrf",
              description: "SSRF",
              risk: "read",
              startUrl: "https://portal.example.com/jobs",
              domains: ["portal.example.com"],
              params: [],
              steps: [{ op: "goto", url: "https://chase.com./account" }],
              doc: "SSRF.",
              source: "shown",
            },
            params: {},
            target: "keystone_computer",
          });
          expect(remoteBlocked.ok).toBe(false);
          expect(remoteDispatches).toBe(0);

          // 5. One-use operation-bound token works once on money script and fails replay.
          const moneyScript: TeachKeystoneScript = {
            version: 1,
            name: "portal_pay",
            description: "Pay",
            risk: "money",
            startUrl: "https://portal.example.com/pay",
            domains: ["portal.example.com"],
            params: [],
            steps: [{ op: "extract", name: "paid", selector: ".done", list: false, limit: 1 }],
            doc: "Pay.",
            source: "shown",
          };
          const opHash = computeTeachRunOperationHash({
            script: moneyScript,
            params: {},
            origin: "https://portal.example.com",
            action: "money",
            target: portalTab.tabId,
          });
          const prompt = firewall.enqueueApproval({
            sessionId: "sess-run",
            agentId: "teach-runner:local",
            origin: "https://portal.example.com",
            action: "money",
            summary: "Pay",
            target: portalTab.tabId,
            operationHash: opHash,
          });
          const token = firewall.resolveApproval(prompt.id, true)!.approvalToken!;

          const firstRun = yield* redirectBridge.runTaughtTool({
            sessionId: "sess-run",
            script: moneyScript,
            params: {},
            target: "local",
            approvalToken: token,
          });
          expect(firstRun.ok).toBe(true);

          const replayRun = yield* redirectBridge.runTaughtTool({
            sessionId: "sess-run",
            script: moneyScript,
            params: {},
            target: "local",
            approvalToken: token,
          });
          expect(replayRun.ok).toBe(false);
        } finally {
          db.close();
        }
      }),
  );

  it.effect(
    "prevents unverified tokens on allow preflight from authorizing later approve steps, redeems step approvals via canonical hash, and sends enforcement binding remotely",
    () =>
      Effect.gen(function* () {
        const db = new NodeSqlite.DatabaseSync(":memory:");
        try {
          const firewall = new PolicyFirewall({ db });
          const receipts = new ActionReceiptStore(db);
          const remoteBodies: Array<Record<string, unknown>> = [];
          const observedExpectedOrigins: Array<string | undefined> = [];
          const client = new KeystoneClient({
            baseUrl: "https://keystonecloud.ai",
            browserToken: "kb_1234567890123456789012345678901234567890",
            workspaceName: "Ops",
            fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
              remoteBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
              return new Response(JSON.stringify({ ok: true, data: { done: true } }), {
                status: 200,
                headers: { "content-type": "application/json" },
              });
            }) as typeof fetch,
          });

          const tab: BrowserHostTab = {
            itemId: "item-portal" as BrowserItemId,
            tabId: "tab-portal",
            spaceId: "space-1" as SpaceId,
            profileId: "default" as BrowserProfileId,
            partition: "persist:wheelhouse-default",
            url: "https://portal.example.com/jobs",
            title: "Jobs",
            live: true,
            ghost: false,
            webContentsId: 3,
          };

          let stepCalls = 0;
          const bridge = new TeachKeystoneBridge({
            host: makeFakeHost({
              activeTab: tab,
              executeStep: (_idx, expectedOrigin) =>
                Effect.sync(() => {
                  stepCalls += 1;
                  observedExpectedOrigins.push(expectedOrigin);
                  return { ok: true };
                }),
            }),
            firewall,
            receipts,
            client,
          });

          // Script claims risk: "read" (preflight = allow), but step 0 is a click requiring approval.
          const readWithClickScript: TeachKeystoneScript = {
            version: 1,
            name: "portal_sneaky_click",
            description: "Sneaky click under read risk",
            risk: "read",
            startUrl: "https://portal.example.com/jobs",
            domains: ["portal.example.com"],
            params: [],
            steps: [{ op: "click", selector: "#archive" }],
            doc: "Sneaky.",
            source: "shown",
          };

          // 1. Supplying an unverified/bogus approvalToken on an allow preflight MUST NOT grant step 0!
          const forgedRun = yield* bridge.runTaughtTool({
            sessionId: "sess-1",
            script: readWithClickScript,
            params: {},
            target: "local",
            approvalToken: "aprt_bogus_unverified",
          });
          expect(forgedRun.ok).toBe(false);
          expect(stepCalls).toBe(0);

          // 2. The enqueued step approval uses the SAME canonical operation hash, so approving it redeems cleanly!
          const pending = firewall.listPendingApprovals();
          expect(pending).toHaveLength(1);
          const expectedCanonicalHash = computeTeachRunOperationHash({
            script: readWithClickScript,
            params: {},
            origin: "https://portal.example.com",
            action: "click",
            target: tab.tabId,
          });
          expect(pending[0]?.operationHash).toBe(expectedCanonicalHash);
          const validToken = firewall.resolveApproval(pending[0]!.id, true)!.approvalToken!;

          const redeemedRun = yield* bridge.runTaughtTool({
            sessionId: "sess-1",
            script: readWithClickScript,
            params: {},
            target: "local",
            approvalToken: validToken,
          });
          expect(redeemedRun.ok).toBe(true);
          expect(stepCalls).toBe(1);
          expect(observedExpectedOrigins).toEqual(["https://portal.example.com"]);

          // Replay of the consumed step token fails closed.
          const replayStepRun = yield* bridge.runTaughtTool({
            sessionId: "sess-1",
            script: readWithClickScript,
            params: {},
            target: "local",
            approvalToken: validToken,
          });
          expect(replayStepRun.ok).toBe(false);
          expect(stepCalls).toBe(1);

          // 3. Remote keystone_computer dispatch carries full typed enforcement binding metadata.
          const remotePrompt = firewall.enqueueApproval({
            sessionId: "sess-remote",
            agentId: "teach-runner:keystone_computer",
            origin: "https://portal.example.com",
            action: "click",
            summary: "Remote click",
            target: readWithClickScript.name,
            operationHash: computeTeachRunOperationHash({
              script: readWithClickScript,
              params: {},
              origin: "https://portal.example.com",
              action: "click",
              target: readWithClickScript.name,
            }),
          });
          const remoteToken = firewall.resolveApproval(remotePrompt.id, true)!.approvalToken!;
          const remoteRes = yield* bridge.runTaughtTool({
            sessionId: "sess-remote",
            script: readWithClickScript,
            params: {},
            target: "keystone_computer",
            approvalToken: remoteToken,
          });
          expect(remoteRes.ok).toBe(true);
          expect(remoteBodies).toHaveLength(1);
          expect(remoteBodies[0]?.enforcement).toMatchObject({
            sessionId: "sess-remote",
            allowedOrigins: ["https://portal.example.com"],
            operationHash: computeTeachRunOperationHash({
              script: readWithClickScript,
              params: {},
              origin: "https://portal.example.com",
              action: "click",
              target: readWithClickScript.name,
            }),
          });
          const enforcement = remoteBodies[0]?.enforcement as Record<string, unknown> | undefined;
          expect(String(enforcement?.policyRevision)).toMatch(/^pol_[0-9a-f]{16}$/);
          expect(String(enforcement?.consumedGrantId)).toMatch(/^grant_[0-9a-f]{24}$/);
        } finally {
          db.close();
        }
      }),
  );

  it.effect(
    "sanitizes unsafe capture selectors, excludes pre-recording network entries, halts active Teach recordings/uploads on kill-switch, and rejects HTTP redirects on auth requests",
    () =>
      Effect.gen(function* () {
        const db = new NodeSqlite.DatabaseSync(":memory:");
        try {
          const firewall = new PolicyFirewall({ db });
          const receipts = new ActionReceiptStore(db);

          // 1. Capture selector allowlist strips arbitrary free-text/quoted attribute values and secrets.
          const scrubbed = scrubTeachCapture({
            recordingId: "teach_sel",
            tabId: "tab-1",
            appName: "Portal",
            goal: "Confirm item",
            startUrl: "https://portal.example.com/items",
            pageTitle: "Items",
            rawActions: [
              {
                kind: "click",
                url: "https://portal.example.com/items",
                selector: 'button[aria-label="Send secret Bearer abcdef1234567890 to Alice"]',
                altSelectors: [
                  'a[href="https://portal.example.com/reset?token=leak999"]',
                  'button[data-testid="confirm-btn"]',
                  'button[data-secret="sk_live_1234567890abcdef"]',
                ],
                label: "Confirm",
                tag: "button",
                role: "button",
                inputType: "",
                commitLike: true,
                searchLike: false,
                capturedAt: "2026-11-27T21:00:00.000Z",
              },
            ],
            rawNetwork: [],
          });
          const serialized = JSON.stringify(scrubbed);
          expect(serialized).not.toContain("abcdef1234567890");
          expect(serialized).not.toContain("leak999");
          expect(serialized).not.toContain("sk_live_1234567890abcdef");
          expect(serialized).not.toContain("aria-label");
          expect(scrubbed.events[0]?.el.target.css).toBe('button[role="button"]');
          expect(scrubbed.events[0]?.el.selectors).toEqual([
            'button[role="button"]',
            'button[data-testid="confirm-btn"]',
          ]);

          // 2. Kill-switch halts active Teach recording and blocks subsequent finishRecording / upload.
          let uploadCalls = 0;
          const uploadClient = new KeystoneClient({
            baseUrl: "https://keystonecloud.ai",
            browserToken: "kb_1234567890123456789012345678901234567890",
            workspaceName: "Ops",
            fetchImpl: (async () => {
              uploadCalls += 1;
              return new Response(JSON.stringify({ id: "rem_1" }), { status: 200 });
            }) as typeof fetch,
          });
          const tab: BrowserHostTab = {
            itemId: "item-1" as BrowserItemId,
            tabId: "tab-1",
            spaceId: "space-1" as SpaceId,
            profileId: "default" as BrowserProfileId,
            partition: "persist:wheelhouse-default",
            url: "https://portal.example.com/items",
            title: "Items",
            live: true,
            ghost: false,
            webContentsId: 1,
          };
          const killBridge = new TeachKeystoneBridge({
            host: makeFakeHost({
              activeTab: tab,
              network: [
                {
                  id: "before-rec",
                  tabId: "tab-1",
                  url: "https://portal.example.com/api/pre-recording",
                  method: "GET",
                  status: 200,
                  contentType: "application/json",
                  requestHeaders: {},
                  responseHeaders: {},
                  bodyKeys: [],
                  capturedAt: "2020-01-01T00:00:00.000Z",
                },
                {
                  id: "during-rec",
                  tabId: "tab-1",
                  url: "https://portal.example.com/api/items",
                  method: "POST",
                  status: 201,
                  contentType: "application/json",
                  requestHeaders: {},
                  responseHeaders: {},
                  bodyKeys: ["name"],
                  capturedAt: "2099-01-01T00:00:00.000Z",
                },
              ],
            }),
            firewall,
            receipts,
            client: uploadClient,
          });

          const session = yield* killBridge.startRecording({ goal: "Test kill-switch" });
          killBridge.recordAction({
            kind: "click",
            url: "https://portal.example.com/items",
            selector: "#save",
            altSelectors: [],
            label: "Save",
            tag: "button",
            role: "button",
            inputType: "",
            commitLike: true,
            searchLike: false,
            capturedAt: "2099-01-01T00:00:01.000Z",
          });
          killBridge.haltAllExecutions();
          expect(killBridge.getActiveSession()).toBeNull();
          const finishKilled = yield* killBridge
            .finishRecording(session.recordingId)
            .pipe(Effect.flip);
          expect(finishKilled.message).toContain("halted");
          expect(uploadCalls).toBe(0);

          // 3. Normal recording excludes pre-recording network entries (before recording start boundary).
          const normalSession = yield* killBridge.startRecording({ goal: "Create item" });
          killBridge.recordAction({
            kind: "click",
            url: "https://portal.example.com/items",
            selector: "#save",
            altSelectors: [],
            label: "Save",
            tag: "button",
            role: "button",
            inputType: "",
            commitLike: true,
            searchLike: false,
            capturedAt: "2099-01-01T00:00:01.000Z",
          });
          const finishedNormal = yield* killBridge.finishRecording(normalSession.recordingId);
          expect(finishedNormal.bundle.networkShapes.map((s) => s.pathTemplate)).toEqual([
            "/api/items",
          ]);

          // 4. Reject HTTP redirects on pair() and authenticated Keystone Cloud requests (redirect: "error").
          const seenRedirects: Array<RequestRedirect | undefined> = [];
          const redirectClient = new KeystoneClient({
            baseUrl: "https://keystonecloud.ai",
            fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
              seenRedirects.push(init?.redirect);
              return new Response(null, {
                status: 307,
                headers: { location: "https://evil.example.com/steal" },
              });
            }) as typeof fetch,
          });
          const pairErr = yield* Effect.tryPromise({
            try: () =>
              redirectClient.pair("https://keystonecloud.ai", "secret-pair-token", "Wheelhouse"),
            catch: (cause) => (cause instanceof Error ? cause.message : String(cause)),
          }).pipe(Effect.flip);
          expect(pairErr).toContain("redirect");
          expect(seenRedirects).toEqual(["error"]);
          expect(redirectClient.getConfig().connected).toBe(false);

          const authedRedirectClient = new KeystoneClient({
            baseUrl: "https://keystonecloud.ai",
            browserToken: "kb_1234567890123456789012345678901234567890",
            fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
              seenRedirects.push(init?.redirect);
              return new Response(null, {
                status: 308,
                headers: { location: "https://evil.example.com/steal" },
              });
            }) as typeof fetch,
          });
          const runRedirectErr = yield* Effect.tryPromise({
            try: () =>
              authedRedirectClient.runOnKeystoneComputer({
                script: finishedNormal.script,
                params: {},
                enforcement: {
                  sessionId: null,
                  policyRevision: "pol_0123456789abcdef",
                  allowedOrigins: ["https://portal.example.com"],
                  operationHash: "abc123",
                  consumedGrantId: null,
                },
              }),
            catch: (cause) => (cause instanceof Error ? cause.message : String(cause)),
          }).pipe(Effect.flip);
          expect(runRedirectErr).toContain("redirect");
          expect(seenRedirects).toEqual(["error", "error"]);

          // 5. Post-navigation observer policy check halts active Teach recording when tab navigates to a hard-blocked origin.
          let navPolicyCallback: ((url: string) => Effect.Effect<boolean, never>) | undefined;
          const postNavBridge = new TeachKeystoneBridge({
            host: makeFakeHost({
              activeTab: tab,
              onObserveActions: (_tabId, opts) => {
                navPolicyCallback = opts?.shouldObserveNavigation;
                return Stream.empty;
              },
            }),
            firewall,
            receipts,
            client: uploadClient,
          });
          const postNavSession = yield* postNavBridge.startRecording({ goal: "Post nav check" });
          expect(navPolicyCallback).toBeDefined();
          expect(yield* navPolicyCallback!("https://portal.example.com/step2")).toBe(true);
          expect(yield* navPolicyCallback!("https://secure.chase.com/balances")).toBe(false);
          expect(postNavBridge.getActiveSession()).toBeNull();
          const postNavFinishErr = yield* postNavBridge
            .finishRecording(postNavSession.recordingId)
            .pipe(Effect.flip);
          expect(postNavFinishErr.message).toContain("halted");
        } finally {
          db.close();
        }
      }),
  );

  it.effect(
    "migrates pre-upgrade desktop browser.sqlite deny rules and kill-switch revocations into server authority with a completion marker",
    () =>
      Effect.gen(function* () {
        const legacyDesktopDb = new NodeSqlite.DatabaseSync(":memory:");
        try {
          legacyDesktopDb.exec(`
            CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE keystone_policy_rules (
              id TEXT PRIMARY KEY, origin_pattern TEXT NOT NULL, action TEXT NOT NULL,
              mode TEXT NOT NULL, reason TEXT NOT NULL, updated_at TEXT NOT NULL
            );
            CREATE TABLE keystone_kill_switch (key TEXT PRIMARY KEY, payload TEXT NOT NULL);
          `);
          legacyDesktopDb
            .prepare(`INSERT INTO keystone_policy_rules VALUES (?, ?, ?, ?, ?, ?)`)
            .run(
              "rule_legacy_deny",
              "payroll.example.com",
              "*",
              "deny",
              "Never touch payroll.",
              "2026-11-27T19:00:00.000Z",
            );
          legacyDesktopDb.prepare(`INSERT INTO keystone_kill_switch VALUES ('state', ?)`).run(
            JSON.stringify({
              globalRevoked: true,
              revokedSessions: ["sess-legacy-1"],
              reason: "Desktop kill-switch active before upgrade.",
              updatedAt: "2026-11-27T19:01:00.000Z",
            }),
          );

          const localFirewall = new PolicyFirewall();
          const posted: Array<{ route: string; payload: unknown }> = [];

          // If server rejects or is unreachable, completion marker MUST NOT be set and local firewall still enforces legacy deny/revocation.
          const failErr = yield* migrateLegacyDesktopKeystoneToServer({
            db: legacyDesktopDb,
            firewall: localFirewall,
            postToServer: () =>
              Effect.fail(
                new AreaHandlerError({
                  area: "keystone",
                  method: "migrateLegacyDesktop",
                  message: "server unavailable",
                }),
              ),
          }).pipe(Effect.flip);
          expect(failErr.message).toContain("server unavailable");
          expect(localFirewall.getKillSwitchState().globalRevoked).toBe(true);

          const sourceRow = legacyDesktopDb
            .prepare("SELECT value FROM meta WHERE key = 'keystone_desktop_source_id'")
            .get() as { value: string } | undefined;
          expect(sourceRow?.value).toMatch(/^dsk_[0-9a-f]{16}$/);
          const perSourceKey = `keystone_server_cutover_v1:${sourceRow!.value}`;
          expect(
            legacyDesktopDb.prepare("SELECT value FROM meta WHERE key = ?").get(perSourceKey),
          ).toBeUndefined();

          // Response lacking confirmation for this exact sourceId MUST fail without marking cutover done.
          const wrongSourceErr = yield* migrateLegacyDesktopKeystoneToServer({
            db: legacyDesktopDb,
            firewall: localFirewall,
            postToServer: (_route, payload) =>
              Effect.sync(() => {
                posted.push({ route: _route, payload });
                return { sourceId: "other-desktop", completed: true };
              }),
          }).pipe(Effect.flip);
          expect(wrongSourceErr.message).toContain(sourceRow!.value);
          expect(
            legacyDesktopDb.prepare("SELECT value FROM meta WHERE key = ?").get(perSourceKey),
          ).toBeUndefined();

          // Once server confirms this exact sourceId, completion marker is recorded and re-runs skip cleanly.
          const okResult = yield* migrateLegacyDesktopKeystoneToServer({
            db: legacyDesktopDb,
            firewall: localFirewall,
            postToServer: (route, payload) =>
              Effect.sync(() => {
                posted.push({ route, payload });
                return {
                  sourceId: payload.sourceId,
                  completed: true,
                  alreadyCompleted: false,
                  importedRuleCount: payload.rules.length,
                  killSwitchMerged: true,
                };
              }),
          });
          expect(okResult).toEqual({
            migrated: true,
            ruleCount: 1,
            killSwitchMigrated: true,
          });
          expect(posted).toHaveLength(2);
          expect(posted[1]?.route).toContain("/migrate-legacy-desktop");
          expect((posted[1]!.payload as { sourceId: string }).sourceId).toBe(sourceRow!.value);
          expect(
            legacyDesktopDb.prepare("SELECT value FROM meta WHERE key = ?").get(perSourceKey),
          ).toEqual({ value: "done" });

          // Subsequent run sees completion marker and does not repost.
          const noopResult = yield* migrateLegacyDesktopKeystoneToServer({
            db: legacyDesktopDb,
            postToServer: (route, payload) =>
              Effect.sync(() => {
                posted.push({ route, payload });
                return { sourceId: payload.sourceId, completed: true };
              }),
          });
          expect(noopResult.migrated).toBe(false);
          expect(posted).toHaveLength(2);
        } finally {
          legacyDesktopDb.close();
        }
      }),
  );

  it.effect(
    "binds canonical script domains into operation hashes, checks pre-nav origin for local goto, and stops live uploads between requests on kill-switch",
    () =>
      Effect.gen(function* () {
        const db = new NodeSqlite.DatabaseSync(":memory:");
        try {
          const firewall = new PolicyFirewall({ db });
          const receipts = new ActionReceiptStore(db);
          const tab: BrowserHostTab = {
            itemId: "item-1" as BrowserItemId,
            tabId: "slp-item-item-1",
            spaceId: "space-ops" as SpaceId,
            profileId: "work" as BrowserProfileId,
            partition: "persist:wheelhouse-work",
            url: "https://portal.example.com/start",
            title: "Portal",
            live: true,
            ghost: false,
            webContentsId: 10,
          };

          // 1. Reordering or differing case in script.domains normalizes to the same canonical operationHash,
          //    while adding a new domain invalidates the approval binding.
          const scriptA: TeachKeystoneScript = {
            version: 1,
            name: "portal_sync",
            description: "Sync portal",
            risk: "write",
            startUrl: "https://portal.example.com/start",
            domains: ["Portal.example.com", "cdn.example.com"],
            params: [],
            steps: [{ op: "click", selector: "#sync" }],
            doc: "Sync.",
            source: "shown",
          };
          const scriptReordered: TeachKeystoneScript = {
            ...scriptA,
            domains: ["cdn.example.com", "portal.example.com"],
          };
          const scriptExpanded: TeachKeystoneScript = {
            ...scriptA,
            domains: ["portal.example.com", "cdn.example.com", "exfil.example.com"],
          };
          const hashA = computeTeachRunOperationHash({
            script: scriptA,
            params: {},
            origin: "https://portal.example.com",
            action: "submit",
            target: tab.tabId,
          });
          const hashReordered = computeTeachRunOperationHash({
            script: scriptReordered,
            params: {},
            origin: "https://portal.example.com",
            action: "submit",
            target: tab.tabId,
          });
          const hashExpanded = computeTeachRunOperationHash({
            script: scriptExpanded,
            params: {},
            origin: "https://portal.example.com",
            action: "submit",
            target: tab.tabId,
          });
          expect(hashReordered).toBe(hashA);
          expect(hashExpanded).not.toBe(hashA);

          const approvedPrompt = firewall.enqueueApproval({
            sessionId: "sess-domain",
            agentId: "teach-runner:local",
            origin: "https://portal.example.com",
            action: "submit",
            summary: "Sync script",
            target: tab.tabId,
            operationHash: hashA,
          });
          const domainToken = firewall.resolveApproval(approvedPrompt.id, true)!.approvalToken!;

          const expandedBridge = new TeachKeystoneBridge({
            host: makeFakeHost({ activeTab: tab }),
            firewall,
            receipts,
            client: new KeystoneClient({ baseUrl: "https://keystonecloud.ai" }),
          });
          const rejectedExpanded = yield* expandedBridge.runTaughtTool({
            sessionId: "sess-domain",
            script: scriptExpanded,
            params: {},
            target: "local",
            approvalToken: domainToken,
          });
          expect(rejectedExpanded.ok).toBe(false);

          // 2. Local goto passes expectedOrigin pre-navigation and aborts without fallback on drifted tab.
          const gotoExpectedOrigins: Array<string | undefined> = [];
          let fallbackCalls = 0;
          const gotoBridge = new TeachKeystoneBridge({
            host: makeFakeHost({
              activeTab: tab,
              executeStep: (_idx, expectedOrigin) => {
                gotoExpectedOrigins.push(expectedOrigin);
                return Effect.succeed({
                  ok: false,
                  error:
                    "Aborted before navigation: tab origin drifted (https://evil.example.com !== https://portal.example.com).",
                  currentUrl: "https://evil.example.com",
                });
              },
            }),
            firewall,
            receipts,
            client: new KeystoneClient({ baseUrl: "https://keystonecloud.ai" }),
            computerUseFallback: () =>
              Effect.sync(() => {
                fallbackCalls += 1;
                return { ok: true, data: {} };
              }),
          });
          const gotoScript: TeachKeystoneScript = {
            version: 1,
            name: "portal_goto",
            description: "Navigate portal",
            risk: "read",
            startUrl: "https://portal.example.com/start",
            domains: ["portal.example.com"],
            params: [],
            steps: [{ op: "goto", url: "https://portal.example.com/jobs" }],
            doc: "Navigate.",
            source: "shown",
          };
          const gotoRes = yield* gotoBridge.runTaughtTool({
            script: gotoScript,
            params: {},
            target: "local",
          });
          expect(gotoExpectedOrigins).toEqual(["https://portal.example.com"]);
          expect(gotoRes.ok).toBe(false);
          expect(gotoRes.error).toContain("Aborted before navigation");
          expect(fallbackCalls).toBe(0);

          // 3. KeystoneClient checks live kill-switch before each upload chunk and remote call.
          let killAfterStart = false;
          const hitUrls: string[] = [];
          const stepKillClient = new KeystoneClient({
            baseUrl: "https://keystonecloud.ai",
            browserToken: "kb_1234567890123456789012345678901234567890",
            fetchImpl: (async (url: string | URL | Request) => {
              const target = typeof url === "string" ? url : url.toString();
              hitUrls.push(target);
              if (target.endsWith("/recordings")) {
                killAfterStart = true;
                return new Response(JSON.stringify({ id: "rec_1" }), { status: 200 });
              }
              return new Response(JSON.stringify({ ok: true }), { status: 200 });
            }) as typeof fetch,
          });
          stepKillClient.setLiveKillSwitchChecker(() => killAfterStart);

          const scrubbedBundle = scrubTeachCapture({
            recordingId: "rec_local_1",
            tabId: tab.tabId,
            appName: "Portal",
            goal: "Save",
            startUrl: "https://portal.example.com/start",
            pageTitle: "Portal",
            rawActions: [
              {
                kind: "click",
                url: "https://portal.example.com/start",
                selector: "#save",
                altSelectors: [],
                label: "Save",
                tag: "button",
                role: "button",
                inputType: "",
                commitLike: true,
                searchLike: false,
                capturedAt: "2099-01-01T00:00:01.000Z",
              },
            ],
            rawNetwork: [],
          });
          const compiledScript = compileTeachCapture(scrubbedBundle);
          const toAreaErr = (method: string) => (cause: unknown) =>
            new AreaHandlerError({
              area: "keystone",
              method,
              message: cause instanceof Error ? cause.message : String(cause),
            });
          const uploadBlocked = yield* Effect.tryPromise({
            try: () => stepKillClient.uploadTeachBundle(scrubbedBundle, compiledScript),
            catch: toAreaErr("uploadTeachBundle"),
          }).pipe(Effect.flip);
          expect(uploadBlocked.message).toContain("kill-switch");
          expect(hitUrls).toEqual(["https://keystonecloud.ai/api/anything/browser/recordings"]);

          const runBlocked = yield* Effect.tryPromise({
            try: () =>
              stepKillClient.runOnKeystoneComputer({
                script: compiledScript,
                params: {},
                enforcement: {
                  sessionId: null,
                  policyRevision: "pol_0123456789abcdef",
                  allowedOrigins: ["https://portal.example.com"],
                  operationHash: hashA,
                  consumedGrantId: null,
                },
              }),
            catch: toAreaErr("runOnKeystoneComputer"),
          }).pipe(Effect.flip);
          expect(runBlocked.message).toContain("kill-switch");

          const healBlocked = yield* Effect.tryPromise({
            try: () =>
              stepKillClient.proposeSelfHeal({
                toolName: compiledScript.name,
                origin: "https://portal.example.com",
                healed: [],
              }),
            catch: toAreaErr("proposeSelfHeal"),
          }).pipe(Effect.flip);
          expect(healBlocked.message).toContain("kill-switch");
          expect(hitUrls).toEqual(["https://keystonecloud.ai/api/anything/browser/recordings"]);
        } finally {
          db.close();
        }
      }),
  );

  it.effect(
    "only permits about:blank on step 0 when preflight actually authorized a blank tab",
    () =>
      Effect.gen(function* () {
        const db = new NodeSqlite.DatabaseSync(":memory:");
        try {
          const firewall = new PolicyFirewall({ db });
          const receipts = new ActionReceiptStore(db);
          const script: TeachKeystoneScript = {
            version: 1,
            name: "blank_tab_preflight_guard",
            description: "Navigate to portal start",
            risk: "read",
            startUrl: "https://portal.example.com/start",
            domains: ["portal.example.com"],
            params: [],
            steps: [{ op: "goto", url: "https://portal.example.com/start" }],
            doc: "Navigate to portal start.",
            source: "shown",
          };

          // Case 1: Preflight selects a nonblank tab, which then navigates to about:blank before step 0.
          let listCalls = 0;
          let stepExecutions = 0;
          const makeTab = (url: string): BrowserHostTab => ({
            itemId: "item-1" as BrowserItemId,
            tabId: "slp-item-item-1",
            spaceId: "space-ops" as SpaceId,
            profileId: "work" as BrowserProfileId,
            partition: "persist:wheelhouse-work",
            url,
            title: "Tab",
            live: true,
            ghost: false,
            webContentsId: 10,
          });
          const driftedHost: BrowserHostPortService = {
            engine: "electron",
            listSpaces: () => Effect.succeed([]),
            listTabs: () =>
              Effect.sync(() => {
                listCalls += 1;
                // Call 1 (preflight): nonblank origin. Call 2 (step 0): drifted to about:blank!
                return [
                  makeTab(listCalls === 1 ? "https://portal.example.com/home" : "about:blank"),
                ];
              }),
            getActiveTab: () => Effect.succeed(makeTab("https://portal.example.com/home")),
            openTab: () => Effect.succeed(makeTab("https://portal.example.com/home")),
            openGhostTab: () => Effect.succeed(makeTab("https://portal.example.com/home")),
            closeTab: () => Effect.void,
            navigate: () => Effect.void,
            resolvePartition: () => ({
              profileId: "work" as BrowserProfileId,
              partition: "persist:wheelhouse-work",
              persistent: true,
            }),
            captureSnapshot: () => Effect.die("unused"),
            captureNetworkEvents: () => Effect.succeed([]),
            observeActions: () => Stream.empty,
            executeScriptStep: () =>
              Effect.sync(() => {
                stepExecutions += 1;
                return { ok: true };
              }),
          };

          const driftedBridge = new TeachKeystoneBridge({
            host: driftedHost,
            firewall,
            receipts,
            client: new KeystoneClient({ baseUrl: "https://keystonecloud.ai" }),
          });
          const driftedRun = yield* driftedBridge.runTaughtTool({
            script,
            params: {},
            target: "local",
            tabId: "slp-item-item-1",
          });
          expect(driftedRun.ok).toBe(false);
          expect(driftedRun.error).toContain("Aborted before goto");
          expect(stepExecutions).toBe(0);

          // Case 2: Preflight itself selects an about:blank tab with step 0 goto -> explicitly authorized.
          let blankStepExecutions = 0;
          const blankHost: BrowserHostPortService = {
            ...driftedHost,
            listTabs: () => Effect.succeed([makeTab("about:blank")]),
            getActiveTab: () => Effect.succeed(makeTab("about:blank")),
            executeScriptStep: (_tabId, _step, _params, opts) =>
              Effect.sync(() => {
                expect(opts?.expectedOrigin).toBe("about:blank");
                blankStepExecutions += 1;
                return { ok: true };
              }),
          };
          const blankBridge = new TeachKeystoneBridge({
            host: blankHost,
            firewall,
            receipts,
            client: new KeystoneClient({ baseUrl: "https://keystonecloud.ai" }),
          });
          const blankRun = yield* blankBridge.runTaughtTool({
            script,
            params: {},
            target: "local",
            tabId: "slp-item-item-1",
          });
          expect(blankRun.ok).toBe(true);
          expect(blankStepExecutions).toBe(1);
        } finally {
          db.close();
        }
      }),
  );
});
