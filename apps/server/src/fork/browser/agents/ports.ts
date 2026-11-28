import {
  CommandId,
  DEFAULT_MODEL,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";

import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PreviewManager from "../../../preview/Manager.ts";
import type * as ServerBrowser from "../../../preview/ServerBrowser.ts";
import { READ_LEND_OWNER } from "../hostFence.ts";
import { AgentControlPorts, type HeldTab, type HumanControl } from "./AgentControl.ts";

const BROWSER_PROJECT_TITLE = "Browser";

const newId = () => SecureRandom.uuidV4Unsafe();

export const layerLivePorts = Layer.effect(
  AgentControlPorts,
  Effect.gen(function* () {
    const previewManager = yield* PreviewManager.PreviewManager;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const projects = yield* ProjectStore.ProjectStoreV2;

    const adopt = Effect.fn("AgentControlPorts.adopt")(function* (input: {
      readonly threadId: ThreadId;
      readonly tabId: string;
      readonly profileId: string;
      readonly mode: "read" | "act";
    }) {
      return yield* previewManager
        .open({
          threadId: input.threadId,
          adoptDesktopTabId: input.tabId,
          runtime: "server",
          profileId: input.profileId,
          reveal: false,
          ...(input.mode === "read" ? { automationOwner: READ_LEND_OWNER } : {}),
        })
        .pipe(
          Effect.as(true),
          Effect.catch((cause) =>
            Effect.logWarning("Wheelhouse could not lend a tab", { cause }).pipe(Effect.as(false)),
          ),
        );
    });

    const interrupt = Effect.fn("AgentControlPorts.interrupt")(
      function* (threadId: ThreadId) {
        const shell = yield* threadManagement.getThreadShell(threadId);
        if (shell === null) return;
        yield* threadManagement.interruptThread({
          projectId: shell.projectId,
          commandId: CommandId.make(newId()),
          threadId,
          reason: "Stopped from the browser",
        });
      },
      (effect) => Effect.ignore(effect),
    );

    const createMirror = Effect.fn("AgentControlPorts.createMirror")(
      function* (title: string) {
        const shells = yield* projects.listShells();
        const project = shells.find(
          (shell) => shell.title.trim().toLowerCase() === BROWSER_PROJECT_TITLE.toLowerCase(),
        );
        if (project === undefined) return null;
        const threadId = ThreadId.make(newId());
        yield* threadManagement.dispatch({
          type: "thread.create",
          createdBy: "agent",
          creationSource: "mcp",
          commandId: CommandId.make(newId()),
          threadId,
          projectId: project.id,
          title: title.slice(0, 120),
          modelSelection: project.defaultModelSelection ?? {
            instanceId: ProviderInstanceId.make("codex"),
            model: DEFAULT_MODEL,
          },
          runtimeMode: "approval-required",
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          branch: null,
          worktreePath: null,
        });
        return threadId;
      },
      Effect.orElseSucceed(() => null),
    );

    const describe = Effect.fn("AgentControlPorts.describe")(
      function* (threadId: ThreadId) {
        const shell = yield* threadManagement.getThreadShell(threadId);
        return shell === null
          ? null
          : { title: shell.title, providerInstanceId: shell.modelSelection.instanceId };
      },
      Effect.orElseSucceed(() => null),
    );

    return AgentControlPorts.of({
      previews: {
        adopt,
        release: (input) => previewManager.release(input),
        events: previewManager.events,
      },
      threads: { interrupt, createMirror, describe },
    });
  }),
);

/**
 * Holds a tab for the user through an operating viewer, the same path a person's click takes.
 * Taking control bumps the tab's control generation, so agent work the host has queued fails
 * its check before running; `settle` cancels the work the host is running and settles once
 * the user's take has drained it, which proves it ended.
 */
export const serverBrowserHumanControl = (
  browser: ServerBrowser.ServerBrowser["Service"],
): HumanControl => ({
  fence: (threadId) =>
    browser.agentHost === undefined
      ? Effect.succeed([])
      : browser.agentHost
          .fence(threadId)
          .pipe(Effect.map((threads) => threads.map((threadId) => ThreadId.make(threadId)))),
  hold: Effect.fn("AgentControl.humanHold")(function* (input) {
    const scope = yield* Scope.make();
    const close = Scope.close(scope, Exit.void);
    const viewer = yield* browser
      .attachViewer({
        threadId: input.threadId,
        tabId: input.tabId,
        maxWidth: 64,
        maxHeight: 64,
        quality: 1,
        canOperate: true,
      })
      .pipe(
        Scope.provide(scope),
        Effect.onInterrupt(() => close),
        Effect.catch((cause) =>
          Effect.logWarning("Wheelhouse could not hold a tab for the user", { cause }).pipe(
            Effect.andThen(close),
            Effect.as(null),
          ),
        ),
      );
    if (viewer === null) return null;
    const dropped = yield* Deferred.make<void>();
    yield* Queue.take(viewer.output).pipe(
      Effect.repeat({ until: (output) => output._tag === "gone" || output._tag === "reconnect" }),
      Effect.ensuring(Deferred.succeed(dropped, undefined)),
      Effect.ignore,
      Effect.forkIn(scope),
    );
    const taking = yield* viewer
      .input({ type: "takeControl" })
      .pipe(Effect.forkIn(scope, { startImmediately: true }));
    const cancel =
      browser.agentHost === undefined
        ? Effect.void
        : browser.agentHost.cancel({ threadId: input.threadId, tabId: input.tabId });
    return {
      settle: cancel.pipe(Effect.andThen(Fiber.await(taking)), Effect.asVoid),
      dropped: Deferred.await(dropped),
      release: close,
    } satisfies HeldTab;
  }),
});
