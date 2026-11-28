import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

/**
 * Seam for McpOAuth (Wheelhouse): after a browser-session approval, asks that approver one
 * more question before the agent gets its code, then binds the issued session to the answer.
 * Pairing-code approvals finish directly; without an approving browser session there is no page.
 */
export class McpOAuthApprovalStep extends Context.Service<
  McpOAuthApprovalStep,
  {
    /** A page to send the approver to, which calls `finish`, or undefined to finish now. */
    readonly begin: (input: {
      readonly clientName: string;
      readonly peerLink: boolean;
      readonly issuer: string;
      /** The browser session that approved. McpOAuth does not begin the step without one. */
      readonly approver: string | undefined;
      readonly finish: (identity: string) => Effect.Effect<string>;
    }) => Effect.Effect<string | undefined>;
    readonly bindSession: (input: {
      readonly sessionId: string;
      readonly identity: string;
    }) => Effect.Effect<void>;
  }
>()("t3/fork/auth/McpOAuthApprovalStep") {}
