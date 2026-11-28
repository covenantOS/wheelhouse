import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  BrowserThreadRef,
  BrowserWindowId,
  EnvironmentId,
  SlpBrowserBridge,
} from "@t3tools/contracts";
import { DEFAULT_RUNTIME_MODE } from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

import ChatView from "~/components/ChatView";
import { BackgroundThreadContext } from "~/components/chat/backgroundThread";
import { toastManager } from "~/components/ui/toast";
import { ComposerHandleContext } from "~/composerHandleContext";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useStableCallback } from "~/hooks/useStableCallback";
import { newProjectId, newThreadId } from "~/lib/utils";
import { useProjects, useQuietThreadShell, useQuietThreadShells } from "~/state/entities";
import {
  useEnvironmentIdentities,
  useEnvironmentProviders,
  usePrimaryEnvironmentId,
} from "~/state/environments";
import { projectEnvironment } from "~/state/projects";
import { useEnvironmentShellHasSnapshot } from "~/state/shell";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";

import { AGENT_PANEL_MOUNT_ID } from "../shell/mountPoints.tsx";
import { AgentPanelView } from "./AgentPanelView.tsx";
import {
  installAskAgentRelay,
  restorePendingAskAgent,
  subscribeAskAgent,
  takePendingAskAgent,
} from "./askAgent.ts";
import { PanelContextChip } from "./PanelContextChip.tsx";
import { PanelDraftComposer } from "./PanelDraftComposer.tsx";
import { readSlpBrowserBridge, selectWindowState, useBrowserStoreSnapshot } from "./panelBridge.ts";
import { BROWSER_PROJECT_TITLE, fallbackPanelProject, findBrowserProject } from "./panelProject.ts";
import {
  recentPanelThreads,
  resolvePanelModelSelection,
  type PanelThreadOption,
} from "./panelThreads.ts";
import { armActivePersonaForThread } from "./panelPersona.ts";
import { clampPanelWidth, PANEL_DEFAULT_WIDTH } from "./panelWidth.ts";
import { useAgentContextSettings } from "./useAgentContextSettings.ts";
import { usePanelTabSharing } from "./usePanelTabSharing.ts";

installAskAgentRelay();

const PANEL_THREAD_LIMIT = 12;

function reportFailure(title: string, error: unknown): void {
  toastManager.add({
    type: "error",
    title,
    ...(error instanceof Error ? { description: error.message } : {}),
  });
}

export function AgentPanel(props: {
  readonly windowId: BrowserWindowId;
  readonly bridge?: SlpBrowserBridge | undefined;
  readonly renderChat?: ((thread: BrowserThreadRef) => ReactNode) | undefined;
  readonly top?: ReactNode;
}) {
  const { windowId } = props;
  const bridge = props.bridge ?? readSlpBrowserBridge();
  const snapshot = useBrowserStoreSnapshot(bridge);
  const windowState = selectWindowState(snapshot, windowId);
  const panelThread = windowState?.panelThread ?? null;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const [environmentChoice, setEnvironmentChoice] = useState<EnvironmentId | null>(null);
  const environmentId = environmentChoice ?? panelThread?.environmentId ?? primaryEnvironmentId;
  const identities = useEnvironmentIdentities();
  const shells = useQuietThreadShells();
  const providersByEnvironment = useEnvironmentProviders();
  const projects = useProjects();
  const { settings } = useAgentContextSettings(bridge);
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const createThread = useAtomCommand(threadEnvironment.create, { reportFailure: false });
  const [creatingThread, setCreatingThread] = useState(false);
  const creatingRef = useRef(false);
  const draftRef = useRef("");

  const isPrimaryWithBridge = environmentId === primaryEnvironmentId && bridge !== undefined;
  const browserProject =
    environmentId === null
      ? null
      : (findBrowserProject({ projects, environmentId, workspaceRoot: null }) ??
        (isPrimaryWithBridge ? null : fallbackPanelProject({ projects, environmentId })));
  const threads =
    environmentId === null
      ? []
      : recentPanelThreads({
          shells,
          environmentId,
          projectId: browserProject?.id ?? null,
          limit: PANEL_THREAD_LIMIT,
        });

  const storedWidth = windowState?.panelWidth ?? PANEL_DEFAULT_WIDTH;
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const width = dragWidth ?? storedWidth;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the shell's panel wrapper has a fixed CSS width; this keeps it equal to the panel while mounted
  useEffect(() => {
    const wrapper = document.getElementById(AGENT_PANEL_MOUNT_ID);
    if (wrapper === null) return;
    wrapper.style.width = `${width}px`;
    return () => {
      wrapper.style.removeProperty("width");
    };
  }, [width]);

  const persistWidth = (next: number) => {
    if (bridge === undefined) return;
    void bridge.updateWindow({ windowId, panelWidth: next }).catch(() => undefined);
  };

  const onResizeStart = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const handle = event.currentTarget;
    const startX = event.clientX;
    const startWidth = width;
    let latest = startWidth;
    handle.setPointerCapture(event.pointerId);
    const onMove = (moveEvent: PointerEvent) => {
      latest = clampPanelWidth(startWidth + (startX - moveEvent.clientX));
      setDragWidth(latest);
    };
    const onEnd = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onEnd);
      handle.removeEventListener("pointercancel", onEnd);
      persistWidth(latest);
      setDragWidth(null);
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onEnd);
    handle.addEventListener("pointercancel", onEnd);
  };

  const onResizeStep = (delta: number) => {
    const next = clampPanelWidth(width + delta);
    setDragWidth(next);
    persistWidth(next);
  };

  const selectThread = (thread: BrowserThreadRef | null) => {
    if (bridge === undefined) return;
    void bridge.updateWindow({ windowId, panelThread: thread }).catch(() => undefined);
  };

  const resolveProjectForNewThread = async (targetEnvironmentId: EnvironmentId) => {
    const existing = findBrowserProject({
      projects,
      environmentId: targetEnvironmentId,
      workspaceRoot: null,
    });
    if (targetEnvironmentId !== primaryEnvironmentId || bridge === undefined) {
      const project =
        existing ?? fallbackPanelProject({ projects, environmentId: targetEnvironmentId });
      return project?.id ?? null;
    }
    const bootstrap = await bridge.bootstrapAgentProject();
    const byRoot = findBrowserProject({
      projects,
      environmentId: targetEnvironmentId,
      workspaceRoot: bootstrap.projectRoot,
    });
    if (byRoot !== null) return byRoot.id;
    const projectId = newProjectId();
    const created = await createProject({
      environmentId: targetEnvironmentId,
      input: {
        projectId,
        title: BROWSER_PROJECT_TITLE,
        workspaceRoot: bootstrap.projectRoot,
        createWorkspaceRootIfMissing: true,
        defaultModelSelection: null,
      },
    });
    if (created._tag === "Success") return projectId;
    if (!isAtomCommandInterrupted(created)) {
      reportFailure("Could not create the Browser project", squashAtomCommandFailure(created));
    }
    return null;
  };

  const createPanelThread = async (
    environmentId: EnvironmentId,
  ): Promise<BrowserThreadRef | null> => {
    {
      const projectId = await resolveProjectForNewThread(environmentId);
      if (projectId === null) {
        toastManager.add({
          type: "error",
          title: "No project on this machine",
          description: "Add a project in T3 Code, then start a panel thread.",
        });
        return null;
      }
      const modelSelection = resolvePanelModelSelection({
        providers: providersByEnvironment.get(environmentId) ?? [],
        preferredProvider: settings?.defaultPanelProvider ?? null,
        preferredModel: settings?.defaultPanelModel ?? null,
      });
      if (modelSelection === null) {
        toastManager.add({
          type: "error",
          title: "No provider is ready",
          description: "Set up a provider in T3 Code, then start a panel thread.",
        });
        return null;
      }
      const threadId = newThreadId();
      const result = await createThread({
        environmentId,
        input: {
          threadId,
          projectId,
          title: "Agent",
          modelSelection,
          runtimeMode: DEFAULT_RUNTIME_MODE,
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        },
      });
      if (result._tag !== "Success") {
        if (!isAtomCommandInterrupted(result)) {
          reportFailure("Could not start a thread", squashAtomCommandFailure(result));
        }
        return null;
      }
      const ref: BrowserThreadRef = { environmentId, threadId };
      void armActivePersonaForThread(scopeThreadRef(environmentId, threadId));
      selectThread(ref);
      return ref;
    }
  };

  const startNewThread = async (): Promise<BrowserThreadRef | null> => {
    if (environmentId === null || creatingRef.current) return null;
    creatingRef.current = true;
    setCreatingThread(true);
    return createPanelThread(environmentId)
      .catch((error: unknown) => {
        reportFailure("Could not start a thread", error);
        return null;
      })
      .finally(() => {
        creatingRef.current = false;
        setCreatingThread(false);
      });
  };

  const selectEnvironment = (nextEnvironmentId: string) => {
    const id = nextEnvironmentId as EnvironmentId;
    setEnvironmentChoice(id);
    if (panelThread?.environmentId === id) return;
    const project =
      findBrowserProject({ projects, environmentId: id, workspaceRoot: null }) ??
      fallbackPanelProject({ projects, environmentId: id });
    const latest = recentPanelThreads({
      shells,
      environmentId: id,
      projectId: project?.id ?? null,
      limit: 1,
    })[0];
    selectThread(
      latest === undefined
        ? null
        : { environmentId: latest.environmentId, threadId: latest.threadId },
    );
  };

  const onSelectThread = (thread: PanelThreadOption) => {
    setEnvironmentChoice(thread.environmentId);
    selectThread({ environmentId: thread.environmentId, threadId: thread.threadId });
  };

  const onOpenInT3Window = () => {
    if (bridge === undefined) return;
    void bridge.focusT3Window(panelThread ?? undefined).catch(() => undefined);
  };
  const onSetUpAgent =
    bridge === undefined
      ? undefined
      : () => void bridge.focusT3Window(undefined).catch(() => undefined);

  const threadShell = useQuietThreadShell(
    panelThread === null ? null : scopeThreadRef(panelThread.environmentId, panelThread.threadId),
  );
  const snapshotLoaded = useEnvironmentShellHasSnapshot(panelThread?.environmentId ?? null);
  const threadMissing = panelThread !== null && threadShell === null && snapshotLoaded;
  const liveThread = threadMissing ? null : panelThread;

  const windowLoaded = windowState !== null;
  const startNewThreadStable = useStableCallback(startNewThread);
  const startFromDraft = () => {
    if (creatingRef.current) return;
    void startNewThread().then((ref) => {
      if (ref === null) return;
      useComposerDraftStore
        .getState()
        .setPrompt(scopeThreadRef(ref.environmentId, ref.threadId), draftRef.current);
      draftRef.current = "";
      focusPanelComposer();
    });
  };
  const flushAskAgent = useStableCallback((loaded: boolean, thread: BrowserThreadRef | null) => {
    if (!loaded) return;
    const pending = takePendingAskAgent(windowId);
    if (pending === null) return;
    if (thread === null) {
      void startNewThreadStable().then((ref) => {
        if (ref === null) {
          restorePendingAskAgent(windowId, pending);
          return;
        }
        useComposerDraftStore
          .getState()
          .setPrompt(scopeThreadRef(ref.environmentId, ref.threadId), pending);
      });
      return;
    }
    useComposerDraftStore
      .getState()
      .setPrompt(scopeThreadRef(thread.environmentId, thread.threadId), pending);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to the Ask agent bus and puts its text into the composer draft store
  useEffect(() => {
    flushAskAgent(windowLoaded, liveThread);
    return subscribeAskAgent((request) => {
      if (request.windowId !== null && request.windowId !== windowId) return;
      flushAskAgent(windowLoaded, liveThread);
    });
  }, [flushAskAgent, windowId, windowLoaded, liveThread]);

  const sharing = usePanelTabSharing({
    bridge,
    windowId,
    snapshot,
    thread: liveThread,
    onLendFailed: (reason) => reportFailure("Could not share the tab", new Error(reason)),
  });

  const chat: ReactNode =
    liveThread === null ? null : props.renderChat !== undefined ? (
      props.renderChat(liveThread)
    ) : (
      <BackgroundThreadContext value>
        <ComposerHandleContext value={null}>
          <ChatView
            key={liveThread.threadId}
            environmentId={liveThread.environmentId}
            threadId={liveThread.threadId}
            routeKind="server"
            embedded={EMBEDDED_PANEL_ACTIONS}
          />
        </ComposerHandleContext>
      </BackgroundThreadContext>
    );

  return (
    <AgentPanelView
      width={width}
      threadTitle={panelThreadSubtitle(liveThread === null ? null : (threadShell?.title ?? null))}
      threads={threads}
      activeThreadId={liveThread?.threadId ?? null}
      environments={identities.map((identity) => ({
        environmentId: identity.environmentId,
        label: identity.label,
      }))}
      environmentId={environmentId}
      chat={chat}
      top={props.top}
      footer={
        liveThread === null ? null : (
          <PanelContextChip
            tab={sharing.tab}
            faviconUrl={sharing.faviconUrl}
            shareThisTab={sharing.shareThisTab}
            mode={sharing.mode}
            onShareChange={sharing.setShare}
          />
        )
      }
      draft={
        <PanelDraftComposer
          creating={creatingThread}
          onStart={startFromDraft}
          onDraftChange={(text) => {
            draftRef.current = text;
          }}
          onSetUpAgent={onSetUpAgent}
        />
      }
      creatingThread={creatingThread}
      onSelectThread={onSelectThread}
      onNewThread={() => void startNewThread()}
      onOpenInT3Window={onOpenInT3Window}
      onClose={
        bridge === undefined
          ? undefined
          : () => void bridge.updateWindow({ windowId, panelOpen: false }).catch(() => undefined)
      }
      onSetUpAgent={onSetUpAgent}
      onSelectEnvironment={selectEnvironment}
      onResizeStart={onResizeStart}
      onResizeStep={onResizeStep}
    />
  );
}

const EMBEDDED_PANEL_ACTIONS = {
  openToolDiff: () => undefined,
  runShellCommand: () => undefined,
} as const;

const DEFAULT_PANEL_THREAD_TITLES = new Set(["Agent", "Browser panel"]);

function panelThreadSubtitle(title: string | null): string | null {
  return title === null || DEFAULT_PANEL_THREAD_TITLES.has(title) ? null : title;
}

function focusPanelComposer(framesLeft = 90): void {
  const editor = document.querySelector<HTMLElement>(
    `#${AGENT_PANEL_MOUNT_ID} [contenteditable="true"]`,
  );
  if (editor === null) {
    if (framesLeft > 0) requestAnimationFrame(() => focusPanelComposer(framesLeft - 1));
    return;
  }
  editor.focus();
  const selection = window.getSelection();
  if (selection === null) return;
  selection.selectAllChildren(editor);
  selection.collapseToEnd();
}
