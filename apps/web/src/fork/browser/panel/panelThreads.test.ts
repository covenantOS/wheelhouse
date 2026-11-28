import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type ServerProvider,
} from "@t3tools/contracts";
import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { findBrowserProject, fallbackPanelProject } from "./panelProject.ts";
import { recentPanelThreads, resolvePanelModelSelection } from "./panelThreads.ts";

const decodeEnvironmentId = Schema.decodeSync(EnvironmentId);
const decodeProjectId = Schema.decodeSync(ProjectId);
const decodeThreadId = Schema.decodeSync(ThreadId);
const decodeProviderInstanceId = Schema.decodeSync(ProviderInstanceId);
const decodeDriver = Schema.decodeSync(ProviderDriverKind);

const environmentId = decodeEnvironmentId("env-browser");
const otherEnvironmentId = decodeEnvironmentId("env-lewis");
const browserProjectId = decodeProjectId("project-browser");
const otherProjectId = decodeProjectId("project-other");

function shell(input: {
  readonly id: string;
  readonly updatedAt: string;
  readonly projectId?: typeof browserProjectId;
  readonly environmentId?: typeof environmentId;
  readonly archivedAt?: string | null;
  readonly sideChat?: boolean;
}): EnvironmentThreadShell {
  return {
    environmentId: input.environmentId ?? environmentId,
    id: decodeThreadId(input.id),
    projectId: input.projectId ?? browserProjectId,
    title: `Thread ${input.id}`,
    updatedAt: input.updatedAt,
    archivedAt: input.archivedAt ?? null,
    lineage: { sideChat: input.sideChat === true },
  } as unknown as EnvironmentThreadShell;
}

describe("recent panel threads", () => {
  it("lists the Browser project's live threads on the environment, newest first", () => {
    const threads = recentPanelThreads({
      environmentId,
      projectId: browserProjectId,
      shells: [
        shell({ id: "old", updatedAt: "2026-11-16T08:00:00.000Z" }),
        shell({ id: "new", updatedAt: "2026-11-16T10:00:00.000Z" }),
        shell({
          id: "elsewhere",
          updatedAt: "2026-11-16T11:00:00.000Z",
          projectId: otherProjectId,
        }),
        shell({
          id: "lewis",
          updatedAt: "2026-11-16T11:00:00.000Z",
          environmentId: otherEnvironmentId,
        }),
        shell({
          id: "archived",
          updatedAt: "2026-11-16T12:00:00.000Z",
          archivedAt: "2026-11-16T12:30:00.000Z",
        }),
        shell({ id: "side", updatedAt: "2026-11-16T12:00:00.000Z", sideChat: true }),
      ],
    });
    expect(threads.map((thread) => thread.threadId)).toEqual(["new", "old"]);
  });

  it("lists nothing before the Browser project exists", () => {
    expect(
      recentPanelThreads({
        environmentId,
        projectId: null,
        shells: [shell({ id: "a", updatedAt: "2026-11-16T08:00:00.000Z" })],
      }),
    ).toEqual([]);
  });
});

describe("Browser project lookup", () => {
  const project = (id: typeof browserProjectId, title: string, workspaceRoot: string) => ({
    id,
    environmentId,
    title,
    workspaceRoot,
  });
  const titledBrowserProjectId = decodeProjectId("project-browser-titled");
  const projects = [
    project(otherProjectId, "t3code", "/home/user/work/wheelhouse"),
    project(titledBrowserProjectId, "Browser", "/home/user/work/browser-title-only"),
    project(browserProjectId, "Wheelhouse Agent", "C:\\Users\\demo\\Wheelhouse\\agent"),
  ];

  it("matches by folder first, ignoring slashes and case, then by the Browser title", () => {
    expect(
      findBrowserProject({
        projects,
        environmentId,
        workspaceRoot: "c:/users/demo/wheelhouse/agent/",
      })?.id,
    ).toBe(browserProjectId);
    expect(
      findBrowserProject({
        projects,
        environmentId,
        workspaceRoot: "c:/users/demo/other-folder/",
      })?.id,
    ).toBe(titledBrowserProjectId);
    expect(findBrowserProject({ projects, environmentId, workspaceRoot: null })?.id).toBe(
      titledBrowserProjectId,
    );
    expect(
      findBrowserProject({ projects: [projects[0]!], environmentId, workspaceRoot: null }),
    ).toBeNull();
  });

  it("falls back to the first project on a machine with no Browser project", () => {
    expect(fallbackPanelProject({ projects: [projects[0]!], environmentId })?.id).toBe(
      otherProjectId,
    );
  });
});

function provider(
  instanceId: string,
  models: ReadonlyArray<{ slug: string; isDefault?: boolean }>,
  enabled = true,
): ServerProvider {
  return {
    instanceId: decodeProviderInstanceId(instanceId),
    driver: decodeDriver("codex"),
    enabled,
    installed: true,
    models: models.map((model) => ({ ...model, name: model.slug })),
  } as unknown as ServerProvider;
}

describe("panel model selection", () => {
  const providers = [
    provider("codex", [{ slug: "gpt-a" }, { slug: "gpt-b", isDefault: true }]),
    provider("claude", [{ slug: "sonnet" }, { slug: "opus" }]),
    provider("off", [{ slug: "x" }], false),
  ];

  it("uses the saved provider and model when they are available", () => {
    expect(
      resolvePanelModelSelection({
        providers,
        preferredProvider: decodeProviderInstanceId("claude"),
        preferredModel: "opus",
      }),
    ).toEqual({ instanceId: "claude", model: "opus" });
  });

  it("falls back to the first usable provider and its default model", () => {
    expect(
      resolvePanelModelSelection({
        providers,
        preferredProvider: decodeProviderInstanceId("off"),
        preferredModel: "missing",
      }),
    ).toEqual({ instanceId: "codex", model: "gpt-b" });
  });

  it("returns nothing when no provider is ready", () => {
    expect(
      resolvePanelModelSelection({
        providers: [providers[2]!],
        preferredProvider: null,
        preferredModel: null,
      }),
    ).toBeNull();
  });
});
