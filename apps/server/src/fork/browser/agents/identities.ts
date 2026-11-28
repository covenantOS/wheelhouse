import type { AgentGrant, OutsideClientId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import { McpSchema } from "effect/ai";

import { McpOAuthApprovalStep } from "../../auth/McpOAuthApprovalStep.ts";
import { UNNAMED_MCP_CLIENT } from "../../../mcp/McpInvocationContext.ts";
import { AgentControl, type OutsideClientIdentity } from "./AgentControl.ts";
import { AgentStore } from "./AgentStore.ts";

export const AGENT_IDENTITY_PATH = "/api/slp-browser/agent-identity";
export const AGENT_IDENTITY_COOKIE = "slp_agent_identity";
export const AGENT_IDENTITY_TICKET_TTL_MS = 10 * 60_000;
const MACHINE_MAX_LENGTH = 64;
const NEW_AGENT = "new";
const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

interface Ticket {
  readonly clientName: string;
  readonly expiresAt: number;
  readonly finish: (identity: string) => Effect.Effect<string>;
  readonly csrf: string;
  readonly approver: string;
}

interface Handoff {
  readonly ticket: string;
  readonly expiresAt: number;
}

export interface IdentityPage {
  readonly status: number;
  readonly html: string;
}

/** The ticket the approving browser keeps in an httpOnly cookie for the rest of the step. */
export interface IdentityOpened {
  readonly ticket: string;
  readonly maxAgeSeconds: number;
}

export interface IdentityDecision {
  readonly ticket: string;
  readonly csrf: string;
  readonly identity: string;
  readonly machine: string;
  /** The browser session the request came with, if any. */
  readonly viewer: string | undefined;
}

/**
 * Durable identities for outside agents, tied to each sign-in by the approver; the client's
 * name is only a label. The step stays in the approving browser: a one-time code becomes an
 * httpOnly ticket cookie, the form needs a CSRF token, and an approving session must match.
 */
export class AgentIdentities extends Context.Service<
  AgentIdentities,
  {
    /** The identity an OAuth session signed in as; a session nobody tied gets a stopped one. */
    readonly forSession: (input: {
      readonly sessionId: string;
      readonly clientName: string;
      readonly readOnly: boolean;
    }) => Effect.Effect<OutsideClientIdentity>;
    readonly bindSession: (sessionId: string, clientId: string) => Effect.Effect<void>;
    /** The identity a session was tied to at sign-in, if any. */
    readonly sessionIdentity: (sessionId: string) => Effect.Effect<string | undefined>;
    readonly begin: McpOAuthApprovalStep["Service"]["begin"];
    /** Trades the redirect's one-time code for the ticket, once. */
    readonly open: (
      handoff: string,
      viewer: string | undefined,
    ) => Effect.Effect<IdentityOpened | IdentityPage>;
    readonly page: (ticket: string, viewer: string | undefined) => Effect.Effect<IdentityPage>;
    readonly decide: (
      decision: IdentityDecision,
    ) => Effect.Effect<{ readonly redirectTo: string } | IdentityPage>;
  }
>()("t3/fork/browser/agents/identities/AgentIdentities") {}

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/gu,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!,
  );

const normalizedName = (name: string) => name.trim().replaceAll(/\s+/g, " ").toLowerCase();

const shell = (body: string) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <title>Which agent is this?</title>
    <style>
      :root { color-scheme: light dark; font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 32px 16px; background: #f6f7f9; color: #17191f; }
      main { width: min(100%, 460px); }
      h1 { margin: 0 0 8px; font-size: 20px; }
      p { margin: 0 0 16px; line-height: 1.5; color: #4b5060; }
      fieldset { border: 0; margin: 0 0 16px; padding: 0; display: grid; gap: 8px; }
      label.choice { display: flex; gap: 10px; align-items: flex-start; padding: 10px 12px; border: 1px solid #d5d8e0; border-radius: 8px; cursor: pointer; }
      label.choice small { display: block; color: #6b7080; }
      input[type=text] { width: 100%; box-sizing: border-box; margin-top: 6px; padding: 6px 8px; border: 1px solid #c5c9d3; border-radius: 6px; font: inherit; background: transparent; color: inherit; }
      button { padding: 8px 16px; border: 0; border-radius: 8px; background: #2f5bea; color: white; font: inherit; cursor: pointer; }
      .error { color: #c0392b; }
      @media (prefers-color-scheme: dark) {
        body { background: #0f1115; color: #e6e8ee; }
        p, label.choice small { color: #a0a6b4; }
        label.choice { border-color: #2c313c; }
      }
    </style>
  </head>
  <body>
    <main>${body}</main>
  </body>
</html>`;

const expiredPage: IdentityPage = {
  status: 400,
  html: shell(`<h1>This sign-in step expired</h1>
    <p>Start the sign-in again from your agent.</p>`),
};

const notYoursPage: IdentityPage = {
  status: 403,
  html: shell(`<h1>Finish this sign-in where you approved it</h1>
    <p>This step belongs to the browser that approved the agent.</p>`),
};

const dateOf = (iso: string) => iso.slice(0, 10);

const renderChoices = (
  csrf: string,
  clientName: string,
  identities: ReadonlyArray<AgentGrant>,
  error: string | null,
) => {
  const wanted = normalizedName(clientName);
  const sameName = identities.filter((grant) => normalizedName(grant.clientName) === wanted);
  const ordered = [
    ...sameName,
    ...identities.filter((grant) => normalizedName(grant.clientName) !== wanted),
  ];
  const rows = ordered
    .map((grant) => {
      const state =
        grant.state === "active" ? "allowed" : grant.state === "stopped" ? "stopped" : "removed";
      return `<label class="choice"><input type="radio" name="identity" value="${escapeHtml(grant.clientId)}" /><span>${escapeHtml(grant.clientName)} on ${escapeHtml(grant.machine ?? "an unnamed machine")}<small>${state}, added ${dateOf(grant.approvedAt)}</small></span></label>`;
    })
    .join("\n");
  return shell(`<h1>Which agent is this?</h1>
    <p>${escapeHtml(clientName)} is signing in. It joins as a new agent unless you pick one it already is. Each agent keeps its own browser access, Stop and activity log.</p>
    ${error === null ? "" : `<p class="error">${escapeHtml(error)}</p>`}
    <form method="post" action="${AGENT_IDENTITY_PATH}">
      <input type="hidden" name="csrf" value="${escapeHtml(csrf)}" />
      <fieldset>
        ${rows}
        <label class="choice"><input type="radio" name="identity" value="${NEW_AGENT}" checked /><span>A new agent<small>Name the machine it runs on.</small><input type="text" name="machine" maxlength="${MACHINE_MAX_LENGTH}" placeholder="Machine, like Lewis" /></span></label>
      </fieldset>
      <button type="submit">Continue</button>
    </form>`);
};

const redirectableIssuer = (issuer: string) => {
  try {
    const url = new URL(issuer);
    return (
      url.protocol === "https:" ||
      (url.protocol === "http:" && LOOPBACK_HOSTNAMES.has(url.hostname))
    );
  } catch {
    return false;
  }
};

const newClientId = () =>
  `agent-${SecureRandom.uuidV4Unsafe().replaceAll("-", "")}` as OutsideClientId;

const newSecret = () =>
  SecureRandom.uuidV4Unsafe().replaceAll("-", "") + SecureRandom.uuidV4Unsafe().replaceAll("-", "");

const sameSecret = (given: string, expected: string) => {
  if (given.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < expected.length; index++)
    difference |= given.charCodeAt(index) ^ expected.charCodeAt(index);
  return difference === 0;
};

const viewerMay = (ticket: Ticket, viewer: string | undefined) => ticket.approver === viewer;

type Claim =
  | { readonly _tag: "Claimed"; readonly ticket: Ticket }
  | { readonly _tag: "Refused"; readonly page: IdentityPage };

const make = Effect.gen(function* () {
  const store = yield* AgentStore;
  const control = yield* AgentControl;
  const tickets = new Map<string, Ticket>();
  const handoffs = new Map<string, Handoff>();
  const bindings = new Map<string, string>();
  const creating = Semaphore.makeUnsafe(1);
  for (const binding of yield* store.loadSessionBindings)
    bindings.set(binding.sessionId, binding.clientId);

  const grantOf = (clientId: string) =>
    control.listGrants.pipe(
      Effect.map((grants) => grants.find((grant) => grant.clientId === clientId)),
    );

  const bindSession: AgentIdentities["Service"]["bindSession"] = Effect.fn(
    "AgentIdentities.bindSession",
  )(function* (sessionId, clientId) {
    bindings.set(sessionId, clientId);
    const now = yield* Clock.currentTimeMillis;
    yield* store.bindSession({
      sessionId,
      clientId,
      boundAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
    });
  });

  /**
   * A session with no label of its own is named by the clientInfo the client sent in MCP
   * initialize, so the approval card shows the name the client gave.
   */
  const nameFromInitialize = (label: string) =>
    Effect.serviceOption(McpSchema.McpServerClient).pipe(
      Effect.map((client) => {
        if (label !== UNNAMED_MCP_CLIENT || Option.isNone(client)) return label;
        const info = client.value.clientInfo;
        const named = (info.title ?? info.name).trim();
        return named.length > 0 ? named.slice(0, 128) : label;
      }),
    );

  const forSession: AgentIdentities["Service"]["forSession"] = Effect.fn(
    "AgentIdentities.forSession",
  )(function* (input) {
    const clientName = yield* nameFromInitialize(input.clientName);
    const grant = yield* creating.withPermit(
      Effect.gen(function* () {
        const bound = bindings.get(input.sessionId);
        const existing = bound === undefined ? undefined : yield* grantOf(bound);
        if (existing !== undefined) return existing;
        const created = yield* control.registerIdentity({
          clientId: newClientId(),
          clientName,
          machine: null,
          state: "stopped",
          awaitingApproval: true,
        });
        yield* bindSession(input.sessionId, created.clientId);
        return created;
      }),
    );
    return {
      clientId: grant.clientId,
      clientName: grant.clientName,
      machine: grant.machine,
      readOnly: input.readOnly,
    } satisfies OutsideClientIdentity;
  });

  const liveTicket = (ticket: string, now: number) => {
    const found = tickets.get(ticket);
    if (found === undefined) return undefined;
    if (found.expiresAt <= now) {
      tickets.delete(ticket);
      return undefined;
    }
    return found;
  };

  const begin: AgentIdentities["Service"]["begin"] = Effect.fn("AgentIdentities.begin")(
    function* (input) {
      if (input.approver === undefined || input.peerLink || !redirectableIssuer(input.issuer))
        return undefined;
      const now = yield* Clock.currentTimeMillis;
      for (const [key, ticket] of tickets) if (ticket.expiresAt <= now) tickets.delete(key);
      for (const [key, handoff] of handoffs) if (handoff.expiresAt <= now) handoffs.delete(key);
      const ticket = newSecret();
      const handoff = newSecret();
      const expiresAt = now + AGENT_IDENTITY_TICKET_TTL_MS;
      tickets.set(ticket, {
        clientName: input.clientName,
        expiresAt,
        finish: input.finish,
        csrf: newSecret(),
        approver: input.approver,
      });
      handoffs.set(handoff, { ticket, expiresAt });
      const url = new URL(AGENT_IDENTITY_PATH, input.issuer);
      url.searchParams.set("handoff", handoff);
      return url.toString();
    },
  );

  const open: AgentIdentities["Service"]["open"] = (handoff, viewer) =>
    Clock.clockWith((clock) =>
      Effect.sync((): IdentityOpened | IdentityPage => {
        const now = clock.currentTimeMillisUnsafe();
        const found = handoffs.get(handoff);
        if (found === undefined || found.expiresAt <= now) {
          handoffs.delete(handoff);
          return expiredPage;
        }
        const ticket = liveTicket(found.ticket, now);
        if (ticket === undefined) {
          handoffs.delete(handoff);
          return expiredPage;
        }
        if (!viewerMay(ticket, viewer)) return notYoursPage;
        handoffs.delete(handoff);
        return {
          ticket: found.ticket,
          maxAgeSeconds: Math.max(1, Math.ceil((ticket.expiresAt - now) / 1_000)),
        };
      }),
    );

  const page: AgentIdentities["Service"]["page"] = Effect.fn("AgentIdentities.page")(
    function* (ticket, viewer) {
      const found = liveTicket(ticket, yield* Clock.currentTimeMillis);
      if (found === undefined) return expiredPage;
      if (!viewerMay(found, viewer)) return notYoursPage;
      const grants = yield* control.listGrants;
      return { status: 200, html: renderChoices(found.csrf, found.clientName, grants, null) };
    },
  );

  /** Takes the ticket in one step with no yield, so two answers cannot both use it. */
  const claim = (decision: IdentityDecision) =>
    Clock.clockWith((clock) =>
      Effect.sync((): Claim => {
        const found = liveTicket(decision.ticket, clock.currentTimeMillisUnsafe());
        if (found === undefined) return { _tag: "Refused", page: expiredPage };
        if (!sameSecret(decision.csrf, found.csrf) || !viewerMay(found, decision.viewer))
          return { _tag: "Refused", page: notYoursPage };
        tickets.delete(decision.ticket);
        return { _tag: "Claimed", ticket: found };
      }),
    );

  const decide: AgentIdentities["Service"]["decide"] = Effect.fn("AgentIdentities.decide")(
    function* (decision) {
      const claimed = yield* claim(decision);
      if (claimed._tag === "Refused") return claimed.page;
      const found = claimed.ticket;
      const retry = Effect.fn("AgentIdentities.retry")(function* (error: string) {
        tickets.set(decision.ticket, found);
        const grants = yield* control.listGrants;
        return { status: 400, html: renderChoices(found.csrf, found.clientName, grants, error) };
      });
      let clientId: string;
      if (decision.identity === NEW_AGENT) {
        const machine = decision.machine.trim().replaceAll(/\s+/g, " ");
        if (machine.length === 0) return yield* retry("Name the machine this agent runs on.");
        if (machine.length > MACHINE_MAX_LENGTH)
          return yield* retry(`Keep the machine name under ${MACHINE_MAX_LENGTH} characters.`);
        const created = yield* control.registerIdentity({
          clientId: newClientId(),
          clientName: found.clientName,
          machine,
          state: "active",
        });
        clientId = created.clientId;
      } else {
        const grants = yield* control.listGrants;
        const existing = grants.find((grant) => grant.clientId === decision.identity);
        if (existing === undefined) return yield* retry("Pick one of the agents listed.");
        yield* control.reattachIdentity(existing.clientId);
        clientId = existing.clientId;
      }
      return { redirectTo: yield* found.finish(clientId) };
    },
  );

  return AgentIdentities.of({
    forSession,
    bindSession,
    sessionIdentity: Effect.fn("AgentIdentities.sessionIdentity")((sessionId) =>
      Effect.sync(() => bindings.get(sessionId)),
    ),
    begin,
    open,
    page,
    decide,
  });
});

export const layer = Layer.effect(AgentIdentities, make);

/** Hands McpOAuth the browser-session identity step; unbound sign-ins start stopped in forSession. */
export const layerApprovalStep = Layer.effect(
  McpOAuthApprovalStep,
  Effect.gen(function* () {
    const identities = yield* AgentIdentities;
    return McpOAuthApprovalStep.of({
      begin: identities.begin,
      bindSession: Effect.fn("McpOAuthApprovalStep.bindSession")((input) =>
        identities.bindSession(input.sessionId, input.identity),
      ),
    });
  }),
);
