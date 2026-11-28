import type { BrowserWindowId } from "@t3tools/contracts";

/** One result a provider adds to the command bar; `run` executes it in place of a shell action. */
export interface CommandBarProviderResult {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly score: number;
  readonly badge?: string;
  readonly run: () => Promise<void> | void;
}

export interface CommandBarProviderContext {
  readonly windowId: BrowserWindowId;
  readonly query: string;
  readonly signal: AbortSignal;
}

/**
 * A command bar source for workspace areas: Flow tasks,
 * Tempo people, Queries, Keystone tools, personas. Providers answer within `timeoutMs` or are
 * skipped for that keystroke.
 */
export interface CommandBarProvider {
  readonly id: string;
  readonly label: string;
  readonly timeoutMs?: number;
  readonly search: (
    context: CommandBarProviderContext,
  ) => Promise<ReadonlyArray<CommandBarProviderResult>>;
}

const DEFAULT_PROVIDER_TIMEOUT_MS = 400;

/** Queries every provider at once; a slow or failing provider contributes nothing. */
export async function searchCommandBarProviders(
  providers: ReadonlyArray<CommandBarProvider>,
  context: CommandBarProviderContext,
): Promise<ReadonlyArray<CommandBarProviderResult & { readonly providerId: string }>> {
  const settled = await Promise.all(
    providers.map(async (provider) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const timeout = new Promise<ReadonlyArray<CommandBarProviderResult>>((resolve) => {
          timer = setTimeout(() => resolve([]), provider.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS);
        });
        const results = await Promise.race([provider.search(context), timeout]);
        return results.map((result) => ({ ...result, providerId: provider.id }));
      } catch {
        return [];
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    }),
  );
  return settled.flat().toSorted((a, b) => b.score - a.score);
}
