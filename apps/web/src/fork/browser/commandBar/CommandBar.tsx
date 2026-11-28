/* oxlint-disable shadcn/no-unknown-classes -- Command bar layout is defined in browserShell.css. */
import type {
  BrowserHistoryMatch,
  BrowserItem,
  BrowserStoreSnapshot,
  BrowserWindowId,
  SearchEngine,
  SlpBrowserBridge,
} from "@t3tools/contracts";
import {
  Archive,
  Bot,
  Clock3,
  Command,
  Globe2,
  Pin,
  Search,
  SquareArrowOutUpRight,
  Star,
  Zap,
} from "lucide-react";
import {
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { EASE, prefersReducedMotion } from "../../design/motion";

import { suggestionQuerySensitive } from "@t3tools/contracts/suggestionGuard";

import { cn } from "~/lib/utils";

import { searchEngineLabel } from "./omnibox";
import { searchCommandBarProviders, type CommandBarProvider } from "./providers";
import { rankCommandBarResults, type CommandBarMode, type CommandBarResult } from "./ranking";
import { isMacPlatform } from "~/lib/utils";

export function BrowserCommandBar(props: {
  readonly bridge: SlpBrowserBridge;
  readonly snapshot: BrowserStoreSnapshot;
  readonly windowId: BrowserWindowId;
  readonly mode: CommandBarMode;
  readonly initialQuery?: string;
  readonly searchEngine?: SearchEngine;
  readonly onClose: () => void;
  readonly onExecute: (result: CommandBarResult) => Promise<void> | void;
  readonly providers?: ReadonlyArray<CommandBarProvider>;
  readonly origin?: DOMRect | null;
}) {
  const {
    bridge,
    snapshot,
    windowId,
    mode,
    initialQuery = "",
    searchEngine = "google",
    onClose,
    onExecute,
  } = props;
  const providers = props.providers ?? NO_PROVIDERS;
  const [providerHits, setProviderHits] = useState<ProviderHits>(NO_PROVIDER_HITS);
  const [query, setQuery] = useState(initialQuery);
  const [history, setHistory] = useState<readonly BrowserHistoryMatch[]>([]);
  const [archived, setArchived] = useState<readonly BrowserItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [moved, setMoved] = useState(false);
  const [suggestionHits, setSuggestionHits] = useState<SuggestionHits>(NO_SUGGESTIONS);
  const [executing, setExecuting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const barRef = useRef<HTMLElement>(null);
  const origin = props.origin ?? null;

  const growFromOrigin = useEffectEvent(() => {
    const bar = barRef.current;
    if (!bar || !origin || prefersReducedMotion()) return;
    const target = bar.getBoundingClientRect();
    if (target.width === 0 || target.height === 0) return;
    const scaleX = origin.width / target.width;
    const scaleY = origin.height / target.height;
    bar.animate(
      [
        {
          transformOrigin: "top left",
          transform: `translate(${origin.left - target.left}px, ${origin.top - target.top}px) scale(${scaleX}, ${scaleY})`,
          opacity: 0.4,
        },
        { transformOrigin: "top left", transform: "none", opacity: 1 },
      ],
      { duration: 130, easing: EASE.out },
    );
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- grows the bar out of the address pill that opened it; keyboard opens skip this
  useLayoutEffect(() => {
    growFromOrigin();
  }, []);
  const deferredQuery = useDeferredValue(query);
  const providerResults =
    providers.length > 0 && providerHits.query === deferredQuery && deferredQuery.trim() !== ""
      ? providerHits.results
      : NO_PROVIDER_HITS.results;
  const suggestions =
    suggestionHits.query === deferredQuery.trim() ? suggestionHits.list : NO_SUGGESTIONS.list;
  const results = rankCommandBarResults({
    snapshot,
    windowId,
    history,
    archived,
    query,
    mode,
    searchEngine,
    providerResults,
    suggestions,
  });
  const selectedIndex = Math.max(
    0,
    results.findIndex((result) => result.id === selectedId),
  );
  const select = (index: number) => setSelectedId(results[index]?.id ?? null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- live suggestions come from the search engine through the desktop main process
  useEffect(() => {
    const text = deferredQuery.trim();
    if (mode === "commands" || text === "" || /^[/?]/.test(text) || suggestionQuerySensitive(text))
      return;
    let current = true;
    const timeout = window.setTimeout(() => {
      bridge
        .searchSuggestions({ query: text })
        .then((list) => {
          if (current) setSuggestionHits({ query: text, list });
        })
        .catch(() => undefined);
    }, 120);
    return () => {
      current = false;
      window.clearTimeout(timeout);
    };
  }, [bridge, deferredQuery, mode]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- wave 2 providers answer asynchronously from their own sources
  useEffect(() => {
    if (providers.length === 0 || deferredQuery.trim() === "") return;
    const controller = new AbortController();
    void searchCommandBarProviders(providers, {
      windowId,
      query: deferredQuery,
      signal: controller.signal,
    }).then((found) => {
      if (controller.signal.aborted) return;
      setProviderHits({
        query: deferredQuery,
        results: found.map((result) => ({
          id: `provider:${result.providerId}:${result.id}`,
          title: result.title,
          subtitle: result.badge ? `${result.badge} · ${result.subtitle}` : result.subtitle,
          action: "provider",
          ...(result.badge ? { keywords: [result.badge] } : {}),
          source: "provider",
          score: result.score,
          run: result.run,
        })),
      });
    });
    return () => controller.abort();
  }, [providers, deferredQuery, windowId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- frecency history and archived tabs come from the desktop search index
  useEffect(() => {
    let current = true;
    const timeout = window.setTimeout(() => {
      void Promise.all([
        mode === "commands"
          ? Promise.resolve({ matches: [] })
          : bridge.searchHistory({ query: deferredQuery, limit: 40 }),
        mode === "commands"
          ? Promise.resolve([])
          : bridge.searchArchivedItems({ query: deferredQuery, limit: 40 }),
      ])
        .then(([historyResult, archivedResult]) => {
          if (!current) return;
          setHistory(historyResult.matches);
          setArchived(archivedResult);
        })
        .catch(() => {
          if (current) {
            setHistory([]);
            setArchived([]);
          }
        });
    }, 60);
    return () => {
      current = false;
      window.clearTimeout(timeout);
    };
  }, [bridge, deferredQuery, mode]);

  const typed = query.trim() !== "";
  const readyToSubmit = typed || mode === "commands" || moved;
  const agentIndex = results.findIndex((result) => result.action === "ask-agent");

  const execute = async (result: CommandBarResult | undefined) => {
    if (!result || executing) return;
    setExecuting(true);
    await Promise.resolve(result.run ? result.run() : onExecute(result))
      .then(onClose)
      .finally(() => setExecuting(false));
  };

  const engineLabel = searchEngineLabel(searchEngine);
  const placeholder =
    mode === "commands" ? "Type a command" : `Search ${engineLabel} or enter address`;

  return (
    <div className="slp-command-layer" role="presentation" onMouseDown={onClose}>
      <section
        ref={barRef}
        className="slp-command-bar"
        role="dialog"
        aria-modal="true"
        aria-label={mode === "commands" ? "Commands" : "Command bar"}
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onClose();
          } else if (event.key === "Tab" && mode !== "commands" && agentIndex >= 0) {
            event.preventDefault();
            setMoved(true);
            select(selectedIndex === agentIndex ? 0 : agentIndex);
          } else if (event.key === "ArrowDown") {
            event.preventDefault();
            setMoved(true);
            select(Math.min(results.length - 1, selectedIndex + 1));
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setMoved(true);
            select(Math.max(0, selectedIndex - 1));
          } else if (event.key === "Enter") {
            event.preventDefault();
            if (readyToSubmit) void execute(results[selectedIndex]);
          }
        }}
      >
        <div className="slp-command-input-row">
          {mode === "commands" ? <CommandGlyph /> : <Search aria-hidden="true" />}
          <input
            ref={inputRef}
            autoFocus
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setSelectedId(null);
              setMoved(false);
            }}
            onFocus={(event) => {
              if (mode === "location") event.currentTarget.select();
            }}
            placeholder={placeholder}
            aria-label={placeholder}
            aria-controls="slp-command-results"
            aria-activedescendant={
              results[selectedIndex] ? `slp-result-${selectedIndex}` : undefined
            }
            autoComplete="off"
            spellCheck={false}
          />
          <kbd>esc</kbd>
        </div>
        <div className="slp-command-results" id="slp-command-results" role="listbox">
          {results.map((result, index) => (
            <button
              type="button"
              id={`slp-result-${index}`}
              role="option"
              aria-selected={index === selectedIndex}
              className={cn("slp-command-result", index === selectedIndex && "is-selected")}
              key={result.id}
              onMouseMove={() => setSelectedId(result.id)}
              onClick={() => void execute(result)}
              disabled={executing}
            >
              <ResultIcon result={result} />
              <span className="slp-command-result-copy">
                <span>{result.title}</span>
                {result.subtitle ? <small>{result.subtitle}</small> : null}
              </span>
              {result.shortcut ? <kbd>{shortcutLabel(result.shortcut)}</kbd> : null}
              {result.action === "open-history" || result.action === "search" ? (
                <SquareArrowOutUpRight className="slp-command-open-icon" aria-hidden="true" />
              ) : null}
            </button>
          ))}
          {results.length === 0 ? (
            <div className="slp-command-empty">
              <Search aria-hidden="true" />
              <span>{query ? "No matching tabs or commands" : "Start typing to search"}</span>
            </div>
          ) : null}
        </div>
        <footer className="slp-command-footer">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> Move
          </span>
          <span>
            <kbd>↵</kbd> Open
          </span>
          {mode !== "commands" ? (
            <span>
              <kbd>Tab</kbd> Ask agent
            </span>
          ) : null}
          <span>{results.length} results</span>
        </footer>
      </section>
    </div>
  );
}

const NO_PROVIDERS: ReadonlyArray<CommandBarProvider> = [];

interface ProviderHits {
  readonly query: string;
  readonly results: readonly CommandBarResult[];
}

const NO_PROVIDER_HITS: ProviderHits = { query: "", results: [] };

interface SuggestionHits {
  readonly query: string;
  readonly list: readonly string[];
}

const NO_SUGGESTIONS: SuggestionHits = { query: "", list: [] };

function shortcutLabel(shortcut: string): string {
  if (!isMacPlatform(typeof navigator === "undefined" ? "" : navigator.platform)) return shortcut;
  return shortcut.replace(/Ctrl/g, "⌘").replace(/Shift/g, "⇧").replace(/ /g, "");
}

/** The platform's command modifier: the ⌘ glyph on a Mac, "Ctrl" on Windows and Linux. */
function CommandGlyph() {
  if (isMacPlatform(typeof navigator === "undefined" ? "" : navigator.platform)) {
    return <Command aria-hidden="true" />;
  }
  return (
    <span aria-hidden="true" className="slp-command-glyph">
      Ctrl
    </span>
  );
}

function ResultIcon({ result }: { readonly result: CommandBarResult }) {
  const props = { "aria-hidden": true } as const;
  switch (result.source) {
    case "favorite":
      return <Star {...props} />;
    case "pinned":
      return <Pin {...props} />;
    case "archived":
      return <Archive {...props} />;
    case "history":
      return <Clock3 {...props} />;
    case "command":
      return <Zap {...props} />;
    case "agent":
      return <Bot {...props} />;
    case "suggestion":
      return <Search {...props} />;
    case "search":
      return result.id.startsWith("open:") ? <Globe2 {...props} /> : <Search {...props} />;
    default:
      return <Globe2 {...props} />;
  }
}
