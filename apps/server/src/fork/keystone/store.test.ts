import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { activeAreaDatabaseStats, KEYSTONE_DATABASE_FILE, openAreaSql } from "../areaDatabase.ts";
import {
  GENESIS_RECEIPT_HASH,
  KEYSTONE_STORE_MIGRATIONS,
  makeKeystoneStore,
  redactReceiptArgs,
} from "./store.ts";

describe("consolidated single-SQLite store and Keystone receipts", () => {
  it.effect(
    "shares one wheelhouse-keystone.sqlite handle across all Wave 2 areas with zero worker threads",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped();
        const sharedFile = path.join(dir, "slp-browser", KEYSTONE_DATABASE_FILE);

        const areas = [
          "approvals",
          "human",
          "perception",
          "prefs",
          "runs",
          "secrets",
          "siteTools",
          "sync",
          "keystone",
        ] as const;

        yield* Effect.scoped(
          Effect.gen(function* () {
            for (const area of areas) {
              if (area === "keystone") {
                yield* openAreaSql(sharedFile, KEYSTONE_STORE_MIGRATIONS, area);
              } else {
                yield* openAreaSql(
                  sharedFile,
                  [
                    {
                      version: 1,
                      sql: `CREATE TABLE IF NOT EXISTS probe_${area} (id TEXT PRIMARY KEY)`,
                    },
                  ],
                  area,
                );
              }
            }

            const stats = activeAreaDatabaseStats();
            expect(stats.openDatabases).toBe(1);
            expect(stats.activeWorkerThreads).toBe(0);
            expect(stats.totalHandles).toBe(areas.length);
            expect(stats.areas).toEqual([...areas].toSorted());

            const entries = yield* fs.readDirectory(path.join(dir, "slp-browser"));
            const sqliteFiles = entries.filter((name) => name.endsWith(".sqlite"));
            expect(sqliteFiles).toEqual([KEYSTONE_DATABASE_FILE]);
          }),
        );

        expect(activeAreaDatabaseStats().openDatabases).toBe(0);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "redacts secrets before storage, maintains a tamper-evident SHA-256 chain, and detects edits",
    () =>
      Effect.gen(function* () {
        const sql = yield* openAreaSql(":memory:", KEYSTONE_STORE_MIGRATIONS, "keystone");
        const store = makeKeystoneStore(sql);

        const first = yield* store.appendReceipt({
          sessionId: "sess-1",
          agentId: "agent-1",
          origin: "https://portal.example.com",
          action: "fill",
          toolName: "portal_login",
          decision: "approve",
          reason: "Approved by user.",
          args: {
            tabId: "tab-1",
            scriptName: "portal_login",
            stepCount: 2,
            paramKeys: ["subject", "password", "priority"],
            username: "ops@example.com",
            password: "SuperSecretPassword!",
            cookie: "sid=secret-cookie-value",
            authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature1234",
            nested: {
              otp: "847291",
              note: "Card 4532 0151 1283 0366 used",
            },
          },
          ok: true,
        });

        expect(first.prevHash).toBe(GENESIS_RECEIPT_HASH);
        expect(first.argsRedacted).toEqual({
          tabId: "tab-1",
          scriptName: "portal_login",
          stepCount: 2,
          paramKeys: ["subject", "priority"],
        });
        expect(first.argsRedacted.username).toBeUndefined();
        expect(first.argsRedacted.password).toBeUndefined();
        expect(first.argsRedacted.cookie).toBeUndefined();
        expect(first.argsRedacted.authorization).toBeUndefined();
        expect(first.argsRedacted.nested).toBeUndefined();
        expect(JSON.stringify(first.argsRedacted)).not.toContain("SuperSecretPassword");
        expect(JSON.stringify(first.argsRedacted)).not.toContain("4532 0151");
        expect(JSON.stringify(first.argsRedacted)).not.toContain("eyJhbGciOi");

        const second = yield* store.appendReceipt({
          sessionId: "sess-1",
          agentId: "agent-1",
          origin: "https://portal.example.com",
          action: "click",
          toolName: "portal_submit",
          decision: "allow",
          reason: "Allowed.",
          args: { target: "#save", freeText: "Send invoice to Bob" },
          ok: true,
        });
        expect(second.prevHash).toBe(first.hash);
        expect(second.argsRedacted).toEqual({ target: "#save" });

        const validCheck = yield* store.verifyReceiptChain();
        expect(validCheck).toEqual({
          valid: true,
          count: 2,
          brokenAtSequence: null,
          headHash: second.hash,
        });

        // Tamper directly with row 1 in SQLite and verify chain breaks immediately.
        yield* sql`UPDATE keystone_action_receipts SET reason = 'Tampered' WHERE sequence = 1`;
        const tamperedCheck = yield* store.verifyReceiptChain();
        expect(tamperedCheck.valid).toBe(false);
        expect(tamperedCheck.brokenAtSequence).toBe(1);

        // Tail truncation and full wipe must fail summary, full verify, AND reject subsequent appends fail-closed.
        const freshSql = yield* openAreaSql(":memory:", KEYSTONE_STORE_MIGRATIONS, "keystone");
        const freshStore = makeKeystoneStore(freshSql);
        yield* freshStore.appendReceipt({
          agentId: "agent-1",
          origin: "https://portal.example.com",
          action: "read",
          toolName: "first",
          decision: "allow",
          reason: "ok",
          args: {},
          ok: true,
        });
        const r2 = yield* freshStore.appendReceipt({
          agentId: "agent-1",
          origin: "https://portal.example.com",
          action: "read",
          toolName: "second",
          decision: "allow",
          reason: "ok",
          args: {},
          ok: true,
        });
        expect((yield* freshStore.getReceiptIntegritySummary()).valid).toBe(true);
        yield* freshSql`DELETE FROM keystone_action_receipts WHERE sequence = 2`;
        expect((yield* freshStore.getReceiptIntegritySummary()).valid).toBe(false);
        expect((yield* freshStore.verifyReceiptChain()).valid).toBe(false);

        const appendAfterTruncate = yield* freshStore
          .appendReceipt({
            agentId: "agent-1",
            origin: "https://portal.example.com",
            action: "read",
            toolName: "forged",
            decision: "allow",
            reason: "forged",
            args: {},
            ok: true,
          })
          .pipe(Effect.flip);
        expect(appendAfterTruncate.message).toContain("tamper detected");
        // Checkpoint must remain intact and NOT overwritten.
        const cpAfterTruncate = yield* freshSql<{ last_sequence: number; head_hash: string }>`
          SELECT last_sequence, head_hash FROM keystone_receipt_checkpoint WHERE id = 'head'
        `;
        expect(cpAfterTruncate).toEqual([{ last_sequence: 2, head_hash: r2.hash }]);

        yield* freshSql`DELETE FROM keystone_action_receipts`;
        expect((yield* freshStore.getReceiptIntegritySummary()).valid).toBe(false);
        expect((yield* freshStore.verifyReceiptChain()).valid).toBe(false);
        const appendAfterWipe = yield* freshStore
          .appendReceipt({
            agentId: "agent-1",
            origin: "https://portal.example.com",
            action: "read",
            toolName: "forged_after_wipe",
            decision: "allow",
            reason: "forged",
            args: {},
            ok: true,
          })
          .pipe(Effect.flip);
        expect(appendAfterWipe.message).toContain("tamper detected");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("persists policy rules, kill-switch state, and taught tools in one SQLite store", () =>
    Effect.gen(function* () {
      const sql = yield* openAreaSql(":memory:", KEYSTONE_STORE_MIGRATIONS, "keystone");
      const store = makeKeystoneStore(sql);

      const rule = yield* store.upsertRule({
        originPattern: "crm.example.com",
        action: "click",
        mode: "allow",
        reason: "Trusted CRM.",
      });
      const allRules = yield* store.listRules();
      expect(allRules.filter((r) => !r.builtIn).map((r) => r.id)).toEqual([rule.id]);
      expect(
        allRules.some((r) => r.builtIn && r.originPattern === "chase.com" && r.mode === "deny"),
      ).toBe(true);

      const stopped = yield* store.triggerKillSwitch({
        sessionId: "sess-42",
        reason: "User pressed Stop.",
      });
      expect(stopped.revokedSessions).toContain("sess-42");

      const globalStopped = yield* store.triggerKillSwitch({ reason: "Global stop." });
      expect(globalStopped.globalRevoked).toBe(true);

      const reset = yield* store.resetKillSwitch();
      expect(reset.globalRevoked).toBe(false);
      expect(reset.revokedSessions).toEqual([]);

      yield* store.saveTaughtTool("https://crm.example.com", {
        version: 1,
        name: "crm_open_customer",
        description: "Open customer record in CRM.",
        risk: "read",
        startUrl: "https://crm.example.com/customers",
        domains: ["crm.example.com"],
        params: [],
        steps: [
          {
            op: "extract",
            name: "customers",
            selector: "table tr",
            list: true,
            limit: 50,
          },
        ],
        doc: "Taught in Wheelhouse.",
        source: "shown",
      });

      const tools = yield* store.listTaughtTools();
      expect(tools.map((tool) => tool.name)).toEqual(["crm_open_customer"]);

      // Shared server authority enforces origin canonicalization, local/IP gate, and one-use approval tokens.
      const bankDenied = yield* store.evaluatePolicy({
        agentId: "agent-1",
        origin: "https://chase.com./login",
        action: "read",
      });
      expect(bankDenied.result.decision).toBe("deny");
      expect(bankDenied.result.hardBlocked).toBe(true);

      const localDenied = yield* store.evaluatePolicy({
        agentId: "agent-1",
        origin: "http://169.254.169.254/latest/meta-data",
        action: "read",
      });
      expect(localDenied.result.decision).toBe("deny");

      const prompt = yield* store.enqueueApproval({
        sessionId: "sess-pay",
        agentId: "agent-1",
        origin: "https://crm.example.com",
        action: "money",
        summary: "Pay invoice #77",
        target: "#pay-now",
      });
      const resolved = yield* store.resolveApproval(prompt.id, true);
      expect(resolved.ok).toBe(true);
      expect(resolved.approvalToken).toBeTruthy();

      const allowedOnce = yield* store.evaluatePolicy({
        sessionId: "sess-pay",
        agentId: "agent-1",
        origin: "https://crm.example.com",
        action: "money",
        target: "#pay-now",
        approvalToken: resolved.approvalToken!,
      });
      expect(allowedOnce.result.decision).toBe("allow");
      expect(allowedOnce.result.consumedGrant).toMatchObject({
        origin: "https://crm.example.com",
        action: "money",
        sessionId: "sess-pay",
      });
      expect(allowedOnce.result.policyRevision).toMatch(/^pol_[0-9a-f]{16}$/);

      // Unverified token supplied on an allow decision must NEVER produce a consumedGrant.
      const allowWithBogusToken = yield* store.evaluatePolicy({
        sessionId: "sess-pay",
        agentId: "agent-1",
        origin: "https://crm.example.com",
        action: "read",
        approvalToken: "aprt_bogus_unverified_token",
      });
      expect(allowWithBogusToken.result.decision).toBe("allow");
      expect(allowWithBogusToken.result.consumedGrant).toBeNull();

      const replayBlocked = yield* store.evaluatePolicy({
        sessionId: "sess-pay",
        agentId: "agent-1",
        origin: "https://crm.example.com",
        action: "money",
        target: "#pay-now",
        approvalToken: resolved.approvalToken!,
      });
      expect(replayBlocked.result.decision).toBe("approve");
      expect(replayBlocked.result.consumedGrant).toBeNull();
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it("projects receipt args through a strict allowlist, dropping unknown keys and free-text secrets", () => {
    const cleaned = redactReceiptArgs({
      tabId: "tab-7",
      scriptName: "invoice_sync",
      stepCount: 4,
      target: "#submit-order",
      message:
        "Header Bearer abcdef1234567890 and token kb_1234567890123456789012345678901234567890",
      otpLink: "otpauth://totp/Example:user?secret=JBSWY3DPEHPK3PXP",
      summary: "Free text with SSN 123-45-6789",
      targetLabel: "Pay $450 to John Smith",
    });
    expect(cleaned).toEqual({
      tabId: "tab-7",
      scriptName: "invoice_sync",
      stepCount: 4,
      target: "#submit-order",
    });
    expect(cleaned.message).toBeUndefined();
    expect(cleaned.otpLink).toBeUndefined();
    expect(cleaned.summary).toBeUndefined();
    expect(cleaned.targetLabel).toBeUndefined();
  });

  it.effect(
    "serves O(1) checkpoint receipt counts without COUNT(*) scans and bounds routine rules and approvals to <= 100",
    () =>
      Effect.gen(function* () {
        const sql = yield* openAreaSql(":memory:", KEYSTONE_STORE_MIGRATIONS, "keystone");
        const store = makeKeystoneStore(sql);

        for (let i = 0; i < 120; i += 1) {
          yield* store.upsertRule({
            id: `rule_bulk_${i}`,
            originPattern: `site-${i}.example.com`,
            action: "click",
            mode: "allow",
            reason: `Rule ${i}`,
          });
          yield* store.enqueueApproval({
            agentId: "agent-1",
            origin: `https://site-${i}.example.com`,
            action: "submit",
            summary: `Approval ${i}`,
            target: `#btn-${i}`,
          });
        }

        const boundedRules = yield* store.listRules(150);
        const boundedApprovals = yield* store.listPendingApprovals(150);
        expect(boundedRules.length).toBeLessThanOrEqual(100);
        expect(boundedApprovals.length).toBeLessThanOrEqual(100);
        expect((yield* store.listRules(10)).length).toBe(10);
        expect((yield* store.listPendingApprovals(15)).length).toBe(15);

        // Verify getReceiptIntegritySummary reads count from checkpoint (O(1)) without executing COUNT(*).
        yield* store.appendReceipt({
          agentId: "agent-1",
          origin: "https://portal.example.com",
          action: "read",
          toolName: "r1",
          decision: "allow",
          reason: "ok",
          ok: true,
        });
        yield* store.appendReceipt({
          agentId: "agent-1",
          origin: "https://portal.example.com",
          action: "read",
          toolName: "r2",
          decision: "allow",
          reason: "ok",
          ok: true,
        });
        const executedQueries: string[] = [];
        const trackedSql = new Proxy(sql, {
          apply(target, thisArg, argArray) {
            const strings = argArray[0] as TemplateStringsArray | undefined;
            if (Array.isArray(strings)) executedQueries.push(strings.join("?"));
            return Reflect.apply(target, thisArg, argArray);
          },
        });
        const trackedStore = makeKeystoneStore(trackedSql);
        const summary = yield* trackedStore.getReceiptIntegritySummary();
        expect(summary.valid).toBe(true);
        expect(summary.count).toBe(2);
        expect(executedQueries.some((q) => /count\s*\(/i.test(q))).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "transactionally imports per-desktop deny rules and kill-switch revocations while preserving conflicting rules",
    () =>
      Effect.gen(function* () {
        const sql = yield* openAreaSql(":memory:", KEYSTONE_STORE_MIGRATIONS, "keystone");
        const store = makeKeystoneStore(sql);

        // Pre-existing non-deny rule with colliding ID must be preserved, while imported deny rule under legacy:<sourceId>:<id> wins evaluation.
        yield* store.upsertRule({
          id: "rule_deny_billing",
          originPattern: "billing.example.com",
          action: "*",
          mode: "allow",
          reason: "Default allow before upgrade",
        });

        const importedA = yield* store.importLegacyDesktopState({
          sourceId: "desktop-a",
          rules: [
            {
              id: "rule_deny_billing",
              originPattern: "billing.example.com",
              action: "*",
              mode: "deny",
              reason: "User blocked billing before upgrade.",
              updatedAt: "2026-11-27T20:00:00.000Z" as never,
            },
          ],
          killSwitch: {
            globalRevoked: false,
            revokedSessions: ["sess-revoked-legacy"],
            reason: "Revoked on desktop A before upgrade.",
            updatedAt: "2026-11-27T20:05:00.000Z" as never,
          },
        });
        expect(importedA).toEqual({
          sourceId: "desktop-a",
          completed: true,
          alreadyCompleted: false,
          importedRuleCount: 1,
          killSwitchMerged: true,
        });

        // Both original rule and qualified imported rule exist cleanly without overwrite/data loss.
        const allRules = yield* store.listRules(100);
        expect(allRules.some((r) => r.id === "rule_deny_billing" && r.mode === "allow")).toBe(true);
        expect(
          allRules.some((r) => r.id === "legacy:desktop-a:rule_deny_billing" && r.mode === "deny"),
        ).toBe(true);

        const billingDenied = yield* store.evaluatePolicy({
          agentId: "agent-1",
          origin: "https://billing.example.com/invoices",
          action: "read",
        });
        expect(billingDenied.result.decision).toBe("deny");

        const sessionDenied = yield* store.evaluatePolicy({
          sessionId: "sess-revoked-legacy",
          agentId: "agent-1",
          origin: "https://portal.example.com",
          action: "read",
        });
        expect(sessionDenied.result.decision).toBe("deny");
        expect(sessionDenied.result.killSwitchActive).toBe(true);

        // Repeat call for desktop-a sees its per-source completion marker and is a no-op.
        const repeatA = yield* store.importLegacyDesktopState({
          sourceId: "desktop-a",
          rules: [],
          killSwitch: {
            globalRevoked: true,
            revokedSessions: [],
            reason: "Ignored after desktop-a marker",
            updatedAt: "2026-11-27T20:10:00.000Z" as never,
          },
        });
        expect(repeatA.alreadyCompleted).toBe(true);
        expect(repeatA.completed).toBe(true);
        expect((yield* store.getKillSwitch()).globalRevoked).toBe(false);

        // Second distinct desktop sourceId STILL imports its rules and revocations cleanly.
        const importedB = yield* store.importLegacyDesktopState({
          sourceId: "desktop-b",
          rules: [
            {
              id: "rule_deny_billing",
              originPattern: "payroll.example.com",
              action: "submit",
              mode: "deny",
              reason: "Desktop B blocked payroll submit.",
              updatedAt: "2026-11-27T20:12:00.000Z" as never,
            },
          ],
          killSwitch: {
            globalRevoked: false,
            revokedSessions: ["sess-desktop-b"],
            reason: "Revoked on desktop B.",
            updatedAt: "2026-11-27T20:12:00.000Z" as never,
          },
        });
        expect(importedB).toEqual({
          sourceId: "desktop-b",
          completed: true,
          alreadyCompleted: false,
          importedRuleCount: 1,
          killSwitchMerged: true,
        });
        expect(
          (yield* store.evaluatePolicy({
            agentId: "agent-1",
            origin: "https://payroll.example.com/run",
            action: "submit",
          })).result.decision,
        ).toBe("deny");
        expect(
          (yield* store.evaluatePolicy({
            sessionId: "sess-desktop-b",
            agentId: "agent-1",
            origin: "https://portal.example.com",
            action: "read",
          })).result.killSwitchActive,
        ).toBe(true);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "rejects explicitly blank operationHash at enqueue and legacy empty grants fail-closed",
    () =>
      Effect.gen(function* () {
        const sql = yield* openAreaSql(":memory:", KEYSTONE_STORE_MIGRATIONS, "keystone");
        const store = makeKeystoneStore(sql);

        // Explicitly blank, whitespace-only, or null operationHash MUST fail closed at enqueue.
        for (const badHash of ["", "   ", null] as const) {
          const err = yield* store
            .enqueueApproval({
              sessionId: "sess-1",
              agentId: "agent-1",
              origin: "https://portal.example.com",
              action: "submit",
              summary: "Submit with blank hash",
              target: "#save",
              operationHash: badHash,
            })
            .pipe(Effect.flip);
          expect(err.message).toContain("operationHash");
        }

        // Omitting operationHash derives a canonical non-empty hash.
        const derivedPrompt = yield* store.enqueueApproval({
          sessionId: "sess-1",
          agentId: "agent-1",
          origin: "https://portal.example.com",
          action: "submit",
          summary: "Submit with derived hash",
          target: "#save",
        });
        expect(derivedPrompt.operationHash?.trim().length).toBeGreaterThan(0);

        // Direct legacy row in keystone_approval_tokens with empty operation_hash must NEVER match.
        const nowMs = yield* Clock.currentTimeMillis;
        yield* sql`
          INSERT INTO keystone_approval_tokens (token, origin, action, target, operation_hash, session_id, expires_at_ms)
          VALUES ('aprt_empty', 'https://portal.example.com', 'submit', '#save', '', 'sess-1', ${nowMs + 60_000})
        `;
        const deniedEmpty = yield* store.evaluatePolicy({
          sessionId: "sess-1",
          agentId: "agent-1",
          origin: "https://portal.example.com",
          action: "submit",
          target: "#save",
          operationHash: "sha256:op-1",
          approvalToken: "aprt_empty",
        });
        expect(deniedEmpty.result.decision).toBe("approve");
        expect(deniedEmpty.result.consumedGrant ?? null).toBeNull();

        // Direct legacy pending approval missing operation_hash must fail closed on resolveApproval.
        yield* sql`
          INSERT INTO keystone_pending_approvals (
            id, session_id, agent_id, origin, action, summary, target_label, target, operation_hash, amount_label, created_at
          ) VALUES (
            'appr_missing_hash', 'sess-1', 'agent-1', 'https://portal.example.com', 'submit', 'Missing hash', '#save', '#save', '', NULL, '2026-11-27T20:00:00.000Z'
          )
        `;
        const resolved = yield* store.resolveApproval("appr_missing_hash", true);
        expect(resolved.ok).toBe(false);
        expect(resolved.approvalToken).toBeNull();
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
