import type { BuiltPrelude } from "@t3tools/contracts";

/** Fixed text between the shared prelude and the per-agent section. It is part of the shared prefix. */
export const CHILD_SECTION_MARKER = "\n---\nYour task\n\n";

export interface ChildVariables {
  /** Per-agent values, always after the prelude (2.2 rule 1). */
  readonly tabId?: string | null;
  readonly cwd?: string | null;
  readonly context?: string | null;
}

/**
 * The first user message of a spawned child (2.2 rules 1 and 6): the persona's byte-identical
 * prelude, a fixed marker, then the variables and the brief. Nothing that differs between
 * children comes before the marker, so siblings share the whole prelude as a cached prefix.
 */
export function composeChildPrompt(
  prelude: BuiltPrelude,
  brief: string,
  variables: ChildVariables = {},
): string {
  const lines: string[] = [];
  if (variables.cwd) lines.push(`cwd: ${variables.cwd}`);
  if (variables.tabId) {
    lines.push(`tab: ${variables.tabId} (borrow it with browser_request_tab before you touch it)`);
  }
  const header = lines.length === 0 ? "" : `${lines.join("\n")}\n\n`;
  const context =
    variables.context && variables.context.length > 0 ? `${variables.context.trim()}\n\n` : "";
  return `${prelude.text}${CHILD_SECTION_MARKER}${header}${context}${brief.trim()}\n`;
}

/** Splits a composed child prompt back into the shared prefix and the per-agent tail. */
export function splitChildPrompt(prompt: string): { prefix: string; tail: string } | null {
  const at = prompt.indexOf(CHILD_SECTION_MARKER);
  if (at < 0) return null;
  return { prefix: prompt.slice(0, at), tail: prompt.slice(at) };
}

/** A conservative token estimate for text the tokenizer has not seen (about 3.6 characters each). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.6);
}

export interface CacheUsage {
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
}

/** pi's `input` is uncached and disjoint from `cacheRead`, so hit = cached / (cached + uncached). */
export function hitRate(usage: CacheUsage): number | null {
  const total = usage.cachedInputTokens + usage.uncachedInputTokens;
  return total <= 0 ? null : usage.cachedInputTokens / total;
}

export interface PreludeChange {
  readonly threadId: string;
  readonly expected: string;
  readonly observed: string;
}

export interface PreludeGuard {
  /** First sight of a thread records its hash; a later different hash returns the change once. */
  readonly observe: (threadId: string, hash: string) => PreludeChange | null;
  readonly hashOf: (threadId: string) => string | undefined;
  readonly changed: (threadId: string) => boolean;
  readonly forget: (threadId: string) => void;
}

/** Fan-out and long sessions both rely on one hash per thread (2.2 rule 2). */
export function makePreludeGuard(onChange?: (change: PreludeChange) => void): PreludeGuard {
  const recorded = new Map<string, string>();
  const flagged = new Set<string>();
  return {
    observe: (threadId, hash) => {
      const expected = recorded.get(threadId);
      if (expected === undefined) {
        recorded.set(threadId, hash);
        return null;
      }
      if (expected === hash) return null;
      flagged.add(threadId);
      const change = { threadId, expected, observed: hash };
      recorded.set(threadId, hash);
      onChange?.(change);
      return change;
    },
    hashOf: (threadId) => recorded.get(threadId),
    changed: (threadId) => flagged.has(threadId),
    forget: (threadId) => {
      recorded.delete(threadId);
      flagged.delete(threadId);
    },
  };
}
