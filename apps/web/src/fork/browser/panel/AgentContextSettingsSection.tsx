/* oxlint-disable shadcn/no-unknown-classes -- Settings classes are defined in the Carbon Copy skin. */
import type { ServerProvider, SlpBrowserBridge } from "@t3tools/contracts";
import { FolderOpenIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { DraftInput } from "~/components/ui/draft-input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "~/state/environments";

import {
  draftFromSettings,
  providerChoices,
  settingsFromDraft,
  type AgentContextDraft,
  type AgentContextField,
} from "./agentContextForm.ts";
import { readSlpBrowserBridge } from "./panelBridge.ts";
import { useAgentContextSettings } from "./useAgentContextSettings.ts";

const NO_PROVIDER = "__first-available__";
const NO_MODEL = "__provider-default__";

function Row(props: {
  readonly title: string;
  readonly error?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2 px-3 py-3 sm:px-4">
      <h3 className="text-sm font-medium text-foreground">{props.title}</h3>
      {props.children}
      {props.error === undefined ? null : (
        <p role="alert" className="text-xs text-destructive-foreground">
          {props.error}
        </p>
      )}
    </div>
  );
}

function pickFolder(): Promise<string | null> {
  return window.desktopBridge?.pickFolder?.() ?? Promise.resolve(null);
}

export function AgentContextSettingsSection(props: {
  readonly bridge?: SlpBrowserBridge | undefined;
  readonly providers?: ReadonlyArray<ServerProvider> | undefined;
}) {
  const bridge = props.bridge ?? readSlpBrowserBridge();
  const { settings, save } = useAgentContextSettings(bridge);
  const providersByEnvironment = useEnvironmentProviders();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const providers =
    props.providers ??
    (primaryEnvironmentId === null ? [] : (providersByEnvironment.get(primaryEnvironmentId) ?? []));
  const choices = providerChoices(providers);

  const [errors, setErrors] = useState<Partial<Record<AgentContextField, string>>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedRoot, setSavedRoot] = useState<string | null>(null);
  const [rejected, setRejected] = useState<Partial<AgentContextDraft>>({});
  const draft: AgentContextDraft | null = settings === null ? null : draftFromSettings(settings);

  const commit = async (patch: Partial<AgentContextDraft>) => {
    if (draft === null) return;
    const next = { ...draft, ...patch };
    const result = settingsFromDraft(next);
    if (result._tag === "invalid") {
      setErrors({ [result.field]: result.message });
      setRejected((current) => ({ ...current, ...patch }));
      return;
    }
    setErrors({});
    setRejected({});
    setSaveError(null);
    try {
      const bootstrap = await save(result.settings);
      setSavedRoot(bootstrap.projectRoot);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Could not save these settings.");
    }
  };

  const selectedProvider = choices.find(
    (choice) => choice.instanceId === draft?.defaultPanelProvider,
  );
  const disabled = draft === null;

  return (
    <section data-slp-agent-context-settings="" className="space-y-2.5">
      <h2 className="flex min-h-7 items-center px-3 text-base font-semibold text-foreground sm:px-4">
        Agent context
      </h2>
      <div className="wh-settings-card divide-y overflow-hidden">
        <Row title="Vault folder" error={errors.vaultPath}>
          <div className="flex items-center gap-2">
            <DraftInput
              aria-label="Vault folder"
              placeholder="C:\Users\you\Obsidian"
              disabled={disabled}
              value={rejected.vaultPath ?? draft?.vaultPath ?? ""}
              onCommit={(vaultPath) => void commit({ vaultPath })}
            />
            <Button
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() =>
                void pickFolder().then((folder) => {
                  if (folder !== null) void commit({ vaultPath: folder });
                })
              }
            >
              <FolderOpenIcon />
              Choose
            </Button>
          </div>
        </Row>
        <Row title="Keystone MCP URL" error={errors.keystoneMcpUrl}>
          <DraftInput
            aria-label="Keystone MCP URL"
            type="url"
            placeholder="https://mcp.keystonecloud.ai/mcp"
            disabled={disabled}
            value={rejected.keystoneMcpUrl ?? draft?.keystoneMcpUrl ?? ""}
            onCommit={(keystoneMcpUrl) => void commit({ keystoneMcpUrl })}
          />
        </Row>
        <Row title="Default panel provider" error={errors.defaultPanelProvider}>
          <Select
            value={
              draft?.defaultPanelProvider === ""
                ? NO_PROVIDER
                : (draft?.defaultPanelProvider ?? NO_PROVIDER)
            }
            onValueChange={(value) =>
              void commit({
                defaultPanelProvider: value === NO_PROVIDER || value === null ? "" : value,
                defaultPanelModel: "",
              })
            }
          >
            <SelectTrigger aria-label="Default panel provider" disabled={disabled}>
              <SelectValue>
                {(value: string | null) =>
                  value === null || value === NO_PROVIDER
                    ? "First available"
                    : (choices.find((choice) => choice.instanceId === value)?.label ?? value)
                }
              </SelectValue>
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              <SelectItem value={NO_PROVIDER}>First available</SelectItem>
              {choices.map((choice) => (
                <SelectItem key={choice.instanceId} value={choice.instanceId}>
                  {choice.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </Row>
        <Row title="Default panel model">
          <Select
            value={
              draft?.defaultPanelModel === "" ? NO_MODEL : (draft?.defaultPanelModel ?? NO_MODEL)
            }
            onValueChange={(value) =>
              void commit({ defaultPanelModel: value === NO_MODEL || value === null ? "" : value })
            }
          >
            <SelectTrigger
              aria-label="Default panel model"
              disabled={disabled || selectedProvider === undefined}
            >
              <SelectValue>
                {(value: string | null) =>
                  value === null || value === NO_MODEL
                    ? "Provider default"
                    : (selectedProvider?.models.find((model) => model.slug === value)?.label ??
                      value)
                }
              </SelectValue>
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              <SelectItem value={NO_MODEL}>Provider default</SelectItem>
              {(selectedProvider?.models ?? []).map((model) => (
                <SelectItem key={model.slug} value={model.slug}>
                  {model.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </Row>
      </div>
      <div aria-live="polite" className="px-3 text-xs text-muted-foreground sm:px-4">
        {saveError !== null ? (
          <span className="text-destructive-foreground">{saveError}</span>
        ) : savedRoot !== null ? (
          <>Saved. Agents start in {savedRoot}</>
        ) : null}
      </div>
    </section>
  );
}
