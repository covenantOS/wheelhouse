import { useSyncExternalStore } from "react";

import {
  DEFAULT_KEYSTONE_BASE_URL,
  DEFAULT_KEYSTONE_GATEWAY_URL,
  DEFAULT_KEYSTONE_MCP_URL,
  type ActiveTeachSession,
  type IsoDateTime,
  type KeystoneCloudConfig,
  type KeystoneExecutionTarget,
  type KeystoneStatusSnapshot,
  type PendingApprovalPrompt,
  type PolicyKillSwitchState,
  type TeachKeystoneCaptureBundle,
  type TeachKeystoneScript,
} from "@t3tools/contracts";

import { areaClient, invokeAreaResult } from "../history/areaClient";

export type KeystoneBridgeStatus = "unknown" | "ready" | "error";

export interface CompiledTeachSummary {
  readonly toolName: string;
  readonly stepCount: number;
  readonly scrubbedCount: number;
  readonly uploaded: boolean;
}

export interface KeystoneUiState {
  readonly status: KeystoneStatusSnapshot;
  readonly bridgeStatus: KeystoneBridgeStatus;
  readonly lastCompiled: CompiledTeachSummary | null;
  readonly busy: boolean;
  readonly error: string | null;
}

const initialTimestamp = "1970-01-01T00:00:00.000Z" as IsoDateTime;

const defaultState = (): KeystoneUiState => ({
  status: {
    cloud: {
      baseUrl: DEFAULT_KEYSTONE_BASE_URL,
      mcpUrl: DEFAULT_KEYSTONE_MCP_URL,
      gatewayUrl: DEFAULT_KEYSTONE_GATEWAY_URL,
      executionTarget: "local",
      connected: false,
      workspaceName: null,
      browserLabel: "Wheelhouse",
    },
    policy: {
      killSwitch: {
        globalRevoked: false,
        revokedSessions: [],
        reason: null,
        updatedAt: initialTimestamp,
      },
      rules: [],
      pendingApprovals: [],
      recentReceipts: [],
      receiptChainValid: true,
    },
    activeTeach: null,
  },
  bridgeStatus: "unknown",
  lastCompiled: null,
  busy: false,
  error: null,
});

let state: KeystoneUiState = defaultState();
let subscribedToBridge = false;
let hydrated = false;
const listeners = new Set<() => void>();

export const resetKeystoneUiState = (): void => {
  state = defaultState();
  subscribedToBridge = false;
  hydrated = false;
};

const emit = () => {
  for (const listener of listeners) listener();
};

const patchState = (updater: (current: KeystoneUiState) => KeystoneUiState) => {
  state = updater(state);
  emit();
};

const hydrate = async () => {
  if (hydrated) return;
  if (!areaClient.available) {
    patchState((current) => ({
      ...current,
      bridgeStatus: "unknown",
    }));
    return;
  }
  hydrated = true;
  const result = await invokeAreaResult<KeystoneStatusSnapshot>("keystone", "getStatus");
  if (result.ok) {
    patchState((current) => ({
      ...current,
      status: result.value,
      bridgeStatus: "ready",
      error: null,
    }));
  } else {
    hydrated = false;
    patchState((current) => ({
      ...current,
      bridgeStatus: result.reason === "unavailable" ? "unknown" : "error",
      error: result.message,
    }));
  }
};

const ensureBridgeSubscriptions = () => {
  if (!areaClient.available) return;
  if (!subscribedToBridge) {
    subscribedToBridge = true;
    areaClient.on("keystone", "statusChanged", (payload) => {
      const update = payload as {
        readonly cloud?: KeystoneCloudConfig;
        readonly killSwitch?: PolicyKillSwitchState;
      };
      patchState((current) => ({
        ...current,
        bridgeStatus: "ready",
        status: {
          ...current.status,
          cloud: update.cloud ?? current.status.cloud,
          policy: {
            ...current.status.policy,
            killSwitch: update.killSwitch ?? current.status.policy.killSwitch,
          },
        },
      }));
    });
    areaClient.on("keystone", "approvalRequested", (payload) => {
      const prompt = payload as PendingApprovalPrompt;
      patchState((current) => ({
        ...current,
        bridgeStatus: "ready",
        status: {
          ...current.status,
          policy: {
            ...current.status.policy,
            pendingApprovals: [...current.status.policy.pendingApprovals, prompt],
          },
        },
      }));
    });
    areaClient.on("keystone", "teachUpdated", (payload) => {
      const update = payload as {
        readonly recordingId: string;
        readonly state: "recording" | "compiled" | "idle";
        readonly eventCount: number;
      };
      patchState((current) => ({
        ...current,
        status: {
          ...current.status,
          activeTeach:
            update.state === "recording" && current.status.activeTeach !== null
              ? { ...current.status.activeTeach, eventCount: update.eventCount }
              : update.state === "recording"
                ? current.status.activeTeach
                : null,
        },
      }));
    });
  }
  void hydrate();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  ensureBridgeSubscriptions();
  return () => {
    listeners.delete(listener);
  };
};

const getSnapshot = () => state;

export const useKeystoneUiState = (): KeystoneUiState =>
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

export const setKeystoneExecutionTarget = async (
  target: KeystoneExecutionTarget,
): Promise<void> => {
  const result = await invokeAreaResult<KeystoneCloudConfig>("keystone", "setExecutionTarget", {
    target,
  });
  if (result.ok) {
    patchState((current) => ({
      ...current,
      bridgeStatus: "ready",
      error: null,
      status: { ...current.status, cloud: result.value },
    }));
    return;
  }
  patchState((current) => ({
    ...current,
    bridgeStatus: result.reason === "unavailable" ? "unknown" : "error",
    error: result.message,
  }));
};

export const triggerKeystoneKillSwitch = async (reason = "Stopped by user."): Promise<void> => {
  const result = await invokeAreaResult<PolicyKillSwitchState>("keystone", "triggerKillSwitch", {
    reason,
  });
  if (result.ok) {
    patchState((current) => ({
      ...current,
      bridgeStatus: "ready",
      error: null,
      status: {
        ...current.status,
        policy: {
          ...current.status.policy,
          pendingApprovals: [],
          killSwitch: result.value,
        },
      },
    }));
    return;
  }
  patchState((current) => ({
    ...current,
    bridgeStatus: result.reason === "unavailable" ? "unknown" : "error",
    error: `Kill-switch failed: ${result.message}`,
  }));
};

export const resetKeystoneKillSwitch = async (): Promise<void> => {
  const result = await invokeAreaResult<PolicyKillSwitchState>("keystone", "resetKillSwitch", {});
  if (result.ok) {
    patchState((current) => ({
      ...current,
      bridgeStatus: "ready",
      error: null,
      status: {
        ...current.status,
        policy: {
          ...current.status.policy,
          killSwitch: result.value,
        },
      },
    }));
    return;
  }
  patchState((current) => ({
    ...current,
    bridgeStatus: result.reason === "unavailable" ? "unknown" : "error",
    error: `Resume failed: ${result.message}`,
  }));
};

export const resolveKeystoneApproval = async (id: string, approved: boolean): Promise<void> => {
  const result = await invokeAreaResult<{ readonly ok: boolean }>("keystone", "resolveApproval", {
    id,
    approved,
  });
  if (result.ok) {
    patchState((current) => ({
      ...current,
      bridgeStatus: "ready",
      error: null,
      status: {
        ...current.status,
        policy: {
          ...current.status.policy,
          pendingApprovals: current.status.policy.pendingApprovals.filter((item) => item.id !== id),
        },
      },
    }));
    return;
  }
  patchState((current) => ({
    ...current,
    bridgeStatus: result.reason === "unavailable" ? "unknown" : "error",
    error: `Approval resolution failed: ${result.message}`,
  }));
};

export const startTeachKeystone = async (goal: string, tabId?: string): Promise<void> => {
  patchState((current) => ({ ...current, busy: true, error: null }));
  const result = await invokeAreaResult<ActiveTeachSession>("keystone", "startTeach", {
    goal,
    ...(tabId !== undefined ? { tabId } : {}),
  });
  if (result.ok) {
    patchState((current) => ({
      ...current,
      busy: false,
      bridgeStatus: "ready",
      error: null,
      status: {
        ...current.status,
        activeTeach: result.value,
      },
    }));
    return;
  }
  patchState((current) => ({
    ...current,
    busy: false,
    bridgeStatus: result.reason === "unavailable" ? "unknown" : "error",
    error: result.message,
  }));
};

export const finishTeachKeystone = async (recordingId: string): Promise<void> => {
  patchState((current) => ({ ...current, busy: true, error: null }));
  const result = await invokeAreaResult<{
    readonly bundle: TeachKeystoneCaptureBundle;
    readonly script: TeachKeystoneScript;
    readonly uploaded: boolean;
  }>("keystone", "finishTeach", { recordingId });
  if (result.ok) {
    patchState((current) => ({
      ...current,
      busy: false,
      bridgeStatus: "ready",
      error: null,
      status: { ...current.status, activeTeach: null },
      lastCompiled: {
        toolName: result.value.script.name,
        stepCount: result.value.script.steps.length,
        scrubbedCount: result.value.bundle.scrubbedCount,
        uploaded: result.value.uploaded,
      },
    }));
    return;
  }
  patchState((current) => ({
    ...current,
    busy: false,
    bridgeStatus: result.reason === "unavailable" ? "unknown" : "error",
    error: result.message,
  }));
};
