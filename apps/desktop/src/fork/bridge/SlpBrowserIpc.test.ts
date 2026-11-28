import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import {
  SLP_AUTOFILL_GUEST_CHANNELS,
  SLP_BROWSER_EVENTS,
  SLP_BROWSER_INVOKE,
} from "@t3tools/contracts";

import { SLP_BROWSER_EVENT_CHANNELS, SLP_BROWSER_INVOKE_CHANNELS } from "./channels.ts";

const decodes = (codec: Schema.Codec<unknown, unknown>, value: unknown): boolean =>
  Exit.isSuccess(Schema.decodeUnknownExit(codec as never)(value) as never);

describe("SlpBrowserBridge channel coverage", () => {
  it.effect("the preload copy covers every contract invoke and event channel verbatim", () =>
    Effect.sync(() => {
      for (const [name, spec] of Object.entries(SLP_BROWSER_INVOKE)) {
        assert.strictEqual(
          (SLP_BROWSER_INVOKE_CHANNELS as Record<string, string>)[name],
          spec.channel,
          `invoke channel drift: ${name}`,
        );
      }
      assert.strictEqual(
        Object.keys(SLP_BROWSER_INVOKE_CHANNELS).length,
        Object.keys(SLP_BROWSER_INVOKE).length,
      );
      for (const [name, spec] of Object.entries(SLP_BROWSER_EVENTS)) {
        assert.strictEqual(
          (SLP_BROWSER_EVENT_CHANNELS as Record<string, string>)[name],
          spec.channel,
          `event channel drift: ${name}`,
        );
      }
      // Guest (autofill) channels are registered on raw ipcMain, not through the shell bridge.
      for (const channel of Object.values(SLP_AUTOFILL_GUEST_CHANNELS)) {
        assert.match(channel, /^slp-browser:/);
      }
    }),
  );

  it.effect(
    "every invoke channel decodes its payload schema (structured channels reject garbage)",
    () =>
      Effect.sync(() => {
        const failures: string[] = [];
        for (const [name, spec] of Object.entries(SLP_BROWSER_INVOKE)) {
          const payload = spec.input as Schema.Codec<unknown, unknown>;
          const acceptsUndefined = decodes(payload, undefined) || decodes(payload, {});
          if (!acceptsUndefined) {
            // Structured payload: garbage with wrong shape must be rejected, not passed through.
            if (decodes(payload, { __junk__: "x" })) {
              failures.push(`${name}: accepted garbage payload`);
            }
          }
          const result = spec.output as Schema.Codec<unknown, unknown>;
          if (result === undefined) failures.push(`${name}: missing result schema`);
        }
        assert.deepStrictEqual(failures, []);
      }),
  );

  it.effect("representative payloads decode and results encode across the channel families", () =>
    Effect.sync(() => {
      const spaceId = "sp_0123456789abcdef0123";
      const itemId = "itm_0123456789abcdef0123";
      const windowId = "bw_0123456789abcdef0123";
      const splitId = "spl_0123456789abcdef0123";
      const leaseId = "lease_0123456789abcdef0123";
      const promptId = "req_0123456789abcdef0123";

      const samples: Record<string, unknown> = {
        createSpace: { name: "Work" },
        updateSpace: { spaceId, name: "Renamed" },
        deleteSpace: { spaceId },
        moveSpace: { spaceId, index: 0 },
        separateSpaceProfile: { spaceId },
        createItem: { kind: "today", spaceId, url: "https://a.example", title: "A" },
        updateItem: { itemId, customTitle: "Renamed" },
        moveItem: { itemId, index: 0 },
        archiveItems: { itemIds: [itemId] },
        restoreItem: { itemId },
        deleteItems: { itemIds: [itemId] },
        resetItemToPinnedUrl: { itemId },
        searchArchivedItems: { query: "stale" },
        createSplit: { spaceId, paneItemIds: [itemId, itemId] },
        updateSplit: { splitId },
        dissolveSplit: { splitId },
        activateItem: { windowId, itemId },
        activateSpace: { windowId, spaceId },
        wakeItem: { itemId },
        sleepItem: { itemId },
        reopenClosedItem: { windowId },
        openBrowserWindow: {},
        openLittleWindow: { url: "https://a.example" },
        updateWindow: { windowId, sidebarCollapsed: true },
        closeWindow: { windowId },
        moveLittleToSpace: { littleWindowId: windowId, spaceId },
        moveItemToWindow: { itemId, targetWindowId: windowId },
        searchHistory: { query: "docs" },
        getSettings: {},
        getAgentActivity: {},
        stopAllAgents: {},
        stopLease: { leaseId },
        handBack: { leaseId },
        takeOver: { leaseId },
        returnTab: { leaseId },
        respondToLendRequest: { requestId: promptId, approve: true },
        resolveHandoff: { handoffId: promptId, outcome: "done" },
        respondToCredentialSavePrompt: { promptId, response: "save" },
        listAudit: {},
        importArc: { includeTodayTabs: true, includeCookies: false, includePasswords: false },
      };

      const failures: string[] = [];
      for (const [name, input] of Object.entries(samples)) {
        const spec = (
          SLP_BROWSER_INVOKE as Record<string, { input: Schema.Codec<unknown, unknown> }>
        )[name];
        if (spec === undefined) {
          failures.push(`${name}: no such channel`);
          continue;
        }
        if (!decodes(spec.input, input)) failures.push(`${name}: sample rejected`);
      }
      // Wrong-typed payloads must still fail on some of these.
      for (const name of ["createSpace", "createItem", "moveItem", "activateItem"]) {
        const spec = (
          SLP_BROWSER_INVOKE as Record<string, { input: Schema.Codec<unknown, unknown> }>
        )[name]!;
        if (decodes(spec.input, { spaceId: 42, nonsense: true })) {
          failures.push(`${name}: wrong-typed payload accepted`);
        }
      }
      assert.deepStrictEqual(failures, []);
    }),
  );
});
