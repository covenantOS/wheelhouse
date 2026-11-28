/**
 * Local structural types replacing the removed commercial Cursor SDK dependency.
 * Cursor SDK runtime execution is disabled in Wheelhouse (see `./sdk.ts`).
 */

export interface StoredSdkCredentials {
  readonly version: number;
  readonly backendUrl: string;
  readonly apiKey: string;
  readonly createdAtMs: number;
  readonly apiKeyExpiresAtMs?: number;
  readonly email?: string;
}

export interface SdkCredentialStore {
  readonly load: () => Promise<StoredSdkCredentials | undefined>;
  readonly save: (credentials: StoredSdkCredentials) => Promise<void>;
  readonly clear: () => Promise<void>;
}

export interface SdkLoginOptions {
  readonly store?: SdkCredentialStore;
  readonly onLoginUrl?: (url: string) => void;
  readonly onCancel?: (cancel: () => void) => void;
  readonly abortSignal?: AbortSignal;
  readonly openBrowser?: boolean | ((url: string) => void);
  readonly signal?: AbortSignal;
  readonly apiKeyName?: string;
}

export interface SdkLoginResult {
  readonly apiKey: string;
  readonly apiKeyExpiresAtMs?: number;
}

export interface ModelParameterValue {
  readonly id?: string;
  readonly value: string;
  readonly displayName?: string;
}

export interface ModelParameter {
  readonly id: string;
  readonly displayName?: string;
  readonly type?: string;
  readonly values: ReadonlyArray<ModelParameterValue>;
  readonly defaultValue?: string;
}

export interface SDKModel {
  readonly id: string;
  readonly displayName: string;
  readonly description?: string;
  readonly aliases?: ReadonlyArray<string>;
  readonly parameters?: ReadonlyArray<ModelParameter>;
  readonly variants?: ReadonlyArray<{
    readonly displayName?: string;
    readonly isDefault?: boolean;
    readonly params: ReadonlyArray<{ readonly id: string; readonly value: string }>;
  }>;
  readonly supportsThinking?: boolean;
  readonly supportsImages?: boolean;
  readonly maxContextTokens?: number;
}

export interface SDKUser {
  readonly apiKeyName: string;
  readonly createdAt: string;
  readonly userId?: number;
  readonly userEmail?: string;
  readonly userFirstName?: string;
  readonly userLastName?: string;
}

export interface ModelSelection {
  readonly id: string;
  readonly params?: ReadonlyArray<{
    readonly id: string;
    readonly value: string;
    readonly displayName?: string;
  }>;
}

export type SettingSource = "user" | "project" | "local" | "team" | "mdm" | "plugins";

export interface McpServerConfig {
  readonly type?: "stdio" | "http" | "sse";
  readonly command?: string;
  readonly args?: ReadonlyArray<string>;
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd?: string;
  readonly startupTimeoutSec?: number;
  readonly url?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

export type SteerAckOutcome = "complete_delivered" | "queued" | "not_delivered" | string;

export interface ListRunsOptions {
  readonly cursor?: string;
  readonly limit?: number;
  readonly status?: string;
  readonly sort?: "asc" | "desc";
  readonly runtime?: string;
  readonly cwd?: string;
}

export interface RunRecord {
  readonly id: string;
  readonly status: string;
  readonly turnNumber: number;
  readonly requestId?: string;
  readonly result?: string;
  readonly createdAt?: string;
  readonly createdAtMs?: number;
  readonly durationMs?: number;
  readonly model?: { readonly id?: string };
  readonly latestCheckpointRef?: { readonly blobId?: string };
  readonly startCheckpointRef?: { readonly blobId?: string };
  readonly error?: unknown;
}

export interface RunTokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly reasoningTokens?: number;
}

export interface RunResult {
  readonly id?: string;
  readonly requestId?: string;
  readonly status: "finished" | "cancelled" | "error";
  readonly result?: string;
  readonly model?: { readonly id?: string };
  readonly durationMs?: number;
  readonly error?: {
    readonly message?: string;
    readonly code?: string;
    readonly [key: string]: unknown;
  };
  readonly usage?: RunTokenUsage;
}

export type ToolResultEnvelope<T> =
  | { readonly status: "success"; readonly value: T }
  | { readonly status: "error"; readonly error: unknown };

export interface LsDirectoryNode {
  readonly absPath: string;
  readonly childrenFiles: ReadonlyArray<{ readonly name: string }>;
  readonly childrenDirs: ReadonlyArray<LsDirectoryNode>;
  readonly childrenWereProcessed?: boolean;
  readonly fullSubtreeExtensionCounts?: Readonly<Record<string, number>>;
  readonly numFiles?: number;
}

export type TodoEntry = {
  readonly content: string;
  readonly status: "pending" | "inProgress" | "completed" | "cancelled";
};

export type GrepWorkspaceResult =
  | { readonly type: "files"; readonly output: { readonly files: ReadonlyArray<string> } }
  | {
      readonly type: "count";
      readonly output: {
        readonly counts: ReadonlyArray<{ readonly file: string; readonly count: number }>;
        readonly total?: number;
      };
    }
  | {
      readonly type: "content";
      readonly output: {
        readonly matches: ReadonlyArray<{
          readonly file: string;
          readonly line: string;
          readonly lineNumber?: number;
        }>;
      };
    };

export type ToolCall =
  | {
      readonly type: "shell";
      readonly args: { readonly command: string; readonly [k: string]: unknown };
      readonly result?: ToolResultEnvelope<{
        readonly exitCode: number;
        readonly stdout: string;
        readonly stderr: string;
        readonly signal?: string;
        readonly executionTime?: number;
      }>;
    }
  | {
      readonly type: "write";
      readonly args: {
        readonly path: string;
        readonly fileText?: string;
        readonly [k: string]: unknown;
      };
      readonly result?: ToolResultEnvelope<unknown>;
    }
  | {
      readonly type: "delete";
      readonly args: { readonly path: string; readonly [k: string]: unknown };
      readonly result?: ToolResultEnvelope<unknown>;
    }
  | {
      readonly type: "read";
      readonly args: { readonly path: string; readonly [k: string]: unknown };
      readonly result?: ToolResultEnvelope<unknown>;
    }
  | {
      readonly type: "edit";
      readonly args: { readonly path: string; readonly [k: string]: unknown };
      readonly result?: ToolResultEnvelope<{
        readonly linesAdded?: number;
        readonly linesRemoved?: number;
        readonly diffString?: string;
      }>;
    }
  | {
      readonly type: "generateImage";
      readonly args: { readonly filePath?: string; readonly [k: string]: unknown };
      readonly result?: ToolResultEnvelope<unknown>;
    }
  | {
      readonly type: "glob";
      readonly args: {
        readonly globPattern: string;
        readonly targetDirectory?: string;
        readonly [k: string]: unknown;
      };
      readonly result?: ToolResultEnvelope<{ readonly files: ReadonlyArray<string> }>;
    }
  | {
      readonly type: "grep";
      readonly args: {
        readonly pattern: string;
        readonly path?: string;
        readonly [k: string]: unknown;
      };
      readonly result?: ToolResultEnvelope<{
        readonly workspaceResults?: Readonly<Record<string, GrepWorkspaceResult>>;
      }>;
    }
  | {
      readonly type: "ls";
      readonly args: { readonly path: string; readonly [k: string]: unknown };
      readonly result?: ToolResultEnvelope<{ readonly directoryTreeRoot: LsDirectoryNode }>;
    }
  | {
      readonly type: "readLints";
      readonly args: { readonly paths: ReadonlyArray<string>; readonly [k: string]: unknown };
      readonly result?: ToolResultEnvelope<{
        readonly totalFiles?: number;
        readonly totalDiagnostics?: number;
        readonly fileDiagnostics: ReadonlyArray<{
          readonly path: string;
          readonly diagnosticsCount?: number;
          readonly diagnostics: ReadonlyArray<{
            readonly message: string;
            readonly code?: string;
            readonly source?: string;
            readonly severity?: string;
            readonly range?: {
              readonly start?: { readonly line?: number; readonly character?: number };
            };
          }>;
        }>;
      }>;
    }
  | {
      readonly type: "semSearch";
      readonly args: {
        readonly query: string;
        readonly targetDirectories?: ReadonlyArray<string>;
        readonly [k: string]: unknown;
      };
      readonly result?: ToolResultEnvelope<{ readonly results: string }>;
    }
  | {
      readonly type: "createPlan";
      readonly args: { readonly plan: string; readonly [k: string]: unknown };
      readonly result?: ToolResultEnvelope<unknown>;
    }
  | {
      readonly type: "updateTodos";
      readonly args: { readonly todos: ReadonlyArray<TodoEntry>; readonly [k: string]: unknown };
      readonly result?: ToolResultEnvelope<{ readonly todos: ReadonlyArray<TodoEntry> }>;
    }
  | {
      readonly type: "task";
      readonly args: {
        readonly prompt: string;
        readonly description: string;
        readonly model?: string | undefined;
        readonly [k: string]: unknown;
      };
      readonly result?: ToolResultEnvelope<{
        readonly conversationSteps?: ReadonlyArray<unknown>;
        readonly resultSuffix?: string;
        readonly isBackground?: boolean;
        readonly backgroundReason?: string;
      }>;
    }
  | {
      readonly type: "mcp";
      readonly args: {
        readonly providerIdentifier?: string;
        readonly toolName?: string;
        readonly args?: Record<string, unknown>;
        readonly [k: string]: unknown;
      };
      readonly result?: ToolResultEnvelope<{
        readonly isError: boolean;
        readonly content: ReadonlyArray<{
          readonly text?: { readonly text: string };
          readonly image?: { readonly mimeType: string; readonly data: string };
        }>;
        readonly [k: string]: unknown;
      }>;
    };

export type InteractionUpdate =
  | { readonly type: "text-delta"; readonly text: string }
  | { readonly type: "thinking-delta"; readonly text: string }
  | { readonly type: "thinking-completed"; readonly thinkingDurationMs?: number }
  | { readonly type: "step-started"; readonly stepId?: number }
  | { readonly type: "step-completed"; readonly stepId?: number; readonly stepDurationMs?: number }
  | { readonly type: "user-message-appended" }
  | { readonly type: "turn-ended"; readonly usage?: RunTokenUsage }
  | {
      readonly type: "tool-call-started" | "partial-tool-call" | "tool-call-completed";
      readonly callId: string;
      readonly modelCallId?: string;
      readonly toolCall: ToolCall;
    }
  | {
      readonly type: "tool-call-delta";
      readonly callId: string;
      readonly modelCallId?: string;
      readonly taskUpdate: InteractionUpdate;
    }
  | {
      readonly type: "shell-output-delta";
      readonly event: {
        readonly case?: "stdout" | "stderr" | "exit" | string;
        readonly value?: { readonly data?: unknown; readonly code?: number };
        readonly toolCallId?: string;
        readonly [k: string]: unknown;
      };
    };

export interface SendOptions {
  readonly abortSignal?: AbortSignal;
  readonly onDelta?: (delta: {
    readonly update: InteractionUpdate;
    readonly [key: string]: unknown;
  }) => Promise<void> | void;
  readonly model?: ModelSelection;
  readonly mode?: string;
  readonly mcpServers?: Readonly<Record<string, McpServerConfig>>;
  readonly local?: {
    readonly force?: boolean;
    readonly customTools?: unknown;
    readonly [k: string]: unknown;
  };
  readonly idempotencyKey?: string;
}

export interface Run {
  readonly id: string;
  readonly agentId: string;
  readonly status: string;
  readonly wait: () => Promise<RunResult>;
  readonly cancel: () => Promise<void>;
  readonly steer?: (message: SDKUserMessage | string) => Promise<SteerAckOutcome>;
}

export interface SDKUserMessage {
  readonly text: string;
  readonly images?: ReadonlyArray<unknown>;
  readonly role?: "user";
  readonly content?: unknown;
  readonly message?: {
    readonly role?: "user";
    readonly content?: unknown;
  };
  readonly [key: string]: unknown;
}

export interface AgentMessage {
  readonly type: "user" | "assistant" | "system";
  readonly uuid: string;
  readonly content?: unknown;
  readonly message?: unknown;
  readonly [key: string]: unknown;
}

export interface CursorLocalStoreHandle {
  readonly dispose: () => Promise<void>;
  readonly createAgent: (options: {
    readonly agentId: string;
    readonly workspaceRef?: string;
  }) => Promise<{
    readonly agent: { readonly agentId: string };
    readonly run: { readonly runId: string };
  }>;
  readonly patchCheckpoint: (
    agentId: string,
    runId: string,
    checkpoint: { readonly blobId: string; readonly storeKind?: string },
  ) => Promise<void>;
  readonly markRunTerminal: (
    agentId: string,
    runId: string,
    outcome: { readonly status: string },
  ) => Promise<void>;
  readonly createFollowUpRun: (
    agentId: string,
    options?: Record<string, unknown>,
  ) => Promise<{ readonly runId: string }>;
  readonly getRun: (agentId: string, runId: string) => Promise<RunRecord | null | undefined>;
  readonly listRuns: (
    agentId: string,
    options?: ListRunsOptions,
  ) => Promise<{ readonly items: ReadonlyArray<RunRecord>; readonly nextCursor?: string }>;
}

export interface CursorAgentPlatform {
  readonly store: CursorLocalStoreHandle;
  readonly checkpointStore: {
    readonly loadLatest: (agentId: string) => Promise<unknown>;
  };
  readonly resumeAgent: (agentId: string, options?: AgentOptions) => Promise<CursorSdkAgentHandle>;
  readonly getAgentMessages: (agentId: string) => Promise<ReadonlyArray<AgentMessage>>;
  readonly listRuns: (
    agentId: string,
    options?: ListRunsOptions,
  ) => Promise<{ readonly items: ReadonlyArray<RunRecord>; readonly nextCursor?: string }>;
  readonly cancelRun: (runId: string) => Promise<void>;
  readonly prewarmLocalWorkspace: (options?: {
    readonly apiKey?: string;
    readonly local?: Record<string, unknown>;
  }) => Promise<() => Promise<void> | void>;
}

export interface AgentOptions {
  readonly agentId?: string;
  readonly apiKey?: string;
  readonly credentials?: SdkCredentialStore;
  readonly model?: ModelSelection;
  readonly mode?: string;
  readonly agents?: Readonly<Record<string, unknown>>;
  readonly workingLocation?: { readonly localDirectory?: string };
  readonly local?: {
    readonly cwd?: string;
    readonly workspacePath?: string;
    readonly store?: CursorLocalStoreHandle;
    readonly mcpServers?: Readonly<Record<string, McpServerConfig>>;
    readonly disabledMcpServers?: ReadonlyArray<string>;
    readonly settingSources?: ReadonlyArray<SettingSource>;
    readonly sandboxOptions?: { readonly enabled?: boolean; readonly [k: string]: unknown };
    readonly sandboxPolicy?: unknown;
    readonly networkPolicy?: unknown;
    readonly autoReview?: boolean;
    readonly enableAgentRetries?: boolean;
    readonly customTools?: unknown;
    readonly useHttp1ForAgent?: boolean | null;
    readonly [key: string]: unknown;
  };
  readonly systemPrompt?: string;
  readonly additionalSystemPrompt?: string;
  readonly [key: string]: unknown;
}

export interface CursorConfigureOptions {
  readonly local?: {
    readonly useHttp1ForAgent?: boolean | null;
    readonly [key: string]: unknown;
  };
}

export interface CursorSdkAgentHandle {
  readonly agentId: string;
  readonly send: (message: SDKUserMessage | string, options?: SendOptions) => Promise<Run>;
  readonly prompt?: (prompt: string, options?: SendOptions) => Promise<RunResult>;
  readonly summarize: () => Promise<Run>;
  readonly resume?: (options?: SendOptions) => Promise<Run>;
  readonly close: () => void | Promise<void>;
  readonly [Symbol.asyncDispose]: () => Promise<void>;
}

export interface CursorSdkErrorOptions {
  readonly cause?: unknown;
  readonly isRetryable?: boolean;
  readonly code?: string;
  readonly status?: number;
}

export interface CursorSdkModule {
  readonly CursorSdkError: new (
    message: string,
    options?: CursorSdkErrorOptions,
  ) => Error & { readonly code?: string; readonly status?: number; readonly isRetryable?: boolean };
  readonly AuthenticationError: new (
    message: string,
    options?: CursorSdkErrorOptions,
  ) => Error & { readonly code?: string; readonly status?: number };
  readonly ConfigurationError: new (
    message: string,
    options?: CursorSdkErrorOptions,
  ) => Error & { readonly code?: string; readonly status?: number };
  readonly InMemoryCredentialStore: new () => SdkCredentialStore;
  readonly JsonlLocalAgentStore: new (root: string) => CursorLocalStoreHandle;
  readonly Cursor: {
    readonly auth: {
      readonly login: (options?: SdkLoginOptions) => Promise<SdkLoginResult>;
    };
    readonly configure: (options: CursorConfigureOptions) => void;
  };
  readonly Agent: {
    readonly create: (options?: AgentOptions) => Promise<CursorSdkAgentHandle>;
    readonly resume: (agentId: string, options?: AgentOptions) => Promise<CursorSdkAgentHandle>;
    readonly prompt: (prompt: string, options?: AgentOptions) => Promise<RunResult>;
    readonly messages: {
      readonly list: (
        agentId: string,
        options?: Record<string, unknown>,
      ) => Promise<ReadonlyArray<AgentMessage>>;
    };
    readonly listRuns: (
      agentId: string,
      options?: ListRunsOptions,
    ) => Promise<{ readonly items: ReadonlyArray<RunRecord>; readonly nextCursor?: string }>;
    readonly cancelRun: (runId: string, options?: Record<string, unknown>) => Promise<void>;
  };
  readonly createAgentPlatform: (options?: {
    readonly workspaceRef?: string;
    readonly localStore?: CursorLocalStoreHandle;
  }) => Promise<CursorAgentPlatform>;
}

export interface CursorSqliteModule {
  readonly SqliteLocalAgentStore: {
    readonly open: (options: {
      readonly workspaceRef?: string;
      readonly stateRoot?: string;
      readonly path?: string;
      readonly [key: string]: unknown;
    }) => Promise<CursorLocalStoreHandle>;
  };
}
