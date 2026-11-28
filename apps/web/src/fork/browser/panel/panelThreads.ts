/** What the panel's thread picker shows, and which provider and model a new panel thread starts with. */
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type {
  EnvironmentId,
  ModelSelection,
  ProjectId,
  ProviderInstanceId,
  ServerProvider,
  ThreadId,
} from "@t3tools/contracts";

export interface PanelThreadOption {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly updatedAt: string;
}

/** The most recently used threads on an environment, newest first. */
export function recentPanelThreads(input: {
  readonly shells: ReadonlyArray<EnvironmentThreadShell>;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly limit?: number;
}): ReadonlyArray<PanelThreadOption> {
  if (input.projectId === null) return [];
  const limit = input.limit ?? 12;
  return input.shells
    .filter(
      (shell) =>
        shell.environmentId === input.environmentId &&
        shell.projectId === input.projectId &&
        shell.archivedAt === null &&
        shell.lineage.sideChat !== true,
    )
    .toSorted((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
    .slice(0, limit)
    .map((shell) => ({
      environmentId: shell.environmentId,
      threadId: shell.id,
      title: shell.title,
      updatedAt: shell.updatedAt,
    }));
}

function providerIsUsable(provider: ServerProvider): boolean {
  return provider.enabled && provider.installed;
}

/** The provider and model a new panel thread starts with. */
export function resolvePanelModelSelection(input: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly preferredProvider: ProviderInstanceId | null;
  readonly preferredModel: string | null;
}): ModelSelection | null {
  const usable = input.providers.filter(providerIsUsable);
  const preferred =
    input.preferredProvider === null
      ? undefined
      : usable.find((provider) => provider.instanceId === input.preferredProvider);
  const provider = preferred ?? usable[0];
  if (provider === undefined) return null;

  const models = provider.models;
  const preferredModel =
    input.preferredModel === null
      ? undefined
      : models.find((model) => model.slug === input.preferredModel);
  const model = preferredModel ?? models.find((candidate) => candidate.isDefault) ?? models[0];
  if (model === undefined) return null;
  return { instanceId: provider.instanceId, model: model.slug };
}
