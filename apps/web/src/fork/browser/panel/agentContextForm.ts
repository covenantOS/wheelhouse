import { AgentContextSettings, ProviderInstanceId } from "@t3tools/contracts";
import type {
  AgentContextSettings as AgentContextSettingsValue,
  ServerProvider,
} from "@t3tools/contracts";
import { Schema } from "effect";

export interface AgentContextDraft {
  readonly vaultPath: string;
  readonly keystoneMcpUrl: string;
  readonly defaultPanelProvider: string;
  readonly defaultPanelModel: string;
}

export type AgentContextField = keyof AgentContextDraft;

export type AgentContextFormResult =
  | { readonly _tag: "valid"; readonly settings: AgentContextSettingsValue }
  | { readonly _tag: "invalid"; readonly field: AgentContextField; readonly message: string };

const decodeSettings = Schema.decodeUnknownOption(AgentContextSettings);
const decodeProviderId = Schema.decodeUnknownOption(ProviderInstanceId);

export function draftFromSettings(settings: AgentContextSettingsValue): AgentContextDraft {
  return {
    vaultPath: settings.vaultPath ?? "",
    keystoneMcpUrl: settings.keystoneMcpUrl ?? "",
    defaultPanelProvider: settings.defaultPanelProvider ?? "",
    defaultPanelModel: settings.defaultPanelModel ?? "",
  };
}

function emptyToNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function keystoneUrlProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "Enter a full URL, such as https://mcp.example.com/mcp.";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    return "The URL must start with https://.";
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    return "Remove the token from the URL.";
  }
  return null;
}

export function settingsFromDraft(draft: AgentContextDraft): AgentContextFormResult {
  const keystone = emptyToNull(draft.keystoneMcpUrl);
  if (keystone !== null) {
    const problem = keystoneUrlProblem(keystone);
    if (problem !== null) return { _tag: "invalid", field: "keystoneMcpUrl", message: problem };
  }
  const provider = emptyToNull(draft.defaultPanelProvider);
  if (provider !== null && decodeProviderId(provider)._tag === "None") {
    return {
      _tag: "invalid",
      field: "defaultPanelProvider",
      message: "Pick a provider from the list.",
    };
  }
  const decoded = decodeSettings({
    vaultPath: emptyToNull(draft.vaultPath),
    keystoneMcpUrl: keystone,
    defaultPanelProvider: provider,
    defaultPanelModel: provider === null ? null : emptyToNull(draft.defaultPanelModel),
  });
  if (decoded._tag === "None") {
    return { _tag: "invalid", field: "vaultPath", message: "This value is too long." };
  }
  return { _tag: "valid", settings: decoded.value };
}

export interface ProviderChoice {
  readonly instanceId: string;
  readonly label: string;
  readonly models: ReadonlyArray<{ readonly slug: string; readonly label: string }>;
}

export function providerChoices(
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<ProviderChoice> {
  return providers
    .filter((provider) => provider.enabled && provider.installed)
    .map((provider) => ({
      instanceId: provider.instanceId,
      label: provider.displayName ?? provider.instanceId,
      models: provider.models.map((model) => ({ slug: model.slug, label: model.name })),
    }));
}
