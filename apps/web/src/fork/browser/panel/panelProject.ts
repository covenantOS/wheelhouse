import type { EnvironmentId, ProjectId } from "@t3tools/contracts";

export const BROWSER_PROJECT_TITLE = "Browser";

interface ProjectLike {
  readonly id: ProjectId;
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly archivedAt?: string | null | undefined;
}

function sameDirectory(left: string, right: string): boolean {
  const normalize = (value: string) =>
    value
      .replace(/[\\/]+$/, "")
      .replaceAll("\\", "/")
      .toLowerCase();
  return normalize(left) === normalize(right);
}

export function findBrowserProject(input: {
  readonly projects: ReadonlyArray<ProjectLike>;
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string | null;
}): ProjectLike | null {
  const onEnvironment = input.projects.filter(
    (project) => project.environmentId === input.environmentId && project.archivedAt == null,
  );
  if (input.workspaceRoot !== null) {
    const root = input.workspaceRoot;
    const byRoot = onEnvironment.find((project) => sameDirectory(project.workspaceRoot, root));
    if (byRoot !== undefined) return byRoot;
  }
  return onEnvironment.find((project) => project.title === BROWSER_PROJECT_TITLE) ?? null;
}

export function fallbackPanelProject(input: {
  readonly projects: ReadonlyArray<ProjectLike>;
  readonly environmentId: EnvironmentId;
}): ProjectLike | null {
  return (
    input.projects.find(
      (project) => project.environmentId === input.environmentId && project.archivedAt == null,
    ) ?? null
  );
}
