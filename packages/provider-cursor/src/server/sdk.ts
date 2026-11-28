import type {
  AgentMessage,
  AgentOptions,
  CursorAgentPlatform,
  CursorConfigureOptions,
  CursorLocalStoreHandle,
  CursorSdkAgentHandle,
  CursorSdkErrorOptions,
  CursorSdkModule,
  CursorSqliteModule,
  RunRecord,
  RunResult,
  SdkCredentialStore,
  SdkLoginOptions,
  SdkLoginResult,
  StoredSdkCredentials,
} from "./cursorSdkTypes.ts";

const DISABLED_MESSAGE =
  "Cursor SDK execution is disabled in Wheelhouse; the commercial Cursor SDK dependency has been removed.";

// @effect-diagnostics-next-line extendsNativeError:off -- matches Error hierarchy expected by Cursor error guards
export class CursorSdkError extends Error {
  readonly code?: string;
  readonly status?: number;
  readonly isRetryable?: boolean;
  constructor(message: string, options?: CursorSdkErrorOptions) {
    super(message, options);
    this.name = "CursorSdkError";
    if (options?.code !== undefined) this.code = options.code;
    if (options?.status !== undefined) this.status = options.status;
    if (options?.isRetryable !== undefined) this.isRetryable = options.isRetryable;
  }
}

export class AuthenticationError extends CursorSdkError {
  constructor(message: string, options?: CursorSdkErrorOptions) {
    super(message, options);
    this.name = "AuthenticationError";
  }
}

export class ConfigurationError extends CursorSdkError {
  constructor(message: string, options?: CursorSdkErrorOptions) {
    super(message, options);
    this.name = "ConfigurationError";
  }
}

export class InMemoryCredentialStore implements SdkCredentialStore {
  private value: StoredSdkCredentials | undefined;
  async load(): Promise<StoredSdkCredentials | undefined> {
    return this.value;
  }
  async save(credentials: StoredSdkCredentials): Promise<void> {
    this.value = credentials;
  }
  async clear(): Promise<void> {
    this.value = undefined;
  }
}

class JsonlLocalAgentStore implements CursorLocalStoreHandle {
  private readonly runs = new Map<string, RunRecord[]>();
  private seq = 0;

  async dispose(): Promise<void> {}

  async createAgent(options: { readonly agentId: string }): Promise<{
    readonly agent: { readonly agentId: string };
    readonly run: { readonly runId: string };
  }> {
    this.seq += 1;
    const runId = `run-${this.seq}`;
    const list = this.runs.get(options.agentId) ?? [];
    list.push({ id: runId, status: "running", turnNumber: this.seq });
    this.runs.set(options.agentId, list);
    return { agent: { agentId: options.agentId }, run: { runId } };
  }

  async createFollowUpRun(agentId: string): Promise<{ readonly runId: string }> {
    this.seq += 1;
    const runId = `run-${this.seq}`;
    const list = this.runs.get(agentId) ?? [];
    list.push({ id: runId, status: "running", turnNumber: this.seq });
    this.runs.set(agentId, list);
    return { runId };
  }

  async patchCheckpoint(
    agentId: string,
    runId: string,
    checkpoint: { readonly blobId: string },
  ): Promise<void> {
    const list = this.runs.get(agentId);
    if (!list) return;
    const idx = list.findIndex((r) => r.id === runId);
    if (idx !== -1) {
      list[idx] = { ...list[idx]!, latestCheckpointRef: { blobId: checkpoint.blobId } };
    }
  }

  async markRunTerminal(
    agentId: string,
    runId: string,
    outcome: { readonly status: string },
  ): Promise<void> {
    const list = this.runs.get(agentId);
    if (!list) return;
    const idx = list.findIndex((r) => r.id === runId);
    if (idx !== -1) {
      list[idx] = { ...list[idx]!, status: outcome.status };
    }
  }

  async getRun(agentId: string, runId: string): Promise<RunRecord | undefined> {
    return this.runs.get(agentId)?.find((r) => r.id === runId);
  }

  async listRuns(agentId: string): Promise<{ readonly items: ReadonlyArray<RunRecord> }> {
    return { items: [...(this.runs.get(agentId) ?? [])] };
  }
}

const disabledSdk: CursorSdkModule = {
  CursorSdkError,
  AuthenticationError,
  ConfigurationError,
  InMemoryCredentialStore,
  JsonlLocalAgentStore,
  Cursor: {
    auth: {
      login: async (_options?: SdkLoginOptions): Promise<SdkLoginResult> => {
        throw new ConfigurationError(DISABLED_MESSAGE);
      },
    },
    configure: (_options: CursorConfigureOptions): void => undefined,
  },
  Agent: {
    create: async (_options?: AgentOptions): Promise<CursorSdkAgentHandle> => {
      throw new ConfigurationError(DISABLED_MESSAGE);
    },
    resume: async (_agentId: string, _options?: AgentOptions): Promise<CursorSdkAgentHandle> => {
      throw new ConfigurationError(DISABLED_MESSAGE);
    },
    prompt: async (_prompt: string, _options?: AgentOptions): Promise<RunResult> => {
      throw new ConfigurationError(DISABLED_MESSAGE);
    },
    messages: {
      list: async (): Promise<ReadonlyArray<AgentMessage>> => [],
    },
    listRuns: async (): Promise<{
      readonly items: ReadonlyArray<RunRecord>;
      readonly nextCursor?: string;
    }> => ({
      items: [],
    }),
    cancelRun: async (): Promise<void> => undefined,
  },
  createAgentPlatform: async (options): Promise<CursorAgentPlatform> => {
    if (options?.localStore !== undefined) {
      const store = options.localStore;
      return {
        store,
        checkpointStore: { loadLatest: async () => undefined },
        resumeAgent: async (): Promise<CursorSdkAgentHandle> => {
          throw new ConfigurationError(DISABLED_MESSAGE);
        },
        getAgentMessages: async () => [],
        listRuns: (agentId, listOpts) => store.listRuns(agentId, listOpts),
        cancelRun: async () => undefined,
        prewarmLocalWorkspace: async () => async () => undefined,
      };
    }
    throw new ConfigurationError(DISABLED_MESSAGE);
  },
};

const disabledSqlite: CursorSqliteModule = {
  SqliteLocalAgentStore: {
    open: async (): Promise<CursorLocalStoreHandle> => {
      throw new ConfigurationError(DISABLED_MESSAGE);
    },
  },
};

export function loadCursorSdk(): CursorSdkModule {
  return disabledSdk;
}

export function loadCursorSqlite(): CursorSqliteModule {
  return disabledSqlite;
}

export function isCursorSdkError<
  K extends "AuthenticationError" | "ConfigurationError" | "CursorSdkError",
>(cause: unknown, kind: K): cause is InstanceType<CursorSdkModule[K]> {
  return cause instanceof disabledSdk[kind];
}
