import * as NodeSqlite from "node:sqlite";

import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";

import type {
  AgentControlEvent,
  BrowserHostTab,
  BrowserItemId,
  BrowserProfileId,
  IsoDateTime,
  PolicyKillSwitchState,
  SpaceId,
} from "@t3tools/contracts";

import { ActionReceiptStore } from "./actionReceipts.ts";
import {
  applyKeystoneKillSwitchEvent,
  migrateLegacyDesktopKeystoneToServer,
  subscribeKeystoneKillSwitchEvents,
} from "./index.ts";
import { KeystoneClient } from "./keystoneClient.ts";
import { PolicyFirewall } from "./policyFirewall.ts";
import { TeachKeystoneBridge } from "./teachKeystone.ts";

describe("Keystone desktop cross-process kill-switch subscription", () => {
  it.effect(
    "halts active recordings and aborts in-flight uploads immediately when server broadcasts KeystoneKillSwitch",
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
            url: "https://portal.example.com/items",
            title: "Portal",
            live: true,
            ghost: false,
            webContentsId: 10,
          };

          const uploadStarted = Deferred.makeUnsafe<void>();
          let aborted = false;
          const client = new KeystoneClient({
            baseUrl: "https://keystonecloud.ai",
            browserToken: "kb_1234567890123456789012345678901234567890",
            fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
              return await new Promise<Response>((_resolve, reject) => {
                if (init?.signal?.aborted) {
                  aborted = true;
                  reject(new Error("aborted"));
                  return;
                }
                init?.signal?.addEventListener(
                  "abort",
                  () => {
                    aborted = true;
                    reject(new Error("aborted"));
                  },
                  { once: true },
                );
                Deferred.doneUnsafe(uploadStarted, Effect.void);
              });
            }) as typeof fetch,
          });

          const bridge = new TeachKeystoneBridge({
            host: {
              engine: "electron",
              listSpaces: () => Effect.succeed([]),
              listTabs: () => Effect.succeed([tab]),
              getActiveTab: () => Effect.succeed(tab),
              openTab: () => Effect.succeed(tab),
              openGhostTab: () => Effect.succeed(tab),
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
              executeScriptStep: () => Effect.succeed({ ok: true }),
            },
            firewall,
            receipts,
            client,
          });

          const session = yield* bridge.startRecording({ goal: "Cross-desktop stop test" });
          bridge.recordAction({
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

          const finishFiber = yield* bridge
            .finishRecording(session.recordingId)
            .pipe(Effect.flip, Effect.forkChild);
          yield* Deferred.await(uploadStarted);

          const observedStates: PolicyKillSwitchState[] = [];
          const killState: PolicyKillSwitchState = {
            globalRevoked: true,
            revokedSessions: [],
            reason: "Stopped from another connected desktop.",
            updatedAt: DateTime.formatIso(DateTime.nowUnsafe()) as IsoDateTime,
          };
          const eventStream: Stream.Stream<AgentControlEvent, never> = Stream.fromIterable([
            { _tag: "KeystoneKillSwitch", state: killState },
          ]);

          yield* subscribeKeystoneKillSwitchEvents({
            events: eventStream,
            teach: bridge,
            firewall,
            onState: (state) =>
              Effect.sync(() => {
                observedStates.push(state);
              }),
          });

          const finishError = yield* Fiber.join(finishFiber);
          expect(aborted).toBe(true);
          expect(finishError.message).toContain("halted");
          expect(firewall.getKillSwitchState().globalRevoked).toBe(true);
          expect(observedStates).toEqual([killState]);

          // Also verify reset clears firewall cleanly on subsequent reset broadcast.
          applyKeystoneKillSwitchEvent({
            state: {
              globalRevoked: false,
              revokedSessions: [],
              reason: null,
              updatedAt: killState.updatedAt,
            },
            teach: bridge,
            firewall,
          });
          expect(firewall.getKillSwitchState().globalRevoked).toBe(false);
        } finally {
          db.close();
        }
      }),
  );

  it.effect(
    "does not mark empty local desktop cutover as done before confirmed server acknowledgement",
    () =>
      Effect.gen(function* () {
        const db = new NodeSqlite.DatabaseSync(":memory:");
        try {
          db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
          // Initialize empty legacy policy tables without inserting any rules or kill-switch rows.
          const firewall = new PolicyFirewall({ db });
          let postCalls = 0;

          const emptyResult = yield* migrateLegacyDesktopKeystoneToServer({
            db,
            sourceId: "desktop-empty-1",
            firewall,
            postToServer: () => {
              postCalls += 1;
              return Effect.succeed({ sourceId: "desktop-empty-1", completed: true });
            },
          });
          expect(emptyResult).toEqual({
            migrated: false,
            ruleCount: 0,
            killSwitchMigrated: false,
          });
          expect(postCalls).toBe(0);

          // Crucially, meta MUST NOT have keystone_server_cutover_v1:* = done written while empty.
          const markerAfterEmpty = db
            .prepare("SELECT value FROM meta WHERE key = ?")
            .get("keystone_server_cutover_v1:desktop-empty-1") as { value?: string } | undefined;
          expect(markerAfterEmpty).toBeUndefined();

          // If legacy policy state later exists locally, cutover still posts and writes 'done' ONLY after server confirms.
          firewall.setRule({
            id: "legacy-deny-1",
            originPattern: "https://restricted.example.com",
            action: "submit",
            mode: "deny",
            reason: "Legacy deny rule",
          });
          const migratedResult = yield* migrateLegacyDesktopKeystoneToServer({
            db,
            sourceId: "desktop-empty-1",
            firewall,
            postToServer: (_route, payload) => {
              postCalls += 1;
              expect(payload.rules).toHaveLength(1);
              return Effect.succeed({ sourceId: payload.sourceId, completed: true });
            },
          });
          expect(migratedResult.migrated).toBe(true);
          expect(migratedResult.ruleCount).toBe(1);
          expect(postCalls).toBe(1);

          const markerAfterConfirmed = db
            .prepare("SELECT value FROM meta WHERE key = ?")
            .get("keystone_server_cutover_v1:desktop-empty-1") as { value?: string } | undefined;
          expect(markerAfterConfirmed?.value).toBe("done");
        } finally {
          db.close();
        }
      }),
  );
});
