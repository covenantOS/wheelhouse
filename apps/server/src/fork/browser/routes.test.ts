import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as SessionStore from "../../auth/SessionStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import { AgentControl } from "./agents/AgentControl.ts";
import { AgentIdentities } from "./agents/identities.ts";
import {
  clientsFor,
  connectFakeDesktop,
  connectFakeHost,
  ENVIRONMENT_ID,
  inventory,
  layerHarness,
  makeRecorder,
  MIRROR_THREAD_ID,
  outsideScope,
  WILL_ITEM,
} from "./agents/testkit.ts";
import { AGENT_ROUTES } from "@t3tools/contracts";
import * as Routes from "./routes.ts";

const DESKTOP_SEED = "desktop-bootstrap-seed-token-that-is-long-enough";

const layerConfig = Layer.effect(
  ServerConfig.ServerConfig,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return {
      ...config,
      mode: "desktop",
      host: "0.0.0.0",
      desktopBootstrapToken: DESKTOP_SEED,
    } satisfies ServerConfig.ServerConfig["Service"];
  }),
).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-slp-agents-http-" })));

const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(layerConfig),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const layerEnvironment = Layer.succeed(ServerEnvironment.ServerEnvironment, {
  getEnvironmentId: Effect.succeed(ENVIRONMENT_ID),
  getDescriptor: Effect.die("unused descriptor"),
});

const metadata = { deviceType: "desktop" } as const;

const ADMINISTRATION: ReadonlyArray<readonly [string, unknown]> = [
  [AGENT_ROUTES.stopAll, {}],
  [AGENT_ROUTES.resumeGrant, { clientId: "claude-code" }],
  [AGENT_ROUTES.revokeGrant, { clientId: "claude-code" }],
  [AGENT_ROUTES.clearAudit, {}],
  [
    AGENT_ROUTES.lend,
    {
      itemId: WILL_ITEM,
      mode: "act",
      fromPanel: true,
      thread: { environmentId: ENVIRONMENT_ID, threadId: "any-thread" },
    },
  ],
  [AGENT_ROUTES.inventory, inventory({}, 9)],
  [AGENT_ROUTES.bindResult, { bindId: "bind-1", ok: true }],
];

it.live(
  "only the desktop's own session reaches the agent routes; paired devices and MCP clients are refused",
  () => {
    const recorder = makeRecorder();
    return Effect.gen(function* () {
      yield* connectFakeHost(recorder);
      yield* connectFakeDesktop(recorder);
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const control = yield* AgentControl;
      const desktop = yield* auth.exchangeBootstrapCredentialForAccessToken(
        DESKTOP_SEED,
        undefined,
        metadata,
      );
      const pairing = yield* auth.issuePairingCredential();
      const paired = yield* auth.exchangeBootstrapCredentialForAccessToken(
        pairing.credential,
        undefined,
        metadata,
      );
      const connect = yield* auth.issueSession({
        subject: EnvironmentAuth.CLOUD_CONNECT_SUBJECT,
        label: "Phone",
      });
      const mcp = yield* auth.issueMcpClientSession({
        label: "Claude Code",
        access: "full-access",
        peerLink: false,
        client: metadata,
      });
      const context = yield* Effect.context<
        AgentControl | AgentIdentities | EnvironmentAuth.EnvironmentAuth
      >();
      const random = yield* SecureRandom.SecureRandom;
      const routes = Routes.layer.pipe(
        Layer.provide(Layer.succeedContext(context)),
        Layer.provide(layerEnvironment),
      );
      const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
      yield* Effect.addFinalizer(() => Effect.promise(() => dispose()));
      const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
        Context.add(EnvironmentAuth.EnvironmentAuth, auth),
      );
      const post = (path: string, body: unknown, token: string) =>
        Effect.promise(async () => {
          const response = await handler(
            new Request(`http://127.0.0.1${path}`, {
              method: "POST",
              headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
              body: JSON.stringify(body),
            }),
            requestContext,
          );
          return { status: response.status, body: await response.json().catch(() => null) };
        });

      const as = yield* clientsFor;
      const pairingSignIn = outsideScope("pairing-code-session", "full-access", "Pairing Agent");
      expect((yield* as(pairingSignIn, false).call("browser_tabs", {})).code).toBe(
        "stopped_by_user",
      );
      const pending = (yield* control.listGrants).find(
        (grant) => grant.clientName === "Pairing Agent",
      )!;
      expect(pending).toMatchObject({ machine: null, state: "stopped" });
      for (const token of [paired.access_token, connect.token, mcp.token]) {
        const status = (yield* post(
          AGENT_ROUTES.resumeGrant,
          { clientId: pending.clientId },
          token,
        )).status;
        expect(status === 401 || status === 403).toBe(true);
        expect((yield* as(pairingSignIn, false).call("browser_tabs", {})).code).toBe(
          "stopped_by_user",
        );
      }
      expect(
        (yield* post(
          AGENT_ROUTES.resumeGrant,
          { clientId: pending.clientId },
          desktop.access_token,
        )).status,
      ).toBe(200);
      expect((yield* as(pairingSignIn, false).call("browser_tabs", {})).ok).toBe(true);

      for (const token of [paired.access_token, connect.token, mcp.token]) {
        for (const [path, body] of ADMINISTRATION) {
          const refused = yield* post(path, body, token);
          expect({ path, refused: refused.status === 401 || refused.status === 403 }).toEqual({
            path,
            refused: true,
          });
        }
      }

      expect((yield* as(outsideScope()).call("browser_tabs", {})).ok).toBe(true);
      const lent = yield* post(
        AGENT_ROUTES.lend,
        {
          itemId: WILL_ITEM,
          mode: "act",
          fromPanel: true,
          thread: { environmentId: ENVIRONMENT_ID, threadId: MIRROR_THREAD_ID },
        },
        desktop.access_token,
      );
      expect(lent.status).toBe(200);
      expect((lent.body as { principal: { _tag: string } }).principal._tag).toBe("OutsideClient");
      expect((yield* post(AGENT_ROUTES.stopAll, {}, desktop.access_token)).status).toBe(200);
      const refusedLend = yield* post(
        AGENT_ROUTES.lend,
        {
          itemId: WILL_ITEM,
          mode: "act",
          fromPanel: true,
          thread: { environmentId: ENVIRONMENT_ID, threadId: MIRROR_THREAD_ID },
        },
        desktop.access_token,
      );
      expect(refusedLend).toEqual({
        status: 409,
        body: expect.objectContaining({ error: "stopped_by_user" }),
      });
      expect((yield* control.listGrants)[0]?.state).toBe("stopped");
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(layerHarness(recorder), layerEnvironmentAuth)),
    );
  },
);

it.live(
  "the identity step keeps its ticket out of URLs, in the approving browser session, behind a CSRF token",
  () => {
    const recorder = makeRecorder();
    return Effect.gen(function* () {
      yield* connectFakeHost(recorder);
      yield* connectFakeDesktop(recorder);
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const sessions = yield* SessionStore.SessionStore;
      const identities = yield* AgentIdentities;
      const browserCookie = Effect.fn("RoutesTest.browserCookie")(function* () {
        const pairing = yield* auth.issuePairingCredential();
        const exchanged = yield* auth.createBrowserSession(pairing.credential, metadata);
        const session = yield* auth.authenticateHttpRequest(
          HttpServerRequest.fromWeb(
            new Request("http://127.0.0.1/", {
              headers: { cookie: `${sessions.cookieName}=${exchanged.sessionToken}` },
            }),
          ),
        );
        return {
          cookie: `${sessions.cookieName}=${exchanged.sessionToken}`,
          id: session.sessionId,
        };
      });
      const will = yield* browserCookie();
      const other = yield* browserCookie();
      const context = yield* Effect.context<
        AgentControl | AgentIdentities | EnvironmentAuth.EnvironmentAuth
      >();
      const random = yield* SecureRandom.SecureRandom;
      const routes = Routes.layer.pipe(
        Layer.provide(Layer.succeedContext(context)),
        Layer.provide(layerEnvironment),
      );
      const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
      yield* Effect.addFinalizer(() => Effect.promise(() => dispose()));
      const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
        Context.add(EnvironmentAuth.EnvironmentAuth, auth),
      );
      const send = (url: string, init: RequestInit = {}) =>
        Effect.promise(async () => {
          const response = await handler(new Request(url, init), requestContext);
          return { response, text: await response.text() };
        });
      const seen: Array<string> = [];
      const redirect = (yield* identities.begin({
        clientName: "Claude Code",
        peerLink: false,
        issuer: "https://pc.example.ts.net",
        approver: will.id,
        finish: (identity) =>
          Effect.sync(() => {
            seen.push(identity);
            return `http://localhost:51234/callback?code=for-${identity}`;
          }),
      }))!;
      const strangerVisit = yield* send(redirect, { headers: { cookie: other.cookie } });
      expect(strangerVisit.response.status).toBe(403);
      const visit = yield* send(redirect, { headers: { cookie: will.cookie } });
      expect(visit.response.status).toBe(303);
      expect(visit.response.headers.get("location")).toBe("/api/slp-browser/agent-identity");
      expect(visit.response.headers.get("cache-control")).toBe("no-store");
      expect(visit.response.headers.get("referrer-policy")).toBe("no-referrer");
      const setCookie = visit.response.headers.get("set-cookie")!;
      expect(setCookie).toMatch(
        /^slp_agent_identity=[0-9a-f]{64}; Path=\/api\/slp-browser\/agent-identity; Max-Age=600; HttpOnly; SameSite=Lax; Secure$/,
      );
      const ticketCookie = setCookie.split(";", 1)[0]!;
      const ticket = ticketCookie.split("=")[1]!;
      expect(redirect).not.toContain(ticket);
      expect((yield* send(redirect, { headers: { cookie: will.cookie } })).response.status).toBe(
        400,
      );
      const pageUrl = "https://pc.example.ts.net/api/slp-browser/agent-identity";
      const page = yield* send(pageUrl, {
        headers: { cookie: `${will.cookie}; ${ticketCookie}` },
      });
      expect(page.response.status).toBe(200);
      expect(page.text).not.toContain(ticket);
      const csrf = /name="csrf" value="([0-9a-f]{64})"/.exec(page.text)![1]!;
      const answer = (cookie: string, body: Record<string, string>) =>
        send(pageUrl, {
          method: "POST",
          headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams(body).toString(),
        });
      const filled = { identity: "new", machine: "Lewis" };
      expect((yield* answer(will.cookie, { ...filled, csrf })).response.status).toBe(400);
      expect((yield* answer(`${will.cookie}; ${ticketCookie}`, filled)).response.status).toBe(403);
      expect(
        (yield* answer(`${other.cookie}; ${ticketCookie}`, { ...filled, csrf })).response.status,
      ).toBe(403);
      const answers = yield* Effect.forEach(
        ["Lewis", "Laptop"],
        (machine) => answer(`${will.cookie}; ${ticketCookie}`, { identity: "new", machine, csrf }),
        { concurrency: "unbounded" },
      );
      const statuses = answers.map((entry) => entry.response.status).sort();
      expect(statuses).toEqual([303, 400]);
      const done = answers.find((entry) => entry.response.status === 303)!.response;
      expect(done.headers.get("location")).toBe(
        `http://localhost:51234/callback?code=for-${seen[0]}`,
      );
      expect(done.headers.get("set-cookie")).toMatch(/^slp_agent_identity=; .*Max-Age=0/);
      expect(seen).toHaveLength(1);
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(layerHarness(recorder), layerEnvironmentAuth)),
    );
  },
);
