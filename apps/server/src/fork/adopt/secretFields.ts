import {
  AntigravitySettings,
  ClaudeSettings,
  CodexSettings,
  isSecretSetting,
  secretSettingsFields,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { acpRegistryClient } from "@t3tools/provider-acp-registry/client";
import { cursorClient } from "@t3tools/provider-cursor/client";
import { fxClient } from "@t3tools/provider-fx/client";
import { grokClient } from "@t3tools/provider-grok/client";
import { kiroClient } from "@t3tools/provider-kiro/client";
import { museClient } from "@t3tools/provider-muse/client";
import { openCodeClient } from "@t3tools/provider-opencode/client";
import { piClient } from "@t3tools/provider-pi/client";

export const SECRET_REDACTED_MARKER = "••••••";

type ProviderSettingsSchema = { readonly fields: Readonly<Record<string, Schema.Top>> };

const PROVIDER_SCHEMAS: ReadonlyMap<string, ProviderSettingsSchema> = new Map<
  string,
  ProviderSettingsSchema
>([
  ["codex", CodexSettings],
  ["claudeAgent", ClaudeSettings],
  ["antigravity", AntigravitySettings],
  ...[
    cursorClient,
    fxClient,
    grokClient,
    kiroClient,
    museClient,
    openCodeClient,
    piClient,
    acpRegistryClient,
  ].map((definition) => [definition.driverKind as string, definition.settingsSchema] as const),
]);

export const PROVIDER_SECRET_FIELDS: ReadonlyMap<string, ReadonlyArray<string>> = new Map(
  [...PROVIDER_SCHEMAS].map(([driver, schema]) => [driver, secretSettingsFields(schema)]),
);

/**
 * The provider config fields declared non-secret by their own schemas — the only ones adoption
 * copies. A driver with no schema gets an empty list, so every field goes to a re-entry slot.
 */
export const PROVIDER_CONFIG_ALLOWLIST: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  [...PROVIDER_SCHEMAS].map(([driver, schema]) => [
    driver,
    new Set(Object.keys(schema.fields).filter((field) => !isSecretSetting(schema.fields[field]!))),
  ]),
);

const CONFIG_KEY_SECRET =
  /(api[-_]?key|apikey|token|secret|passw(or)?d|credential|bearer|cookie|private[-_]?key|authorization|access[-_]?key|session[-_]?key)/i;

const HEADER_NAME_SECRET: ReadonlySet<string> = new Set([
  "authorization",
  "auth",
  "token",
  "apikey",
  "key",
  "secret",
  "sig",
  "signature",
  "cookie",
  "bearer",
  "credential",
  "credentials",
  "session",
  "password",
  "passwd",
  "pwd",
  "jwt",
]);

const CREDENTIAL_PARAM_SEGMENT: ReadonlySet<string> = new Set([
  "token",
  "key",
  "apikey",
  "secret",
  "sig",
  "signature",
  "auth",
  "password",
  "passwd",
  "pwd",
  "credential",
  "credentials",
  "bearer",
  "jwt",
  "session",
  "sessionid",
  "sas",
  "sext",
  "hmac",
  "assertion",
  "code",
]);

const SCHEMED_SECRET = /^\s*(bearer|basic|digest|token|oauth)\s+\S{6,}/i;
const KNOWN_TOKEN_PREFIX =
  /^(sk-|pk-|ghp_|gho_|ghu_|ghs_|ghr_|glpat-|github_pat_|xox[baprs]-|xapp-|hf_|AIza|AKIA|ASIA|ya29\.|dop_v1_|npm_|pypi-|figd_|shpat_|SG\.|whsec_|sbp_|pat_|lin_api_|sk-ant-|sk-proj-|sk_live_|pk_live_|rk_live_|eyJ[A-Za-z0-9_-]{8,})/i;
const OPAQUE_TOKEN_SHAPE = /^[A-Za-z0-9_+\-/=.~]{24,}$/;

const looksOpaqueToken = (value: string): boolean =>
  !/^[/.~]/u.test(value) &&
  OPAQUE_TOKEN_SHAPE.test(value) &&
  /[a-z]/.test(value) &&
  /[A-Z]/.test(value) &&
  /[0-9]/.test(value);

export const configKeyLooksSecret = (key: string): boolean => CONFIG_KEY_SECRET.test(key);

/** A header name split on separators holds a credential word, like X-Auth or Authorization. */
export const headerNameLooksSecret = (name: string): boolean =>
  name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((segment) => HEADER_NAME_SECRET.has(segment));

/** A map key that holds header name/value pairs, like headers or requestHeaders. */
export const headerMapKeyLooks = (key: string): boolean => /headers?$/i.test(key);

const paramNameCarriesCredentials = (name: string): boolean =>
  name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((segment) => CREDENTIAL_PARAM_SEGMENT.has(segment));

export const urlCarriesCredentials = (value: string): boolean => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username !== "" || url.password !== "") return true;
  const names = [...url.searchParams.keys()];
  const fragment = url.hash.startsWith("#") ? url.hash.slice(1) : "";
  if (fragment.includes("="))
    for (const name of new URLSearchParams(fragment).keys()) names.push(name);
  return names.some(paramNameCarriesCredentials);
};

/** A string that is itself credential-shaped: a schemed header value, a known token, or opaque. */
export const stringValueLooksSecret = (value: string): boolean =>
  SCHEMED_SECRET.test(value) || KNOWN_TOKEN_PREFIX.test(value) || looksOpaqueToken(value);
