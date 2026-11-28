/**
 * Every fork route a session other than the desktop's own may reach, and which kinds.
 * `routeAccess.test.ts` registers all fork routes and fails on any difference from this table.
 * `paired` includes its media ticket; `anonymous` is no session.
 */
import { AGENT_IDENTITY_PATH } from "../browser/agents/identities.ts";
import { HUMAN_HTTP_PREFIX } from "@t3tools/contracts";

export type NonDesktopSession = "paired" | "connect" | "mcp" | "cookie" | "anonymous";

export interface AllowedRoute {
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly sessions: ReadonlyArray<NonDesktopSession>;
  readonly reason: string;
}

export const NON_DESKTOP_ROUTES: ReadonlyArray<AllowedRoute> = [
  {
    method: "GET",
    path: `${HUMAN_HTTP_PREFIX}/pending`,
    sessions: ["paired"],
    reason:
      "Ask Will on the phone lists the open asks (ask-will-read, preview:operate). The phone screen calls it.",
  },
  {
    method: "GET",
    path: `${HUMAN_HTTP_PREFIX}/runs`,
    sessions: ["paired"],
    reason:
      "Stop on the phone lists the runs it can end (ask-will-read, preview:operate). The phone screen calls it.",
  },
  {
    method: "POST",
    path: `${HUMAN_HTTP_PREFIX}/answer`,
    sessions: ["paired"],
    reason:
      "Ask Will on the phone answers an ask (ask-will-answer, preview:operate and orchestration:operate).",
  },
  {
    method: "POST",
    path: `${HUMAN_HTTP_PREFIX}/presence`,
    sessions: ["paired"],
    reason:
      "The phone tells the human service it is the device Will holds, so an ask lands on it (ask-will-answer).",
  },
  {
    method: "POST",
    path: `${HUMAN_HTTP_PREFIX}/stop`,
    sessions: ["paired"],
    reason:
      "Stop on the phone ends a run and settles its open asks (stop, preview:operate and orchestration:operate).",
  },
  {
    method: "GET",
    path: AGENT_IDENTITY_PATH,
    sessions: ["paired", "connect", "mcp", "cookie", "anonymous"],
    reason:
      "The identity step is a page Will opens in his browser from a handoff link. It has no bearer: a one-use ticket cookie, the approving browser session and a CSRF token gate it (browser/agents/identities.ts).",
  },
  {
    method: "POST",
    path: AGENT_IDENTITY_PATH,
    sessions: ["paired", "connect", "mcp", "cookie", "anonymous"],
    reason:
      "The identity step's form post. Same gates as the page: ticket cookie, approving browser session, CSRF token.",
  },
];
