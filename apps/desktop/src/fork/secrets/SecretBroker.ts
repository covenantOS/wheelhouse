/**
 * The secret broker: fills `cred:` and `totp:` references after the exact-origin guard. Each fill
 * is bound to one main frame, navigation epoch and isolated-world nonce, rechecked in main and
 * again in the page task that inserts; results carry fingerprints, never values.
 */
import { parseSecretRef } from "@t3tools/contracts";

import { fingerprintsOf, parseFingerprintKey } from "./fingerprint.ts";
import type { BrokerHandler, BrokerJob, BrokerResult } from "./jobRegistry.ts";
import { originsMatchExactly } from "./originGuard.ts";
import {
  CLEAR_CHIPS,
  SECRET_STATE,
  bindFocus,
  bindLogin,
  bindOtp,
  chipsScript,
  formApply,
  formScan,
  insertBound,
  type BoundSlot,
  type ChipPayload,
  type InsertOutcome,
} from "./pageScripts.ts";
import { secretDocuments } from "./secretDocuments.ts";
import { msLeftInStep, totpAt, type TotpSecret } from "./totp.ts";

/** The main frame as the main process sees it: which frame, and which navigation of it. */
export interface FrameIdentity {
  readonly frame: string;
  readonly epoch: number;
  readonly url: string;
}

export interface PageDriver {
  readonly webContentsId: number;
  readonly evaluate: <T = unknown>(expression: string) => Promise<T>;
  readonly frame: () => FrameIdentity | null;
}

export interface SecretSources {
  readonly usernames: (origin: string) => Promise<ReadonlyArray<string>>;
  readonly password: (origin: string, username: string) => Promise<string | null>;
  readonly totpSeed: (origin: string, username: string | null) => Promise<TotpSecret | null>;
  readonly totpUsernames: (origin: string) => Promise<ReadonlyArray<string>>;
}

export interface BrokerDeps {
  readonly sources: SecretSources;
  readonly pageFor: (tabId: string) => PageDriver | null;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly nonce?: () => string;
}

interface FocusProbe {
  readonly origin: string;
  readonly topFrame: boolean;
  readonly inFrame: boolean;
  readonly tag: string;
  readonly type: string;
  readonly autocomplete: string;
  readonly name: string;
  readonly id: string;
  readonly editable: boolean;
}

export type FieldRole = "password" | "username";

/** What a focused field is for a login: a password input, a username or email input, or neither. */
export const fieldRole = (probe: FocusProbe): FieldRole | null => {
  if (probe.tag !== "input" || !probe.editable || probe.inFrame || !probe.topFrame) return null;
  if (probe.type === "password" || /current-password|new-password/.test(probe.autocomplete)) {
    return "password";
  }
  if (!["text", "email", "tel", ""].includes(probe.type)) return null;
  if (/username|email/.test(probe.autocomplete) || probe.type === "email") return "username";
  return /user|email|login|account|identifier/i.test(`${probe.name} ${probe.id}`)
    ? "username"
    : null;
};

const no = (job: BrokerJob, reason: string, secretBearing = false): BrokerResult => ({
  id: job.id,
  ok: false,
  reason,
  detail: { secretBearing },
});

const text = (job: BrokerJob, key: string): string => {
  const value = job[key];
  return typeof value === "string" ? value : "";
};

const refOf = (secretRef: string, kind: "cred" | "totp") => {
  try {
    const parsed = parseSecretRef(secretRef as never);
    return parsed.kind === kind ? parsed : null;
  } catch {
    return null;
  }
};

const randomNonce = () =>
  Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

const sameFrame = (left: FrameIdentity | null, right: FrameIdentity | null) =>
  left !== null && right !== null && left.frame === right.frame && left.epoch === right.epoch;

interface Binding {
  readonly job: BrokerJob;
  readonly page: PageDriver;
  readonly origin: string;
  readonly frame: FrameIdentity;
  readonly nonce: string;
}

export const makeBrokerHandlers = (deps: BrokerDeps): Record<string, BrokerHandler> => {
  const nonce = deps.nonce ?? randomNonce;

  /** Pins the page and its main frame before anything is decrypted. */
  const pin = (job: BrokerJob, page: PageDriver | null, origin: string) => {
    if (page === null) return { refused: no(job, "not-found") } as const;
    const frame = page.frame();
    if (frame === null || !originsMatchExactly(frame.url, origin)) {
      return { refused: no(job, "origin-mismatch") } as const;
    }
    return { binding: { job, page, origin, frame, nonce: nonce() } satisfies Binding } as const;
  };

  const probeMatches = (binding: Binding, probe: { origin: string; topFrame: boolean }) =>
    probe.topFrame &&
    originsMatchExactly(probe.origin, binding.origin) &&
    sameFrame(binding.frame, binding.page.frame());

  /**
   * Sends one value to the bound document. Main checks the frame and its epoch synchronously
   * right before the value leaves; the page re-checks nonce, origin and focus as it inserts.
   */
  const insert = async (
    binding: Binding,
    slot: BoundSlot,
    value: string,
    secret: boolean,
  ): Promise<InsertOutcome["status"]> => {
    const now = binding.page.frame();
    if (!sameFrame(binding.frame, now) || now === null) return "navigated";
    if (!originsMatchExactly(now.url, binding.origin)) return "origin-mismatch";
    const settle = secret ? secretDocuments.begin(binding.page.webContentsId, binding.frame) : null;
    let outcome: InsertOutcome;
    try {
      outcome = await binding.page.evaluate<InsertOutcome>(
        insertBound({
          nonce: binding.nonce,
          origin: binding.origin,
          slot,
          value,
          secret,
          mark: nonce(),
        }),
      );
    } catch (cause) {
      settle?.(null, { keep: true });
      throw cause;
    }
    settle?.(outcome.status === "filled" ? outcome.mark : null);
    return outcome.status;
  };

  const filled = (binding: Binding, values: ReadonlyArray<string>): BrokerResult => {
    const key = parseFingerprintKey(binding.job["fingerprintKey"]);
    return {
      id: binding.job.id,
      ok: true,
      reason: "filled",
      detail: {
        secretBearing: true,
        fingerprints: key === null ? [] : values.flatMap((value) => fingerprintsOf(value, key)),
      },
    };
  };

  const typeOtp = async (
    job: BrokerJob,
    page: PageDriver | null,
    origin: string,
    code: () => Promise<string | null>,
  ) => {
    const pinned = pin(job, page, origin);
    if ("refused" in pinned) return pinned.refused;
    const binding = pinned.binding;
    const probe = await binding.page.evaluate<{
      origin: string;
      topFrame: boolean;
      count: number;
      split: boolean;
    }>(bindOtp(binding.nonce));
    if (!probeMatches(binding, probe)) return no(job, "origin-mismatch");
    if (probe.count === 0) return no(job, "not-found");
    const value = await code();
    if (value === null) return no(job, "no-seed");
    const status = await insert(binding, "otp", value, true);
    return status === "filled"
      ? filled(binding, [value])
      : no(job, status, status === "focus-changed");
  };

  return {
    fill: async (job) => {
      const ref = refOf(text(job, "secretRef"), "cred");
      if (ref === null) return no(job, "denied");
      const pinned = pin(job, deps.pageFor(text(job, "tabId")), ref.origin);
      if ("refused" in pinned) return pinned.refused;
      const binding = pinned.binding;
      const probe = await binding.page.evaluate<FocusProbe>(bindFocus(binding.nonce));
      if (!probeMatches(binding, probe)) return no(job, "origin-mismatch");
      const role = fieldRole(probe);
      if (role === null) return no(job, "not-a-secret-field");
      const value =
        role === "username" ? ref.username : await deps.sources.password(ref.origin, ref.username);
      if (value === null) return no(job, "not-found");
      const status = await insert(binding, "focused", value, role === "password");
      if (status !== "filled") return no(job, status);
      return role === "password"
        ? filled(binding, [value])
        : { ...filled(binding, []), detail: { secretBearing: false, fingerprints: [] } };
    },

    fillLogin: async (job) => {
      const ref = refOf(text(job, "secretRef"), "cred");
      if (ref === null) return no(job, "denied");
      const pinned = pin(job, deps.pageFor(text(job, "tabId")), ref.origin);
      if ("refused" in pinned) return pinned.refused;
      const binding = pinned.binding;
      const probe = await binding.page.evaluate<{
        origin: string;
        topFrame: boolean;
        user: boolean;
        pass: boolean;
      }>(bindLogin(binding.nonce));
      if (!probeMatches(binding, probe)) return no(job, "origin-mismatch");
      if (!probe.pass) return no(job, "not-a-secret-field");
      const password = await deps.sources.password(ref.origin, ref.username);
      if (password === null) return no(job, "not-found");
      if (probe.user) {
        const typedUser = await insert(binding, "user", ref.username, false);
        if (typedUser !== "filled") return no(job, typedUser);
      }
      const status = await insert(binding, "pass", password, true);
      return status === "filled" ? filled(binding, [password]) : no(job, status);
    },

    totp: async (job) => {
      const origin = text(job, "origin");
      return typeOtp(job, deps.pageFor(text(job, "tabId")), origin, async () => {
        const seed = await deps.sources.totpSeed(origin, null);
        if (seed === null) return null;
        let at = deps.now();
        if (msLeftInStep(seed, at) < 1_500) {
          await deps.sleep(msLeftInStep(seed, at) + 200);
          at = deps.now();
        }
        return totpAt(seed, at);
      });
    },

    otpCode: async (job) =>
      typeOtp(job, deps.pageFor(text(job, "tabId")), text(job, "origin"), async () =>
        text(job, "code"),
      ),

    secretState: async (job) => {
      const page = deps.pageFor(text(job, "tabId"));
      const done = (bearing: boolean): BrokerResult => ({
        id: job.id,
        ok: true,
        reason: "done",
        detail: { bearing },
      });
      if (page === null) return done(false);
      const pinned = secretDocuments.get(page.webContentsId);
      if (secretDocuments.pending(page.webContentsId)) return done(true);
      if (pinned === null || !sameFrame(pinned.frame, page.frame())) {
        secretDocuments.clear(page.webContentsId);
        return done(false);
      }
      const state = await page.evaluate<{ bearing: boolean }>(SECRET_STATE);
      if (!state.bearing) secretDocuments.clear(page.webContentsId);
      return done(state.bearing);
    },

    refs: async (job) => {
      const origin = text(job, "origin");
      const [names, seeds] = await Promise.all([
        deps.sources.usernames(origin),
        deps.sources.totpUsernames(origin),
      ]);
      return {
        id: job.id,
        ok: true,
        reason: "done",
        detail: { refs: names.map((name) => `cred:${origin}#${name}`), hasTotp: seeds.length > 0 },
      };
    },

    hasTotp: async (job) => {
      const seeds = await deps.sources.totpUsernames(text(job, "origin"));
      return { id: job.id, ok: true, reason: "done", detail: { hasTotp: seeds.length > 0 } };
    },

    formRead: async (job) => {
      const page = deps.pageFor(text(job, "tabId"));
      if (page === null) return no(job, "not-found");
      const selector = typeof job["selector"] === "string" ? job["selector"] : null;
      const data = await page.evaluate<{ origin: string; fields: unknown[] }>(formScan(selector));
      if (!originsMatchExactly(page.frame()?.url ?? "", data.origin))
        return no(job, "origin-mismatch");
      return { id: job.id, ok: true, reason: "done", data };
    },

    formFill: async (job) => {
      const page = deps.pageFor(text(job, "tabId"));
      if (page === null) return no(job, "not-found");
      if (!originsMatchExactly(page.frame()?.url ?? "", text(job, "origin")))
        return no(job, "origin-mismatch");
      const fields = (job["fields"] as ReadonlyArray<{ marker: string; value: string }>) ?? [];
      const chips = (job["chips"] as ReadonlyArray<ChipPayload>) ?? [];
      const result = await page.evaluate<{ applied: number; refused: string[] }>(formApply(fields));
      await page.evaluate(CLEAR_CHIPS);
      if (result.applied > 0) await page.evaluate(chipsScript(chips));
      return {
        id: job.id,
        ok: result.applied > 0,
        reason: result.applied > 0 ? "done" : "not-found",
        data: { applied: result.applied },
      };
    },
  };
};
