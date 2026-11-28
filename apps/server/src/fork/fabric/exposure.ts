import type { Persona } from "@t3tools/contracts";

import { personaToolNames, WHEELHOUSE_TOOL_NAMES } from "./personas.ts";

/**
 * The browser environment's one `/mcp` endpoint serves the whole Wheelhouse surface
 *. What an outside client sees is decided once, when its MCP
 * session first asks, from who it is and what Will approved it for, and never changes for that
 * session: a changing list would reset the client's prompt cache (2.2 rule 4).
 */
export type OutsideClientKind = "claude-code" | "codex" | "external" | "other";

export type OutsideAccess = "read-only" | "full";

export type AuthenticatedPrincipalType = "first-party-trusted" | "external";

export interface ClientTrustCapability {
  readonly isFirstPartyTrusted?: boolean | undefined;
  readonly principalType?: AuthenticatedPrincipalType | undefined;
}

const isAuthenticatedFirstPartyClient = (trust?: ClientTrustCapability): boolean =>
  trust?.isFirstPartyTrusted === true || trust?.principalType === "first-party-trusted";

/**
 * Classifies an outside MCP client. Privileged first-party classification (`claude-code`, `codex`)
 * requires an explicit authenticated capability (`isFirstPartyTrusted` or
 * `principalType: "first-party-trusted"`). Untrusted client display labels alone ALWAYS classify
 * as `"external"`.
 */
export function classifyOutsideClient(
  label: string,
  trust?: ClientTrustCapability,
): OutsideClientKind {
  if (!isAuthenticatedFirstPartyClient(trust)) {
    return "external";
  }
  const text = label.toLowerCase();
  if (/external|restricted|sandbox/.test(text)) return "external";
  if (/codex/.test(text)) return "codex";
  if (/claude/.test(text)) return "claude-code";
  return "other";
}

/** Tools that change something: a read-only approval drops all of them. */
const WRITE_TOOLS: ReadonlySet<string> = new Set([
  "browser_act",
  "browser_dialog",
  "browser_open",
  "browser_close",
  "browser_navigate",
  "browser_evaluate",
  "browser_script_write",
  "browser_handoff",
  "browser_recording_start",
  "browser_recording_stop",
  "site_call",
  "site_teach",
  "form_fill",
  "files_save",
  "files_upload",
  "files_to_drive",
  "native_act",
  "native_launch",
  "vision_act",
  "secret_fill",
  "fill_credential",
  "undo",
  "undo_run_step",
  "run_action",
  "run_control",
  "manual_edit",
  "replay_run",
  "agent_spawn",
  "agent_merge",
  "sheet_run",
  "compete",
]);

/** Needs a parent thread to start children under, which an outside client does not have. */
const THREAD_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "agent_spawn",
  "agent_merge",
  "sheet_run",
  "compete",
]);

/**
 * Explicit read-only tool allowlist for external/untrusted outside clients.
 * Any tool not listed in this allowlist (or the full-access external allowlist below) is DENIED
 * by default.
 */
const EXTERNAL_READ_TOOL_ALLOWLIST: ReadonlySet<string> = new Set([
  "browser_tabs",
  "browser_status",
  "browser_snapshot",
  "browser_wait_for",
  "page_map",
  "space_read",
  "subscribe",
  "wait_event",
  "site_tools",
  "read",
  "manual_read",
  "prefs_read",
  "plan_set",
  "plan_step_done",
  "run_receipt",
  "persona_list",
  "replay_find",
]);

/**
 * Explicit interactive tool allowlist for external outside clients with `"full"` access.
 * Excludes files, native OS, vision, secrets/credentials, forms, sheets, subagent spawning,
 * arbitrary JS eval/script writes, and all unclassified tools.
 */
const EXTERNAL_WRITE_TOOL_ALLOWLIST: ReadonlySet<string> = new Set([
  "browser_request_tab",
  "browser_return_tab",
  "browser_open",
  "browser_close",
  "browser_navigate",
  "browser_act",
  "browser_dialog",
  "site_call",
  "site_teach",
  "replay_run",
  "undo",
]);

/**
 * Whether a client of this kind and access may see and call one tool.
 * External/unknown clients are governed strictly by the explicit external tool allowlist
 * (default-deny for any unclassified tool). First-party privileged access requires explicit
 * authenticated capability (`isFirstPartyTrusted` / `principalType: "first-party-trusted"`).
 */
export function clientMayUseTool(
  kind: OutsideClientKind,
  access: OutsideAccess,
  toolName: string,
  trust?: ClientTrustCapability,
): boolean {
  if (THREAD_ONLY_TOOLS.has(toolName)) return false;

  const isTrustedFirstParty =
    isAuthenticatedFirstPartyClient(trust) && (kind === "claude-code" || kind === "codex");

  if (!isTrustedFirstParty) {
    if (EXTERNAL_READ_TOOL_ALLOWLIST.has(toolName)) return true;
    if (access === "full" && EXTERNAL_WRITE_TOOL_ALLOWLIST.has(toolName)) return true;
    return false;
  }

  if (access === "read-only" && WRITE_TOOLS.has(toolName)) return false;
  return true;
}

export interface ExposureSnapshot {
  readonly kind: OutsideClientKind;
  readonly access: OutsideAccess;
  readonly isFirstPartyTrusted: boolean;
  readonly tools: ReadonlySet<string>;
}

export interface ExposureRegistry {
  /** The first call for a session fixes its list; later calls return the same snapshot. */
  readonly forOutsideSession: (input: {
    readonly sessionId: string;
    readonly label: string;
    readonly access: OutsideAccess;
    readonly registered: ReadonlyArray<string>;
    readonly isFirstPartyTrusted?: boolean | undefined;
    readonly principalType?: AuthenticatedPrincipalType | undefined;
  }) => ExposureSnapshot;
  readonly forgetSession: (sessionId: string) => void;
}

const MAX_SESSIONS = 256;

export function makeExposureRegistry(): ExposureRegistry {
  const snapshots = new Map<string, ExposureSnapshot>();
  return {
    forOutsideSession: ({
      sessionId,
      label,
      access,
      registered,
      isFirstPartyTrusted,
      principalType,
    }) => {
      const existing = snapshots.get(sessionId);
      if (existing !== undefined) return existing;
      const trust: ClientTrustCapability = { isFirstPartyTrusted, principalType };
      const trustedFirstParty = isAuthenticatedFirstPartyClient(trust);
      const kind = classifyOutsideClient(label, trust);
      const snapshot: ExposureSnapshot = {
        kind,
        access,
        isFirstPartyTrusted: trustedFirstParty,
        tools: new Set(registered.filter((name) => clientMayUseTool(kind, access, name, trust))),
      };
      snapshots.set(sessionId, snapshot);
      for (const oldest of snapshots.keys()) {
        if (snapshots.size <= MAX_SESSIONS) break;
        snapshots.delete(oldest);
      }
      return snapshot;
    },
    forgetSession: (sessionId) => {
      snapshots.delete(sessionId);
    },
  };
}

export interface PersonaBindings {
  readonly bind: (threadId: string, persona: Persona) => void;
  readonly personaOf: (threadId: string) => Persona | undefined;
  readonly unbind: (threadId: string) => void;
  /** A bound thread sees only its persona's Wheelhouse tools plus T3's own; an unbound one sees everything. */
  readonly threadMayUseTool: (threadId: string, toolName: string) => boolean;
}

export function makePersonaBindings(): PersonaBindings {
  const bound = new Map<string, Persona>();
  return {
    bind: (threadId, persona) => {
      bound.set(threadId, persona);
    },
    personaOf: (threadId) => bound.get(threadId),
    unbind: (threadId) => {
      bound.delete(threadId);
    },
    threadMayUseTool: (threadId, toolName) => {
      const persona = bound.get(threadId);
      if (persona === undefined || !WHEELHOUSE_TOOL_NAMES.has(toolName)) return true;
      return personaToolNames(persona, [toolName]).length > 0;
    },
  };
}
