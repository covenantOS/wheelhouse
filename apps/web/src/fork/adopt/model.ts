export type AdoptItemStatus = "add" | "update" | "unchanged" | "conflict" | "overwrite";

export interface AdoptItem {
  readonly key: string;
  readonly kind: string;
  readonly label: string;
  readonly detail: string;
  readonly status: AdoptItemStatus;
}

export interface ReentryEntry {
  readonly itemKey: string;
  readonly label: string;
  readonly field: string;
  readonly kind: "environment" | "config" | "secret-reference";
  readonly secretProvider?: string;
}

export interface NotCopied {
  readonly name: string;
  readonly reason: string;
}

export interface LinkSuggestion {
  readonly origin: string | null;
  readonly running: boolean;
  readonly serverVersion: string | null;
}

export type SourceStatus =
  | { readonly found: true; readonly path: string; readonly link: LinkSuggestion }
  | { readonly found: false; readonly searched: ReadonlyArray<string> };

export interface AdoptStatus {
  readonly source: SourceStatus;
  readonly adoptedAt: string | null;
  readonly dismissedAt: string | null;
  readonly firstRunPending: boolean;
  readonly reentry: ReadonlyArray<ReentryEntry>;
  readonly notCopied: ReadonlyArray<NotCopied>;
}

export interface AdoptPreview {
  readonly sourcePath: string;
  readonly items: ReadonlyArray<AdoptItem>;
  readonly reentry: ReadonlyArray<ReentryEntry>;
  readonly notCopied: ReadonlyArray<NotCopied>;
  readonly notes: ReadonlyArray<string>;
  readonly conflicts: ReadonlyArray<string>;
}

export interface AdoptResult extends AdoptPreview {
  readonly written: ReadonlyArray<string>;
  readonly skippedConflicts: ReadonlyArray<string>;
  readonly adoptedAt: string;
}

export const STATUS_LABEL: Record<AdoptItemStatus, string> = {
  add: "New here",
  update: "Newer in T3 Code",
  unchanged: "Already here",
  conflict: "Changed here",
  overwrite: "Will replace",
};

export const pendingChanges = (items: ReadonlyArray<AdoptItem>): number =>
  items.filter(
    (item) => item.status === "add" || item.status === "update" || item.status === "overwrite",
  ).length;

export const reentryLine = (entry: ReentryEntry): string => {
  const where =
    entry.kind === "environment"
      ? `environment variable ${entry.field}`
      : entry.kind === "secret-reference"
        ? `${entry.field} (was read from the secret provider ${entry.secretProvider ?? "in T3 Code"})`
        : entry.field;
  return `${entry.label}: ${where}`;
};

export const adoptedSummary = (
  result: Pick<AdoptResult, "written" | "skippedConflicts" | "reentry">,
): string => {
  const agents = result.written.filter((key) => key.startsWith("provider:")).length;
  const parts = [`Brought over ${agents} ${agents === 1 ? "agent" : "agents"} from T3 Code.`];
  if (result.reentry.length > 0) {
    parts.push(
      `${result.reentry.length} ${result.reentry.length === 1 ? "key" : "keys"} to enter again.`,
    );
  }
  if (result.skippedConflicts.length > 0) {
    parts.push(
      `${result.skippedConflicts.length} left alone because you changed ${result.skippedConflicts.length === 1 ? "it" : "them"} here.`,
    );
  }
  return parts.join(" ");
};

export interface LinkStep {
  readonly title: string;
  readonly body: string;
}

export const linkSteps = (link: LinkSuggestion | null): ReadonlyArray<LinkStep> => {
  const address = link?.origin ?? "its address";
  return [
    {
      title: "In T3 Code Nightly on this machine",
      body: "Open Settings, then Sharing & access, then Authorized clients, and choose Create link. Copy the pairing code.",
    },
    {
      title: "In Wheelhouse",
      body: `Open Settings, then Connections, choose Add environment, enter ${address} as the host, paste the pairing code and add it. Your existing threads and history show under that environment, so nothing is imported.`,
    },
    {
      title: "For Lewis",
      body: "In Add environment, use the SSH tab and pick lewis, which opens a tunnel without a code. If Lewis is not listed, create a link in T3 Code on Lewis (the same Sharing & access step) and enter its address and code.",
    },
    {
      title: "Optional: let agents here run threads there",
      body: "Turn on Linked environments under Settings, then Labs, and choose Link under Settings, then Linked environments.",
    },
  ];
};
