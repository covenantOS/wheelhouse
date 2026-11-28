import * as NodeSqlite from "node:sqlite";

import { describe, expect, it } from "vite-plus/test";

import { ActionReceiptStore, GENESIS_RECEIPT_HASH } from "./actionReceipts.ts";
import { PolicyFirewall } from "./policyFirewall.ts";

describe("PolicyFirewall and single-SQLite ActionReceiptStore", () => {
  it("enforces allow, approve, and deny rules with safe defaults", () => {
    const db = new NodeSqlite.DatabaseSync(":memory:");
    try {
      const firewall = new PolicyFirewall({ db });

      expect(
        firewall.evaluate({
          agentId: "agent-1",
          origin: "https://portal.example.com",
          action: "read",
        }).decision,
      ).toBe("allow");

      expect(
        firewall.evaluate({
          agentId: "agent-1",
          origin: "https://portal.example.com",
          action: "submit",
        }).decision,
      ).toBe("approve");

      firewall.setRule({
        originPattern: "portal.example.com",
        action: "submit",
        mode: "allow",
        reason: "User allowed form submits on Portal.",
      });
      expect(
        firewall.evaluate({
          agentId: "agent-1",
          origin: "https://portal.example.com",
          action: "submit",
        }).decision,
      ).toBe("allow");

      firewall.setRule({
        originPattern: "restricted.example.com",
        action: "*",
        mode: "deny",
        reason: "Never touch restricted site.",
      });
      expect(
        firewall.evaluate({
          agentId: "agent-1",
          origin: "https://restricted.example.com",
          action: "read",
        }).decision,
      ).toBe("deny");
    } finally {
      db.close();
    }
  });

  it("hard-blocks banking, payment, and password-manager origins even with a wildcard allow rule", () => {
    const firewall = new PolicyFirewall();
    firewall.setRule({
      originPattern: "*",
      action: "*",
      mode: "allow",
      reason: "Permissive wildcard must never bypass hard-blocked sites.",
    });

    for (const origin of [
      "https://chase.com",
      "https://secure.chase.com/web/auth",
      "https://vault.bitwarden.com",
      "https://my.1password.com",
      "https://checkout.stripe.com/c/pay/cs_123",
      "https://www.paypal.com/checkoutnow",
      "https://pro.coinbase.com",
    ]) {
      const result = firewall.evaluate({
        agentId: "agent-1",
        origin,
        action: "read",
      });
      expect(result.decision).toBe("deny");
      expect(result.hardBlocked).toBe(true);
    }
  });

  it("gates money actions and sensitive control labels until explicit human approval", () => {
    const firewall = new PolicyFirewall();
    firewall.setRule({
      originPattern: "vendor.example.com",
      action: "*",
      mode: "allow",
    });

    const moneyPending = firewall.evaluate({
      agentId: "agent-1",
      origin: "https://vendor.example.com",
      action: "money",
      targetLabel: "Pay $450.00",
    });
    expect(moneyPending.decision).toBe("approve");

    const prompt = firewall.enqueueApproval({
      agentId: "agent-1",
      origin: "https://vendor.example.com",
      action: "money",
      targetLabel: "Pay $450.00",
      summary: moneyPending.reason,
    });
    const resolved = firewall.resolveApproval(prompt.id, true);
    expect(resolved?.approvalToken).toBeTruthy();

    const moneyApproved = firewall.evaluate({
      agentId: "agent-1",
      origin: "https://vendor.example.com",
      action: "money",
      targetLabel: "Pay $450.00",
      approvalToken: resolved!.approvalToken!,
    });
    expect(moneyApproved.decision).toBe("allow");

    // Replaying the same one-use approval token must be rejected.
    const replayDenied = firewall.evaluate({
      agentId: "agent-1",
      origin: "https://vendor.example.com",
      action: "money",
      targetLabel: "Pay $450.00",
      approvalToken: resolved!.approvalToken!,
    });
    expect(replayDenied.decision).not.toBe("allow");

    const deletePrompt = firewall.evaluate({
      agentId: "agent-1",
      origin: "https://vendor.example.com",
      action: "click",
      targetLabel: "Delete Account Permanently",
    });
    expect(deletePrompt.decision).toBe("approve");
  });

  it("enforces instant global and per-session kill-switches and persists across reload", () => {
    const db = new NodeSqlite.DatabaseSync(":memory:");
    try {
      const firewall = new PolicyFirewall({ db });
      firewall.enqueueApproval({
        sessionId: "sess-a",
        agentId: "agent-1",
        origin: "https://portal.example.com",
        action: "submit",
        summary: "Submit invoice",
      });
      expect(firewall.listPendingApprovals()).toHaveLength(1);

      firewall.triggerKillSwitch({ sessionId: "sess-a", reason: "Stopped session A." });
      expect(
        firewall.evaluate({
          sessionId: "sess-a",
          agentId: "agent-1",
          origin: "https://portal.example.com",
          action: "read",
        }),
      ).toMatchObject({ decision: "deny", killSwitchActive: true });

      // Other sessions continue until global kill-switch is triggered.
      expect(
        firewall.evaluate({
          sessionId: "sess-b",
          agentId: "agent-1",
          origin: "https://portal.example.com",
          action: "read",
        }).decision,
      ).toBe("allow");

      firewall.revokeAll("Emergency stop.");
      expect(
        firewall.evaluate({
          sessionId: "sess-b",
          agentId: "agent-1",
          origin: "https://portal.example.com",
          action: "read",
        }),
      ).toMatchObject({ decision: "deny", killSwitchActive: true });
      expect(firewall.listPendingApprovals()).toHaveLength(0);

      // Re-instantiating against the same SQLite connection retains kill-switch state.
      const reloaded = new PolicyFirewall({ db });
      expect(reloaded.getKillSwitchState().globalRevoked).toBe(true);

      reloaded.resetKillSwitch();
      expect(
        reloaded.evaluate({
          sessionId: "sess-b",
          agentId: "agent-1",
          origin: "https://portal.example.com",
          action: "read",
        }).decision,
      ).toBe("allow");
    } finally {
      db.close();
    }
  });

  it("stores hash-chained, redacted receipts in the same SQLite database and detects tampering", () => {
    const db = new NodeSqlite.DatabaseSync(":memory:");
    try {
      // Firewall and Receipts share one DatabaseSync connection with zero worker threads.
      const firewall = new PolicyFirewall({ db });
      const receipts = new ActionReceiptStore(db);

      const evalResult = firewall.evaluate({
        agentId: "agent-1",
        origin: "https://chase.com",
        action: "read",
      });
      const r1 = receipts.append({
        agentId: "agent-1",
        origin: "https://chase.com",
        action: "read",
        toolName: "browser_snapshot",
        decision: evalResult.decision,
        reason: evalResult.reason,
        args: {
          tabId: "tab-1",
          password: "my-bank-password",
          csrfToken: "csrf-xyz",
          cookie: "session=secret",
          cardNumber: "4111-1111-1111-1111",
          otp: "123456",
          safeField: "checking-overview",
        },
        ok: false,
        error: "Blocked by firewall",
      });
      const r2 = receipts.append({
        agentId: "agent-1",
        origin: "https://portal.example.com",
        action: "read",
        toolName: "portal_list",
        decision: "allow",
        reason: "Allowed.",
        args: { page: 1 },
        ok: true,
      });

      expect(r1.prevHash).toBe(GENESIS_RECEIPT_HASH);
      expect(r2.prevHash).toBe(r1.hash);
      expect(r1.argsRedacted).toEqual({ tabId: "tab-1" });
      expect(r1.argsRedacted.password).toBeUndefined();
      expect(r1.argsRedacted.csrfToken).toBeUndefined();
      expect(r1.argsRedacted.cookie).toBeUndefined();
      expect(r1.argsRedacted.cardNumber).toBeUndefined();
      expect(r1.argsRedacted.otp).toBeUndefined();
      expect(r1.argsRedacted.safeField).toBeUndefined();
      expect(r2.argsRedacted).toEqual({ page: 1 });
      expect(receipts.count()).toBe(2);
      expect(receipts.verifyChain()).toEqual({
        valid: true,
        count: 2,
        brokenAtSequence: null,
        headHash: r2.hash,
      });

      db.prepare("UPDATE keystone_action_receipts SET ok = 1 WHERE sequence = 1").run();
      const broken = receipts.verifyChain();
      expect(broken.valid).toBe(false);
      expect(broken.brokenAtSequence).toBe(1);
    } finally {
      db.close();
    }
  });

  it("fails closed on malformed URLs, unsafe schemes, trailing-dot canonicalization, port mismatches, and local/IP targets", () => {
    const firewall = new PolicyFirewall();
    firewall.setRule({
      originPattern: "*",
      action: "*",
      mode: "allow",
      reason: "Overly broad wildcard must not bypass built-in gates.",
    });

    // Malformed URLs and dangerous schemes always deny (even under wildcard).
    for (const bad of [
      "not a url",
      "://missing-scheme",
      "file:///etc/passwd",
      "chrome://settings",
      "chrome-extension://abcdef/popup.html",
      "javascript:alert(1)",
      "data:text/html,<script>1</script>",
      "about:blank",
      "devtools://devtools/bundled/inspector.html",
    ]) {
      expect(firewall.evaluate({ agentId: "agent-1", origin: bad, action: "read" }).decision).toBe(
        "deny",
      );
    }

    // Trailing dots and casing canonicalize before hard-block checks.
    for (const disguised of [
      "https://chase.com./login",
      "https://LOGIN.CHASE.COM..",
      "https://my.1password.com./vault",
      "https://bitwarden.com.:443/",
    ]) {
      expect(
        firewall.evaluate({ agentId: "agent-1", origin: disguised, action: "read" }),
      ).toMatchObject({ decision: "deny", hardBlocked: true });
    }

    // Localhost, loopback, RFC1918, link-local metadata, IPv4-mapped IPv6, and IP literals require an explicit rule.
    for (const localOrIp of [
      "http://localhost:3000",
      "http://127.0.0.1:8080",
      "http://[::1]:8080",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.5/",
      "http://192.168.1.1/",
      "http://[::ffff:127.0.0.1]/",
      "https://8.8.8.8/",
    ]) {
      expect(
        firewall.evaluate({ agentId: "agent-1", origin: localOrIp, action: "read" }),
      ).toMatchObject({ decision: "deny", matchedRuleId: "builtin:local-or-ip" });
    }

    // Exact rule matching respects scheme, host, and port; wildcard subdomain excludes lookalikes.
    const scoped = new PolicyFirewall();
    scoped.setRule({
      originPattern: "https://example.com",
      action: "submit",
      mode: "allow",
    });
    scoped.setRule({
      originPattern: "https://*.acme.example",
      action: "submit",
      mode: "allow",
    });
    scoped.setRule({
      originPattern: "http://127.0.0.1:8080",
      action: "read",
      mode: "allow",
    });

    expect(
      scoped.evaluate({ agentId: "agent-1", origin: "https://example.com", action: "submit" })
        .decision,
    ).toBe("allow");
    expect(
      scoped.evaluate({ agentId: "agent-1", origin: "https://sub.example.com", action: "submit" })
        .decision,
    ).toBe("approve");
    expect(
      scoped.evaluate({ agentId: "agent-1", origin: "http://example.com", action: "submit" })
        .decision,
    ).toBe("approve");
    expect(
      scoped.evaluate({ agentId: "agent-1", origin: "https://example.com:8443", action: "submit" })
        .decision,
    ).toBe("approve");
    expect(
      scoped.evaluate({ agentId: "agent-1", origin: "https://app.acme.example", action: "submit" })
        .decision,
    ).toBe("allow");
    expect(
      scoped.evaluate({ agentId: "agent-1", origin: "https://notacme.example", action: "submit" })
        .decision,
    ).toBe("approve");
    expect(
      scoped.evaluate({
        agentId: "agent-1",
        origin: "http://127.0.0.1:8080/health",
        action: "read",
      }).decision,
    ).toBe("allow");
    expect(
      scoped.evaluate({
        agentId: "agent-1",
        origin: "http://127.0.0.1:9090/health",
        action: "read",
      }).decision,
    ).toBe("deny");
  });

  it("binds one-use approval tokens to origin, action, target, operationHash, and session", () => {
    const firewall = new PolicyFirewall();
    const prompt = firewall.enqueueApproval({
      sessionId: "sess-1",
      agentId: "agent-1",
      origin: "https://vendor.example.com",
      action: "submit",
      summary: "Submit order #44",
      target: "#place-order",
      operationHash: "sha256:op-44",
    });
    const issued = firewall.resolveApproval(prompt.id, true);
    const token = issued!.approvalToken!;

    // Mismatched origin, action, target, operationHash, or session must not consume or allow.
    expect(
      firewall.evaluate({
        sessionId: "sess-1",
        agentId: "agent-1",
        origin: "https://evil.example.com",
        action: "submit",
        target: "#place-order",
        operationHash: "sha256:op-44",
        approvalToken: token,
      }).decision,
    ).toBe("approve");
    expect(
      firewall.evaluate({
        sessionId: "sess-1",
        agentId: "agent-1",
        origin: "https://vendor.example.com",
        action: "money",
        target: "#place-order",
        operationHash: "sha256:op-44",
        approvalToken: token,
      }).decision,
    ).toBe("approve");
    expect(
      firewall.evaluate({
        sessionId: "sess-1",
        agentId: "agent-1",
        origin: "https://vendor.example.com",
        action: "submit",
        target: "#different-btn",
        operationHash: "sha256:op-44",
        approvalToken: token,
      }).decision,
    ).toBe("approve");
    expect(
      firewall.evaluate({
        sessionId: "sess-1",
        agentId: "agent-1",
        origin: "https://vendor.example.com",
        action: "submit",
        target: "#place-order",
        operationHash: "sha256:wrong",
        approvalToken: token,
      }).decision,
    ).toBe("approve");
    expect(
      firewall.evaluate({
        sessionId: "sess-other",
        agentId: "agent-1",
        origin: "https://vendor.example.com",
        action: "submit",
        target: "#place-order",
        operationHash: "sha256:op-44",
        approvalToken: token,
      }).decision,
    ).toBe("approve");

    // Exact match consumes the token once, then replays fail.
    expect(
      firewall.evaluate({
        sessionId: "sess-1",
        agentId: "agent-1",
        origin: "https://vendor.example.com",
        action: "submit",
        target: "#place-order",
        operationHash: "sha256:op-44",
        approvalToken: token,
      }).decision,
    ).toBe("allow");
    expect(
      firewall.evaluate({
        sessionId: "sess-1",
        agentId: "agent-1",
        origin: "https://vendor.example.com",
        action: "submit",
        target: "#place-order",
        operationHash: "sha256:op-44",
        approvalToken: token,
      }).decision,
    ).toBe("approve");

    // Kill-switch revokes unused tokens for the session.
    const prompt2 = firewall.enqueueApproval({
      sessionId: "sess-2",
      agentId: "agent-1",
      origin: "https://vendor.example.com",
      action: "submit",
      summary: "Submit order #45",
      target: "#save",
      operationHash: "sha256:op-45",
    });
    const token2 = firewall.resolveApproval(prompt2.id, true)!.approvalToken!;
    firewall.triggerKillSwitch({ sessionId: "sess-2" });
    firewall.resetKillSwitch({ sessionId: "sess-2" });
    expect(
      firewall.evaluate({
        sessionId: "sess-2",
        agentId: "agent-1",
        origin: "https://vendor.example.com",
        action: "submit",
        target: "#save",
        operationHash: "sha256:op-45",
        approvalToken: token2,
      }).decision,
    ).toBe("approve");
  });

  it("detects receipt tail truncation, full wipe, and missing checkpoint in both O(1) summary and full verify", () => {
    const db = new NodeSqlite.DatabaseSync(":memory:");
    try {
      const receipts = new ActionReceiptStore(db);
      const r1 = receipts.append({
        agentId: "agent-1",
        origin: "https://portal.example.com",
        action: "read",
        toolName: "list",
        decision: "allow",
        reason: "ok",
        ok: true,
      });
      receipts.append({
        agentId: "agent-1",
        origin: "https://portal.example.com",
        action: "read",
        toolName: "detail",
        decision: "allow",
        reason: "ok",
        ok: true,
      });

      expect(receipts.getIntegritySummary().valid).toBe(true);
      expect(receipts.verifyChain().valid).toBe(true);

      // Tail truncation (deleting latest row) must fail both summary, verify, AND refuse subsequent appends.
      db.prepare("DELETE FROM keystone_action_receipts WHERE sequence = 2").run();
      expect(receipts.getIntegritySummary().valid).toBe(false);
      expect(receipts.verifyChain().valid).toBe(false);
      expect(() =>
        receipts.append({
          agentId: "agent-1",
          origin: "https://portal.example.com",
          action: "read",
          toolName: "forged",
          decision: "allow",
          reason: "forged",
          ok: true,
        }),
      ).toThrow(/tamper detected/i);

      // Full wipe must fail because checkpoint records last_sequence = 2, and append must also fail closed.
      db.prepare("DELETE FROM keystone_action_receipts").run();
      expect(receipts.getIntegritySummary().valid).toBe(false);
      expect(receipts.verifyChain().valid).toBe(false);
      expect(() =>
        receipts.append({
          agentId: "agent-1",
          origin: "https://portal.example.com",
          action: "read",
          toolName: "forged_after_wipe",
          decision: "allow",
          reason: "forged",
          ok: true,
        }),
      ).toThrow(/tamper detected/i);

      // Deleting checkpoint while a row exists must also fail closed on summary, verify, and append.
      db.prepare(
        `INSERT INTO keystone_action_receipts (
          sequence, id, timestamp, session_id, agent_id, origin, action, tool_name,
          decision, reason, args_redacted, ok, error, prev_hash, hash
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        r1.sequence,
        r1.id,
        r1.timestamp,
        r1.sessionId,
        r1.agentId,
        r1.origin,
        r1.action,
        r1.toolName,
        r1.decision,
        r1.reason,
        JSON.stringify(r1.argsRedacted),
        1,
        null,
        r1.prevHash,
        r1.hash,
      );
      db.prepare("DELETE FROM keystone_receipt_checkpoint").run();
      expect(receipts.getIntegritySummary().valid).toBe(false);
      expect(receipts.verifyChain().valid).toBe(false);
      expect(() =>
        receipts.append({
          agentId: "agent-1",
          origin: "https://portal.example.com",
          action: "read",
          toolName: "forged_no_cp",
          decision: "allow",
          reason: "forged",
          ok: true,
        }),
      ).toThrow(/tamper detected/i);
    } finally {
      db.close();
    }
  });

  it("returns consumedGrant ONLY when an approval token was genuinely verified and consumed", () => {
    const firewall = new PolicyFirewall();
    const readWithBogusToken = firewall.evaluate({
      agentId: "agent-1",
      origin: "https://portal.example.com",
      action: "read",
      approvalToken: "aprt_fake_token",
    });
    expect(readWithBogusToken.decision).toBe("allow");
    expect(readWithBogusToken.consumedGrant).toBeNull();
    expect(readWithBogusToken.policyRevision).toMatch(/^pol_[0-9a-f]{16}$/);

    const prompt = firewall.enqueueApproval({
      sessionId: "sess-1",
      agentId: "agent-1",
      origin: "https://portal.example.com",
      action: "submit",
      summary: "Submit ticket",
      target: "#save",
      operationHash: "sha256:submit-1",
    });
    const token = firewall.resolveApproval(prompt.id, true)!.approvalToken!;

    const consumed = firewall.evaluate({
      sessionId: "sess-1",
      agentId: "agent-1",
      origin: "https://portal.example.com",
      action: "submit",
      target: "#save",
      operationHash: "sha256:submit-1",
      approvalToken: token,
    });
    expect(consumed.decision).toBe("allow");
    expect(consumed.consumedGrant).toMatchObject({
      origin: "https://portal.example.com",
      action: "submit",
      operationHash: "sha256:submit-1",
      sessionId: "sess-1",
    });
    expect(consumed.consumedGrant?.grantId).toMatch(/^grant_[0-9a-f]{24}$/);
  });

  it("rejects empty or whitespace operationHash bindings at enqueue and on approval grants fail-closed", () => {
    const db = new NodeSqlite.DatabaseSync(":memory:");
    try {
      const firewall = new PolicyFirewall({ db });
      // Explicitly blank or whitespace-only operationHash MUST reject fail-closed at enqueue.
      expect(() =>
        firewall.enqueueApproval({
          sessionId: "sess-blank",
          agentId: "agent-1",
          origin: "https://portal.example.com",
          action: "submit",
          summary: "Submit with empty explicit hash",
          target: "#save",
          operationHash: "",
        }),
      ).toThrow(/operationHash/);
      expect(() =>
        firewall.enqueueApproval({
          sessionId: "sess-blank",
          agentId: "agent-1",
          origin: "https://portal.example.com",
          action: "submit",
          summary: "Submit with whitespace explicit hash",
          target: "#save",
          operationHash: "   ",
        }),
      ).toThrow(/operationHash/);
      expect(() =>
        firewall.enqueueApproval({
          sessionId: "sess-blank",
          agentId: "agent-1",
          origin: "https://portal.example.com",
          action: "submit",
          summary: "Submit with null explicit hash",
          target: "#save",
          operationHash: null,
        }),
      ).toThrow(/operationHash/);

      // Omitting operationHash (undefined) derives a canonical non-empty hash.
      const prompt = firewall.enqueueApproval({
        sessionId: "sess-blank",
        agentId: "agent-1",
        origin: "https://portal.example.com",
        action: "submit",
        summary: "Submit with default derived hash",
        target: "#save",
      });
      expect(prompt.operationHash).toBeDefined();
      expect(prompt.operationHash!.trim().length).toBeGreaterThan(0);

      const resolved = firewall.resolveApproval(prompt.id, true)!;
      const approvalToken = resolved.approvalToken!;

      // Evaluating with blank/whitespace operationHash must NOT match or consume the token.
      const evalWhitespace = firewall.evaluate({
        sessionId: "sess-blank",
        agentId: "agent-1",
        origin: "https://portal.example.com",
        action: "submit",
        target: "#save",
        operationHash: "   ",
        approvalToken,
      });
      expect(evalWhitespace.decision).toBe("approve");
      expect(evalWhitespace.consumedGrant).toBeNull();

      // Token remains intact and redeems ONLY with its exact canonical operationHash.
      const evalValid = firewall.evaluate({
        sessionId: "sess-blank",
        agentId: "agent-1",
        origin: "https://portal.example.com",
        action: "submit",
        target: "#save",
        operationHash: prompt.operationHash!,
        approvalToken,
      });
      expect(evalValid.decision).toBe("allow");
      expect(evalValid.consumedGrant?.operationHash).toBe(prompt.operationHash);

      // Pending prompt with missing/blank operationHash cannot mint an approval token on resolveApproval.
      const corruptPrompt = firewall.enqueueApproval({
        sessionId: "sess-blank",
        agentId: "agent-1",
        origin: "https://portal.example.com",
        action: "submit",
        summary: "Corrupt prompt",
        target: "#save",
      });
      (
        firewall as unknown as { pendingApprovals: Map<string, { operationHash?: string }> }
      ).pendingApprovals.set(corruptPrompt.id, { ...corruptPrompt, operationHash: "" });
      expect(firewall.resolveApproval(corruptPrompt.id, true)?.approvalToken).toBeNull();
    } finally {
      db.close();
    }
  });
});
