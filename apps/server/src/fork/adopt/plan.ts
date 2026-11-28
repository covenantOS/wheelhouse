import {
  DEFAULT_SERVER_SETTINGS,
  ModelFavorite,
  ModelSelection,
  ProviderInstanceConfig,
  ProviderInstanceId,
  ProviderModelPreferences,
  TextGeneratorConfig,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import {
  PROVIDER_CONFIG_ALLOWLIST,
  PROVIDER_SECRET_FIELDS,
  SECRET_REDACTED_MARKER,
  configKeyLooksSecret,
  headerMapKeyLooks,
  headerNameLooksSecret,
  stringValueLooksSecret,
  urlCarriesCredentials,
} from "./secretFields.ts";

export type AdoptItemKind =
  | "provider-instance"
  | "favorites"
  | "model-preferences"
  | "model-selection"
  | "text-generator";

export type AdoptItemStatus = "add" | "update" | "unchanged" | "conflict" | "overwrite";

export interface AdoptItem {
  readonly key: string;
  readonly kind: AdoptItemKind;
  readonly label: string;
  readonly detail: string;
  readonly status: AdoptItemStatus;
}

export type ReentryKind = "environment" | "config" | "secret-reference";

export interface ReentryEntry {
  readonly itemKey: string;
  readonly label: string;
  readonly field: string;
  readonly kind: ReentryKind;
  readonly secretProvider?: string;
}

export interface NotCopied {
  readonly name: string;
  readonly reason: string;
}

export interface AdoptWrites {
  readonly instances: Readonly<Record<string, ProviderInstanceConfig>>;
  readonly favorites: ReadonlyArray<typeof ModelFavorite.Type> | undefined;
  readonly providerModelPreferences: Readonly<Record<string, unknown>> | undefined;
  readonly selections: Readonly<Record<string, unknown>>;
  readonly textGenerators: Readonly<Record<string, TextGeneratorConfig>>;
  readonly records: Readonly<Record<string, string>>;
}

export interface AdoptPlan {
  readonly items: ReadonlyArray<AdoptItem>;
  readonly reentry: ReadonlyArray<ReentryEntry>;
  readonly notCopied: ReadonlyArray<NotCopied>;
  readonly notes: ReadonlyArray<string>;
  readonly writes: AdoptWrites;
}

export type CurrentSettings = Pick<
  ServerSettings,
  | "providerInstances"
  | "favorites"
  | "providerModelPreferences"
  | "defaultModelSelection"
  | "fallbackModelSelection"
  | "textGenerationModelSelection"
  | "textGenerators"
>;

export interface PlanInput {
  readonly source: unknown;
  readonly current: CurrentSettings;
  readonly recorded: Readonly<Record<string, string>>;
  readonly overwrite: ReadonlySet<string>;
  readonly secretFields?: ReadonlyMap<string, ReadonlyArray<string>>;
  readonly configAllowlist?: ReadonlyMap<string, ReadonlySet<string>>;
}

type Json = Record<string, unknown>;
type EnvironmentVariable = NonNullable<ProviderInstanceConfig["environment"]>[number];

const lookup = <T>(record: object, key: string): T | undefined =>
  Object.hasOwn(record, key) ? (record as Record<string, T>)[key] : undefined;

const isRecord = (value: unknown): value is Json =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .toSorted()
        .filter((key) => value[key] !== undefined)
        .map((key) => [key, canonical(value[key])]),
    );
  }
  return value;
};

const hashValue = (value: unknown): string => {
  const text = JSON.stringify(canonical(value)) ?? "";
  let first = 0xdeadbeef;
  let second = 0x41c6ce57;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    first = Math.imul(first ^ code, 2654435761);
    second = Math.imul(second ^ code, 1597334677);
  }
  first =
    Math.imul(first ^ (first >>> 16), 2246822507) ^ Math.imul(second ^ (second >>> 13), 3266489909);
  second =
    Math.imul(second ^ (second >>> 16), 2246822507) ^ Math.imul(first ^ (first >>> 13), 3266489909);
  return `${(first >>> 0).toString(16).padStart(8, "0")}${(second >>> 0).toString(16).padStart(8, "0")}`;
};

const isInstanceId = Schema.is(ProviderInstanceId);
const decodeInstance = Schema.decodeUnknownOption(ProviderInstanceConfig);
const decodeFavorites = Schema.decodeUnknownOption(Schema.Array(ModelFavorite));
const decodePreferences = Schema.decodeUnknownOption(ProviderModelPreferences);
const decodeSelection = Schema.decodeUnknownOption(ModelSelection);
const decodeTextGenerator = Schema.decodeUnknownOption(TextGeneratorConfig);

const isReference = (value: unknown): value is { provider: string; reference: string } =>
  isRecord(value) && typeof value.provider === "string" && typeof value.reference === "string";

const sameEnvironmentName = (left: EnvironmentVariable, right: EnvironmentVariable) =>
  left.name === right.name;

interface ScrubbedConfig {
  readonly clean: unknown;
  readonly removed: ReadonlyArray<string>;
}

const stringCarriesCredentials = (value: unknown): value is string =>
  typeof value === "string" && (urlCarriesCredentials(value) || stringValueLooksSecret(value));

/** A header name/value pair, in either supported shape: {name,value} or a [name,value] tuple. */
const headerPairOf = (entry: unknown): { name: string; value: unknown } | null => {
  if (Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string")
    return { name: entry[0], value: entry[1] };
  if (isRecord(entry) && typeof entry.name === "string" && "value" in entry)
    return { name: entry.name, value: entry.value };
  return null;
};

const headerPairLooksSecret = (entry: unknown): boolean => {
  const pair = headerPairOf(entry);
  return (
    pair !== null &&
    (headerNameLooksSecret(pair.name) ||
      isReference(pair.value) ||
      stringCarriesCredentials(pair.value))
  );
};

const scrubDeep = (value: unknown, path: string, removed: string[]): unknown => {
  if (Array.isArray(value)) {
    const next: unknown[] = [];
    for (const [index, entry] of value.entries()) {
      const here = `${path}[${index}]`;
      if (stringCarriesCredentials(entry) || isReference(entry) || headerPairLooksSecret(entry)) {
        removed.push(here);
        continue;
      }
      next.push(scrubDeep(entry, here, removed));
    }
    return next;
  }
  if (isRecord(value)) {
    const next: Json = {};
    for (const [key, entry] of Object.entries(value)) {
      const here = path === "" ? key : `${path}.${key}`;
      if (
        configKeyLooksSecret(key) ||
        entry === SECRET_REDACTED_MARKER ||
        isReference(entry) ||
        stringCarriesCredentials(entry) ||
        headerPairLooksSecret(entry)
      ) {
        removed.push(here);
        continue;
      }
      if (headerMapKeyLooks(key) && isRecord(entry)) {
        const cleanHeaders: Json = {};
        for (const [name, headerValue] of Object.entries(entry)) {
          const headerPath = `${here}.${name}`;
          if (
            headerNameLooksSecret(name) ||
            isReference(headerValue) ||
            stringCarriesCredentials(headerValue)
          ) {
            removed.push(headerPath);
            continue;
          }
          cleanHeaders[name] = scrubDeep(headerValue, headerPath, removed);
        }
        next[key] = cleanHeaders;
        continue;
      }
      if (headerMapKeyLooks(key) && Array.isArray(entry)) {
        const cleanHeaders: unknown[] = [];
        for (const [index, item] of entry.entries()) {
          const headerPath = `${here}[${index}]`;
          if (headerPairLooksSecret(item) || stringCarriesCredentials(item)) {
            removed.push(headerPath);
            continue;
          }
          cleanHeaders.push(scrubDeep(item, headerPath, removed));
        }
        next[key] = cleanHeaders;
        continue;
      }
      next[key] = scrubDeep(entry, here, removed);
    }
    return next;
  }
  return value;
};

const SECRET_FLAG =
  /^--?[\w-]*(key|token|secret|passw|auth|cred|cookie|session|bearer)[\w-]*(=|$)/i;

const urlHasParameters = (value: string): boolean => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return url.username !== "" || url.password !== "" || url.search !== "" || url.hash.includes("=");
};

const wordMayCarrySecret = (word: string): boolean =>
  SECRET_FLAG.test(word) || urlHasParameters(word);

const freeFormMayCarrySecret = (entry: unknown): boolean => {
  const words = (value: string) => value.split(/\s+/).filter((word) => word !== "");
  if (typeof entry === "string") return words(entry).some(wordMayCarrySecret);
  if (Array.isArray(entry))
    return entry.some((item) => typeof item === "string" && words(item).some(wordMayCarrySecret));
  return false;
};

/**
 * Only fields the provider's own schema declares non-secret are copied; every other top-level
 * key — known or not — is withheld and listed for re-entry. Values inside kept fields are still
 * scrubbed in depth so a credential hidden under an allowed key does not pass.
 */
const scrubConfig = (
  config: unknown,
  allowlist: ReadonlySet<string>,
  schemaSecretFields: ReadonlyArray<string>,
): ScrubbedConfig => {
  if (!isRecord(config))
    return { clean: undefined, removed: config === undefined ? [] : ["config"] };
  const removed: string[] = [];
  const keep: Json = {};
  for (const [key, entry] of Object.entries(config)) {
    if (
      !allowlist.has(key) ||
      schemaSecretFields.includes(key) ||
      configKeyLooksSecret(key) ||
      entry === SECRET_REDACTED_MARKER ||
      isReference(entry) ||
      freeFormMayCarrySecret(entry)
    ) {
      removed.push(key);
      continue;
    }
    keep[key] = entry;
  }
  return { clean: scrubDeep(keep, "", removed), removed };
};

interface SplitInstance {
  readonly clean: ProviderInstanceConfig;
  readonly secretEnvironment: ReadonlyArray<EnvironmentVariable>;
  readonly secretConfig: Readonly<Record<string, unknown>>;
  readonly reentry: ReadonlyArray<Omit<ReentryEntry, "itemKey" | "label">>;
}

const PATH_SEGMENTS = /[^.[\]]+|\[\d+\]/g;

const readPath = (value: unknown, field: string): unknown => {
  let node = value;
  for (const segment of field.match(PATH_SEGMENTS) ?? []) {
    const key = segment.startsWith("[") ? Number(segment.slice(1, -1)) : segment;
    node =
      (Array.isArray(node) || isRecord(node)) && key in node
        ? (node as Record<string | number, unknown>)[key]
        : undefined;
    if (node === undefined) return undefined;
  }
  return node;
};

const assignPath = (target: Json, field: string, value: unknown): void => {
  const segments = field.match(PATH_SEGMENTS) ?? [];
  let node: Record<string | number, unknown> = target;
  for (const [index, segment] of segments.slice(0, -1).entries()) {
    const key = segment.startsWith("[") ? Number(segment.slice(1, -1)) : segment;
    const nextKey = segments[index + 1]?.startsWith("[") ? ([] as unknown[]) : {};
    node[key] ??= nextKey;
    node = node[key] as Record<string | number, unknown>;
  }
  const last = segments[segments.length - 1];
  if (last !== undefined) node[last.startsWith("[") ? Number(last.slice(1, -1)) : last] = value;
};

const mergeDeep = (base: unknown, extra: unknown): unknown => {
  if (isRecord(base) && isRecord(extra)) {
    const merged: Json = { ...base };
    for (const [key, entry] of Object.entries(extra))
      merged[key] = key in merged ? mergeDeep(merged[key], entry) : entry;
    return merged;
  }
  return extra;
};

const splitInstance = (
  instance: ProviderInstanceConfig,
  secretFields: ReadonlyMap<string, ReadonlyArray<string>>,
  allowlist: ReadonlyMap<string, ReadonlySet<string>>,
): SplitInstance => {
  const reentry: Array<Omit<ReentryEntry, "itemKey" | "label">> = [];
  const secretEnvironment: EnvironmentVariable[] = [];
  const cleanEnvironment: EnvironmentVariable[] = [];
  // Every environment value is withheld — a credential split across several variables never
  // shows a token shape in any one of them. The name stays so the user sees which slots to fill.
  for (const variable of instance.environment ?? []) {
    secretEnvironment.push(variable);
    cleanEnvironment.push({
      name: variable.name,
      value: "",
      sensitive: variable.sensitive,
    });
    reentry.push(
      typeof variable.value === "string"
        ? { field: variable.name, kind: "environment" }
        : {
            field: variable.name,
            kind: "secret-reference",
            secretProvider: variable.value.provider,
          },
    );
  }
  const { clean: cleanConfig, removed } = scrubConfig(
    instance.config,
    allowlist.get(instance.driver) ?? new Set<string>(),
    secretFields.get(instance.driver) ?? [],
  );
  const secretConfig: Record<string, unknown> = {};
  const removedValue = (field: string): unknown =>
    field === "config" && !isRecord(instance.config)
      ? instance.config
      : readPath(instance.config, field);
  for (const field of removed) {
    const value = removedValue(field);
    if (value !== undefined && isRecord(instance.config)) assignPath(secretConfig, field, value);
  }
  for (const field of removed) {
    const value = removedValue(field);
    reentry.push({
      field,
      kind: isReference(value) ? "secret-reference" : "config",
      ...(isReference(value) ? { secretProvider: value.provider } : {}),
    });
  }
  const { environment: _environment, config: _config, ...rest } = instance;
  return {
    clean: {
      ...rest,
      ...(cleanEnvironment.length > 0 ? { environment: cleanEnvironment } : {}),
      ...(cleanConfig !== undefined &&
      !(isRecord(cleanConfig) && Object.keys(cleanConfig).length === 0)
        ? { config: cleanConfig }
        : {}),
    },
    secretEnvironment,
    secretConfig,
    reentry,
  };
};

const comparable = (instance: ProviderInstanceConfig) => ({
  driver: instance.driver,
  displayName: instance.displayName,
  accentColor: instance.accentColor,
  enabled: instance.enabled ?? true,
  environment: [...(instance.environment ?? [])].toSorted((a, b) => a.name.localeCompare(b.name)),
  config: instance.config ?? {},
});

const isUntouchedInstance = (instance: ProviderInstanceConfig): boolean => {
  const view = comparable(instance);
  return (
    view.displayName === undefined &&
    view.accentColor === undefined &&
    view.enabled &&
    view.environment.length === 0 &&
    isRecord(view.config) &&
    Object.keys(view.config).length === 0
  );
};

interface Decision {
  readonly status: AdoptItemStatus;
  readonly write: boolean;
}

const decide = (input: {
  readonly key: string;
  readonly desiredHash: string;
  readonly currentHash: string | undefined;
  readonly recordedHash: string | undefined;
  readonly overwrite: ReadonlySet<string>;
}): Decision => {
  if (input.currentHash === undefined) return { status: "add", write: true };
  if (input.currentHash === input.desiredHash) return { status: "unchanged", write: false };
  if (input.recordedHash !== undefined && input.currentHash === input.recordedHash) {
    return { status: "update", write: true };
  }
  if (input.overwrite.has(input.key)) return { status: "overwrite", write: true };
  return { status: "conflict", write: false };
};

const pathPointsIntoT3 = (value: unknown): boolean => {
  if (typeof value === "string") return /[\\/]\.t3(?:[\\/]|$)/u.test(value);
  if (Array.isArray(value)) return value.some(pathPointsIntoT3);
  if (isRecord(value)) return Object.values(value).some(pathPointsIntoT3);
  return false;
};

const driverLabel = (id: string, instance: ProviderInstanceConfig) =>
  instance.displayName ?? (id === instance.driver ? id : `${id} (${instance.driver})`);

const modelCount = (config: unknown): number =>
  isRecord(config) && Array.isArray(config.customModels) ? config.customModels.length : 0;

export const buildPlan = (input: PlanInput): AdoptPlan => {
  const secretFields = input.secretFields ?? PROVIDER_SECRET_FIELDS;
  const allowlist = input.configAllowlist ?? PROVIDER_CONFIG_ALLOWLIST;
  const source = isRecord(input.source) ? input.source : {};
  const items: AdoptItem[] = [];
  const reentry: ReentryEntry[] = [];
  const notCopied: NotCopied[] = [];
  const notes: string[] = [];
  const records: Record<string, string> = {};
  const instanceWrites: Record<string, ProviderInstanceConfig> = {};
  const futureInstanceIds = new Set(Object.keys(input.current.providerInstances));

  const sourceInstances = isRecord(source.providerInstances) ? source.providerInstances : {};
  for (const [id, raw] of Object.entries(sourceInstances)) {
    const decoded = isInstanceId(id) ? decodeInstance(raw) : undefined;
    if (decoded === undefined || decoded._tag !== "Some") {
      notCopied.push({
        name: id,
        reason: "Its settings do not match a provider instance, so it was skipped.",
      });
      continue;
    }
    const key = `provider:${id}`;
    const label = driverLabel(id, decoded.value);
    const split = splitInstance(decoded.value, secretFields, allowlist);
    for (const entry of split.reentry) reentry.push({ ...entry, itemKey: key, label });
    if (pathPointsIntoT3(decoded.value.config)) {
      notes.push(
        `${label} points at a folder inside T3 Code's data directory, so both apps share it until you change the path.`,
      );
    }
    futureInstanceIds.add(id);
    const currentRaw = Object.hasOwn(input.current.providerInstances, id)
      ? lookup<ProviderInstanceConfig>(input.current.providerInstances, id)
      : undefined;
    const currentSplit =
      currentRaw === undefined ? undefined : splitInstance(currentRaw, secretFields, allowlist);
    const desiredHash = hashValue(comparable(split.clean));
    const rawCurrentHash =
      currentSplit === undefined ? undefined : hashValue(comparable(currentSplit.clean));
    const currentHash =
      currentSplit !== undefined &&
      rawCurrentHash !== desiredHash &&
      rawCurrentHash !== input.recorded[key] &&
      isUntouchedInstance(currentSplit.clean)
        ? undefined
        : rawCurrentHash;
    const decision = decide({
      key,
      desiredHash,
      currentHash,
      recordedHash: input.recorded[key],
      overwrite: input.overwrite,
    });
    const models = modelCount(split.clean.config);
    const enabled = split.clean.enabled === false ? "off" : "on";
    items.push({
      key,
      kind: "provider-instance",
      label,
      detail: `${decoded.value.driver}, ${enabled}${models > 0 ? `, ${models} custom model${models === 1 ? "" : "s"}` : ""}`,
      status: decision.status,
    });
    if (decision.write) {
      const mergedEnvironment = [
        ...(currentSplit?.secretEnvironment ?? []),
        ...(split.clean.environment ?? []).filter(
          (variable) =>
            !(currentSplit?.secretEnvironment ?? []).some((current) =>
              sameEnvironmentName(current, variable),
            ),
        ),
      ];
      instanceWrites[id] = {
        ...split.clean,
        ...(mergedEnvironment.length > 0 ? { environment: mergedEnvironment } : {}),
        ...(currentSplit !== undefined && Object.keys(currentSplit.secretConfig).length > 0
          ? {
              config: mergeDeep(
                isRecord(split.clean.config) ? split.clean.config : {},
                currentSplit.secretConfig,
              ) as ProviderInstanceConfig["config"],
            }
          : {}),
      };
      records[key] = desiredHash;
    } else if (decision.status === "unchanged" && input.recorded[key] === undefined) {
      records[key] = desiredHash;
    }
  }

  let favorites: AdoptWrites["favorites"];
  if (Array.isArray(source.favorites)) {
    const decoded = decodeFavorites(source.favorites);
    if (decoded._tag === "Some") {
      const existing = input.current.favorites ?? [];
      const known = new Set(existing.map((entry) => `${entry.provider}\u0000${entry.model}`));
      const added = decoded.value.filter(
        (entry) => !known.has(`${entry.provider}\u0000${entry.model}`),
      );
      items.push({
        key: "favorites",
        kind: "favorites",
        label: "Favorite models",
        detail: `${decoded.value.length} in T3 Code, ${added.length} new here`,
        status: added.length > 0 ? "add" : "unchanged",
      });
      if (added.length > 0) favorites = [...existing, ...added];
    } else {
      notCopied.push({ name: "favorites", reason: "The list does not match the expected shape." });
    }
  }

  let providerModelPreferences: AdoptWrites["providerModelPreferences"];
  if (isRecord(source.providerModelPreferences)) {
    const decoded = decodePreferences(source.providerModelPreferences);
    if (decoded._tag === "Some") {
      const merged: Record<string, unknown> = { ...input.current.providerModelPreferences };
      let wrote = false;
      for (const [provider, desired] of Object.entries(decoded.value)) {
        const key = `preferences:${provider}`;
        const current = lookup<{
          hiddenModels: ReadonlyArray<string>;
          modelOrder: ReadonlyArray<string>;
        }>(input.current.providerModelPreferences ?? {}, provider);
        const empty =
          current === undefined ||
          (current.hiddenModels.length === 0 && current.modelOrder.length === 0);
        const desiredHash = hashValue(desired);
        const decision = decide({
          key,
          desiredHash,
          currentHash: empty ? undefined : hashValue(current),
          recordedHash: input.recorded[key],
          overwrite: input.overwrite,
        });
        items.push({
          key,
          kind: "model-preferences",
          label: `Model order and hidden models for ${provider}`,
          detail: `${desired.hiddenModels.length} hidden, ${desired.modelOrder.length} ordered`,
          status: decision.status,
        });
        if (decision.write) {
          merged[provider] = desired;
          records[key] = desiredHash;
          wrote = true;
        }
      }
      if (wrote) providerModelPreferences = merged;
    } else {
      notCopied.push({
        name: "providerModelPreferences",
        reason: "The preferences do not match the expected shape.",
      });
    }
  }

  const selections: Record<string, unknown> = {};
  const defaultsBySelection: Record<string, unknown> = {
    defaultModelSelection: DEFAULT_SERVER_SETTINGS.defaultModelSelection,
    fallbackModelSelection: DEFAULT_SERVER_SETTINGS.fallbackModelSelection,
    textGenerationModelSelection: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection,
  };
  for (const name of [
    "defaultModelSelection",
    "fallbackModelSelection",
    "textGenerationModelSelection",
  ] as const) {
    const raw = source[name];
    if (raw === undefined || raw === null) continue;
    const decoded = decodeSelection(raw);
    if (decoded._tag !== "Some") {
      notCopied.push({ name, reason: "The selection does not match the expected shape." });
      continue;
    }
    if (!futureInstanceIds.has(decoded.value.instanceId)) {
      notCopied.push({
        name,
        reason: `It names ${decoded.value.instanceId}, which is not a provider here.`,
      });
      continue;
    }
    const key = `selection:${name}`;
    const current = input.current[name];
    const atDefault =
      current === null || hashValue(current) === hashValue(defaultsBySelection[name]);
    const desiredHash = hashValue(decoded.value);
    const decision = decide({
      key,
      desiredHash,
      currentHash: atDefault ? undefined : hashValue(current),
      recordedHash: input.recorded[key],
      overwrite: input.overwrite,
    });
    items.push({
      key,
      kind: "model-selection",
      label: name,
      detail: `${decoded.value.instanceId}: ${decoded.value.model}`,
      status: decision.status,
    });
    if (decision.write) {
      selections[name] = decoded.value;
      records[key] = desiredHash;
    }
  }

  const textGeneratorWrites: Record<string, TextGeneratorConfig> = {};
  if (isRecord(source.textGenerators)) {
    for (const [id, raw] of Object.entries(source.textGenerators)) {
      const decoded = isInstanceId(id) ? decodeTextGenerator(raw) : undefined;
      if (decoded === undefined || decoded._tag !== "Some") {
        notCopied.push({
          name: `textGenerators.${id}`,
          reason: "It does not match a text generator.",
        });
        continue;
      }
      const key = `generator:${id}`;
      const label = decoded.value.label ?? id;
      const hadSecret = decoded.value.apiKey !== "";
      const clean: TextGeneratorConfig = { ...decoded.value, apiKey: "" };
      if (hadSecret || isReference(decoded.value.apiKey)) {
        reentry.push({
          itemKey: key,
          label,
          field: "apiKey",
          kind: isReference(decoded.value.apiKey) ? "secret-reference" : "config",
          ...(isReference(decoded.value.apiKey)
            ? { secretProvider: decoded.value.apiKey.provider }
            : {}),
        });
      }
      const current = Object.hasOwn(input.current.textGenerators, id)
        ? lookup<TextGeneratorConfig>(input.current.textGenerators, id)
        : undefined;
      const currentClean = current === undefined ? undefined : { ...current, apiKey: "" };
      const desiredHash = hashValue(clean);
      const decision = decide({
        key,
        desiredHash,
        currentHash: currentClean === undefined ? undefined : hashValue(currentClean),
        recordedHash: input.recorded[key],
        overwrite: input.overwrite,
      });
      items.push({
        key,
        kind: "text-generator",
        label,
        detail: `${decoded.value.kind}, ${decoded.value.enabled ? "on" : "off"}`,
        status: decision.status,
      });
      if (decision.write) {
        textGeneratorWrites[id] = { ...clean, apiKey: current?.apiKey ?? "" };
        records[key] = desiredHash;
      }
    }
  }

  const named = (name: string, reason: string) => {
    const value = source[name];
    if (value === undefined || (isRecord(value) && Object.keys(value).length === 0)) return;
    notCopied.push({ name, reason });
  };
  named(
    "secretProviders",
    "Secret provider definitions are not copied. Re-add them in Settings, then pick them again for the credentials that used them.",
  );
  named(
    "usageLimitSources",
    "Usage limit sources hold management keys, so they are left for you to re-add.",
  );
  named("cloudSpeechCredentials", "Speech credentials are secrets and are not copied.");
  named("sourceControlHosts", "Source control hosts hold tokens and are not copied.");
  if (isRecord(source.mcpServers) || Array.isArray(source.mcpServers)) {
    notes.push("MCP servers in settings.json were not copied; add them from Settings.");
  }
  notes.push(
    "T3 Code keeps MCP servers in each agent's own config (Claude, Codex, OpenCode, Pi) and in project .mcp.json files, not in settings.json. Wheelhouse runs as the same user, so those carry over without copying.",
  );

  return {
    items,
    reentry,
    notCopied,
    notes,
    writes: {
      instances: instanceWrites,
      favorites,
      providerModelPreferences,
      selections,
      textGenerators: textGeneratorWrites,
      records,
    },
  };
};
