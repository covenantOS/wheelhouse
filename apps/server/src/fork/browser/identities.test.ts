import { describe, expect, it } from "@effect/vitest";
import type { AgentLeaseId, OutsideClientId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { McpSchema } from "effect/ai";
import * as Scheduler from "effect/Scheduler";
import * as TestClock from "effect/testing/TestClock";
import * as Duration from "effect/Duration";

import { UNNAMED_MCP_CLIENT } from "../../mcp/McpInvocationContext.ts";
import { AgentControl } from "./agents/AgentControl.ts";
import { AGENT_IDENTITY_TICKET_TTL_MS, AgentIdentities } from "./agents/identities.ts";
import {
  approveSession,
  clientsFor,
  connectFakeDesktop,
  connectFakeHost,
  inventory,
  layerHarness,
  makeRecorder,
  outsideScope,
} from "./agents/testkit.ts";

const run = <E, R>(body: Effect.Effect<void, E, R>) => {
  const recorder = makeRecorder();
  return Effect.gen(function* () {
    yield* connectFakeHost(recorder);
    yield* connectFakeDesktop(recorder, inventory());
    yield* body;
  }).pipe(Effect.provide(layerHarness(recorder)));
};

const lewis = outsideScope("session-lewis", "full-access", "Claude Code");
const laptop = outsideScope("session-laptop", "full-access", "Claude Code");

describe("outside agents are the identities the approver tied them to", () => {
  it.effect("two approved harnesses with the same name are two agents, and Stop stops one", () =>
    run(
      Effect.gen(function* () {
        const control = yield* AgentControl;
        const clients = yield* clientsFor;
        const onLewis = yield* approveSession(lewis, { machine: "Lewis" });
        const onLaptop = yield* approveSession(laptop, { machine: "Laptop" });
        expect(onLewis).not.toBe(onLaptop);
        const lent = yield* clients(lewis).call("browser_request_tab", {
          item: "current",
          mode: "act",
        });
        expect(lent.ok).toBe(true);
        const seen = yield* clients(laptop).call("browser_tabs", {});
        expect((seen.value as { items: ReadonlyArray<unknown> }).items[0]).toMatchObject({
          leasedToCaller: false,
          leasedBy: { label: "Claude Code on Lewis" },
        });
        yield* control.stopLease((lent.value as { leaseId: AgentLeaseId }).leaseId);
        expect((yield* clients(lewis).call("browser_tabs", {})).code).toBe("stopped_by_user");
        expect((yield* clients(laptop).call("browser_tabs", {})).ok).toBe(true);
        const grants = yield* control.listGrants;
        expect(grants.map((grant) => [grant.machine, grant.state])).toEqual([
          ["Lewis", "stopped"],
          ["Laptop", "active"],
        ]);
      }),
    ),
  );

  it.effect("a harness that signs in again as its stopped identity stays stopped", () =>
    run(
      Effect.gen(function* () {
        const control = yield* AgentControl;
        const clients = yield* clientsFor;
        const clientId = (yield* approveSession(lewis, { machine: "Lewis" }))!;
        const lent = yield* clients(lewis).call("browser_request_tab", {
          item: "current",
          mode: "act",
        });
        yield* control.stopLease((lent.value as { leaseId: AgentLeaseId }).leaseId);
        const again = outsideScope("session-lewis-new-port", "full-access", "Claude Code");
        yield* approveSession(again, { clientId });
        expect((yield* clients(again, false).call("browser_tabs", {})).code).toBe(
          "stopped_by_user",
        );
        yield* control.resumeGrant(clientId as OutsideClientId);
        expect((yield* clients(again, false).call("browser_tabs", {})).ok).toBe(true);
      }),
    ),
  );

  it.effect("a sign-in nobody tied to an agent gets no access until the user allows it", () =>
    run(
      Effect.gen(function* () {
        const control = yield* AgentControl;
        const clients = yield* clientsFor;
        yield* approveSession(lewis, { machine: "Lewis" });
        const stranger = outsideScope("session-unknown", "full-access", "Claude Code");
        expect((yield* clients(stranger, false).call("browser_tabs", {})).code).toBe(
          "stopped_by_user",
        );
        const unconfirmed = (yield* control.listGrants).find((grant) => grant.machine === null)!;
        expect(unconfirmed).toMatchObject({
          clientName: "Claude Code",
          state: "stopped",
          awaitingApproval: true,
        });
        expect((yield* clients(lewis).call("browser_tabs", {})).ok).toBe(true);
        yield* control.resumeGrant(unconfirmed.clientId);
        expect((yield* clients(stranger, false).call("browser_tabs", {})).ok).toBe(true);
        expect(
          (yield* control.listGrants).find((grant) => grant.clientId === unconfirmed.clientId),
        ).toMatchObject({ state: "active", awaitingApproval: false });
      }),
    ),
  );

  it.effect("an allowed pairing sign-in is not waiting for approval after Stop", () =>
    run(
      Effect.gen(function* () {
        const control = yield* AgentControl;
        const clients = yield* clientsFor;
        const stranger = outsideScope("session-pairing", "full-access", "Claude Code");
        expect((yield* clients(stranger, false).call("browser_tabs", {})).code).toBe(
          "stopped_by_user",
        );
        const grant = (yield* control.listGrants).find((entry) => entry.machine === null)!;
        yield* control.resumeGrant(grant.clientId);
        yield* control.stopAll;
        expect(
          (yield* control.listGrants).find((entry) => entry.clientId === grant.clientId),
        ).toMatchObject({ machine: null, state: "stopped", awaitingApproval: false });
        yield* control.revokeGrant(grant.clientId);
        const second = outsideScope("session-pairing-2", "full-access", "Codex");
        expect((yield* clients(second, false).call("browser_tabs", {})).code).toBe(
          "stopped_by_user",
        );
        const waiting = (yield* control.listGrants).find((entry) => entry.clientName === "Codex")!;
        yield* control.revokeGrant(waiting.clientId);
        expect(
          (yield* control.listGrants).find((entry) => entry.clientId === waiting.clientId),
        ).toMatchObject({ state: "revoked", awaitingApproval: false });
      }),
    ),
  );
});

describe("the identity step after approval", () => {
  const ISSUER = "https://pc.example.ts.net";
  const APPROVER = "session-will";
  const finishWith = (seen: Array<string>) => (identity: string) =>
    Effect.sync(() => {
      seen.push(identity);
      return `http://localhost:51234/callback?code=for-${identity}`;
    });

  /** Approves, follows the redirect once as `viewer`, and reads the form the way a browser would. */
  const startStep = Effect.fn("IdentityTest.startStep")(function* (options: {
    readonly clientName?: string;
    readonly seen?: Array<string>;
    readonly approver?: string;
    readonly viewer?: string;
  }) {
    const identities = yield* AgentIdentities;
    const approver = options.approver ?? APPROVER;
    const viewer = options.viewer ?? approver;
    const url = new URL(
      (yield* identities.begin({
        clientName: options.clientName ?? "Claude Code",
        peerLink: false,
        issuer: ISSUER,
        approver,
        finish: finishWith(options.seen ?? []),
      }))!,
    );
    const handoff = url.searchParams.get("handoff")!;
    const opened = yield* identities.open(handoff, viewer);
    if ("html" in opened) throw new Error(`the step did not open: ${opened.status}`);
    const page = yield* identities.page(opened.ticket, viewer);
    const csrf = /name="csrf" value="([0-9a-f]{64})"/.exec(page.html)?.[1];
    return { url, handoff, ticket: opened.ticket, csrf: csrf!, page, opened };
  });

  it.effect("never mints a handoff without an approving browser session", () =>
    run(
      Effect.gen(function* () {
        const identities = yield* AgentIdentities;
        expect(
          yield* identities.begin({
            clientName: "Claude Code",
            peerLink: false,
            issuer: ISSUER,
            approver: undefined,
            finish: finishWith([]),
          }),
        ).toBeUndefined();
      }),
    ),
  );

  it.effect("runs only on origins the approval page can open, never for a peer link", () =>
    run(
      Effect.gen(function* () {
        const identities = yield* AgentIdentities;
        const begin = (issuer: string, peerLink = false) =>
          identities.begin({
            clientName: "Claude Code",
            peerLink,
            issuer,
            approver: APPROVER,
            finish: finishWith([]),
          });
        expect(yield* begin(ISSUER)).toMatch(
          /^https:\/\/pc\.example\.ts\.net\/api\/slp-browser\/agent-identity\?handoff=[0-9a-f]{64}$/,
        );
        expect(yield* begin("http://127.0.0.1:3773")).toMatch(/^http:\/\/127\.0\.0\.1:3773\//);
        expect(yield* begin("http://100.64.0.7:3773")).toBeUndefined();
        expect(yield* begin(ISSUER, true)).toBeUndefined();
      }),
    ),
  );

  it.effect("the redirect carries a one-time code, never the ticket, and opens once", () =>
    run(
      Effect.gen(function* () {
        const identities = yield* AgentIdentities;
        const step = yield* startStep({});
        expect(step.handoff).not.toBe(step.ticket);
        expect(step.url.href).not.toContain(step.ticket);
        expect(step.page.html).not.toContain(step.ticket);
        expect(step.opened.maxAgeSeconds).toBe(AGENT_IDENTITY_TICKET_TTL_MS / 1_000);
        const again = yield* identities.open(step.handoff, undefined);
        expect("status" in again && again.status).toBe(400);
        expect((yield* identities.page(step.handoff, undefined)).status).toBe(400);
      }),
    ),
  );

  it.effect("ties the sign-in to a new agent on a named machine, once", () =>
    run(
      Effect.gen(function* () {
        const identities = yield* AgentIdentities;
        const control = yield* AgentControl;
        const seen: Array<string> = [];
        const { ticket, csrf, page } = yield* startStep({ clientName: "Claude <Code>", seen });
        expect(page.status).toBe(200);
        expect(page.html).toContain("Claude &lt;Code&gt; is signing in.");
        expect(page.html).not.toContain("<Code>");
        const answer = (machine: string) =>
          identities.decide({ ticket, csrf, identity: "new", machine, viewer: APPROVER });
        const blank = yield* answer("  ");
        expect("status" in blank && blank.status).toBe(400);
        const decided = yield* answer(" Lewis ");
        expect(decided).toEqual({
          redirectTo: `http://localhost:51234/callback?code=for-${seen[0]}`,
        });
        expect(yield* control.listGrants).toMatchObject([
          { clientId: seen[0], clientName: "Claude <Code>", machine: "Lewis", state: "active" },
        ]);
        const replay = yield* answer("Lewis");
        expect("status" in replay && replay.status).toBe(400);
        expect(seen).toHaveLength(1);
      }),
    ),
  );

  it.effect("parallel answers with one ticket mint one code, even when every step yields", () =>
    run(
      Effect.gen(function* () {
        const identities = yield* AgentIdentities;
        const control = yield* AgentControl;
        const seen: Array<string> = [];
        const { ticket, csrf } = yield* startStep({ seen });
        const results = yield* Effect.forEach(
          ["Lewis", "Laptop", "Phone"],
          (machine) =>
            identities.decide({ ticket, csrf, identity: "new", machine, viewer: APPROVER }),
          { concurrency: "unbounded" },
        ).pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, 1));
        expect(results.filter((result) => "redirectTo" in result)).toHaveLength(1);
        expect(seen).toHaveLength(1);
        expect(yield* control.listGrants).toHaveLength(1);
      }),
    ),
  );

  it.effect("an answer that fails validation keeps the ticket for a corrected answer", () =>
    run(
      Effect.gen(function* () {
        const identities = yield* AgentIdentities;
        const seen: Array<string> = [];
        const { ticket, csrf } = yield* startStep({ seen });
        const results = yield* Effect.all(
          [
            identities.decide({ ticket, csrf, identity: "new", machine: "", viewer: APPROVER }),
            identities.decide({
              ticket,
              csrf,
              identity: "new",
              machine: "Lewis",
              viewer: APPROVER,
            }),
          ],
          { concurrency: 1 },
        );
        expect(results.map((result) => ("status" in result ? result.status : "ok"))).toEqual([
          400,
          "ok",
        ]);
        expect(seen).toHaveLength(1);
      }),
    ),
  );

  it.effect("refuses an answer without the page's CSRF token", () =>
    run(
      Effect.gen(function* () {
        const identities = yield* AgentIdentities;
        const seen: Array<string> = [];
        const { ticket, csrf } = yield* startStep({ seen });
        for (const forged of ["", "0".repeat(64), csrf.slice(1)]) {
          const refused = yield* identities.decide({
            ticket,
            csrf: forged,
            identity: "new",
            machine: "Lewis",
            viewer: APPROVER,
          });
          expect("status" in refused && refused.status).toBe(403);
        }
        expect(seen).toEqual([]);
        const accepted = yield* identities.decide({
          ticket,
          csrf,
          identity: "new",
          machine: "Lewis",
          viewer: APPROVER,
        });
        expect("redirectTo" in accepted).toBe(true);
      }),
    ),
  );

  it.effect("a step a browser session approved opens and answers only in that session", () =>
    run(
      Effect.gen(function* () {
        const identities = yield* AgentIdentities;
        const seen: Array<string> = [];
        const url = new URL(
          (yield* identities.begin({
            clientName: "Claude Code",
            peerLink: false,
            issuer: ISSUER,
            approver: "session-will",
            finish: finishWith(seen),
          }))!,
        );
        const handoff = url.searchParams.get("handoff")!;
        for (const viewer of [undefined, "session-other"])
          expect(yield* identities.open(handoff, viewer)).toMatchObject({ status: 403 });
        const opened = yield* identities.open(handoff, "session-will");
        if ("html" in opened) throw new Error("the approver could not open the step");
        expect((yield* identities.page(opened.ticket, "session-other")).status).toBe(403);
        const page = yield* identities.page(opened.ticket, "session-will");
        const csrf = /name="csrf" value="([0-9a-f]{64})"/.exec(page.html)![1]!;
        const elsewhere = yield* identities.decide({
          ticket: opened.ticket,
          csrf,
          identity: "new",
          machine: "Lewis",
          viewer: "session-other",
        });
        expect("status" in elsewhere && elsewhere.status).toBe(403);
        const mine = yield* identities.decide({
          ticket: opened.ticket,
          csrf,
          identity: "new",
          machine: "Lewis",
          viewer: "session-will",
        });
        expect("redirectTo" in mine).toBe(true);
        expect(seen).toHaveLength(1);
      }),
    ),
  );

  it.effect("defaults to a new agent; an existing agent is only a choice, never preselected", () =>
    run(
      Effect.gen(function* () {
        const control = yield* AgentControl;
        const sameName = (yield* approveSession(lewis, { machine: "Lewis" }))!;
        const { page } = yield* startStep({});
        expect(page.html).toContain(`value="${sameName}" />`);
        expect(page.html).not.toContain(`value="${sameName}" checked`);
        expect(page.html).toContain('value="new" checked');
        expect(page.html.match(/ checked/g)).toHaveLength(1);
        expect((yield* control.listGrants).map((grant) => grant.state)).toEqual(["active"]);
      }),
    ),
  );

  it.effect("reattaches a sign-in to the identity the approver picks, which keeps its state", () =>
    run(
      Effect.gen(function* () {
        const identities = yield* AgentIdentities;
        const control = yield* AgentControl;
        const stoppedId = (yield* approveSession(lewis, { machine: "Lewis" }))!;
        yield* approveSession(outsideScope("session-codex", "full-access", "Codex"));
        yield* control.revokeGrant(stoppedId as OutsideClientId);
        const seen: Array<string> = [];
        const { ticket, csrf, page } = yield* startStep({ seen });
        expect(page.html).toContain("Claude Code on Lewis");
        const unknown = yield* identities.decide({
          ticket,
          csrf,
          identity: "agent-nope",
          machine: "",
          viewer: APPROVER,
        });
        expect("status" in unknown && unknown.status).toBe(400);
        yield* identities.decide({
          ticket,
          csrf,
          identity: stoppedId,
          machine: "",
          viewer: APPROVER,
        });
        expect(seen).toEqual([stoppedId]);
        const grant = (yield* control.listGrants).find((entry) => entry.clientId === stoppedId);
        expect(grant?.state).toBe("revoked");
      }),
    ),
  );

  it.effect("expires an unanswered step", () =>
    run(
      Effect.gen(function* () {
        const identities = yield* AgentIdentities;
        const { ticket } = yield* startStep({});
        yield* TestClock.adjust(Duration.millis(AGENT_IDENTITY_TICKET_TTL_MS + 1));
        expect((yield* identities.page(ticket, undefined)).status).toBe(400);
      }),
    ),
  );
});

describe("p8 bug 3: an outside client is named by what it sent in MCP initialize", () => {
  const serverClient = (name: string, title?: string) =>
    McpSchema.McpServerClient.of({
      clientInfo: { name, version: "1", ...(title === undefined ? {} : { title }) },
    } as unknown as McpSchema.McpServerClient["Service"]);

  it.effect("an unlabeled session takes the clientInfo name; a labeled one keeps its label", () =>
    run(
      Effect.gen(function* () {
        const identities = yield* AgentIdentities;
        const named = yield* identities
          .forSession({ sessionId: "session-p8", clientName: UNNAMED_MCP_CLIENT, readOnly: false })
          .pipe(Effect.provideService(McpSchema.McpServerClient, serverClient("p8-e2e-agent")));
        expect(named.clientName).toBe("p8-e2e-agent");
        const titled = yield* identities
          .forSession({
            sessionId: "session-titled",
            clientName: UNNAMED_MCP_CLIENT,
            readOnly: false,
          })
          .pipe(
            Effect.provideService(McpSchema.McpServerClient, serverClient("e2e", "E2E Agent 9")),
          );
        expect(titled.clientName).toBe("E2E Agent 9");
        const labeled = yield* identities
          .forSession({ sessionId: "session-labeled", clientName: "Claude Code", readOnly: false })
          .pipe(Effect.provideService(McpSchema.McpServerClient, serverClient("something-else")));
        expect(labeled.clientName).toBe("Claude Code");
        const bare = yield* identities.forSession({
          sessionId: "session-bare",
          clientName: UNNAMED_MCP_CLIENT,
          readOnly: false,
        });
        expect(bare.clientName).toBe(UNNAMED_MCP_CLIENT);
      }),
    ),
  );
});
