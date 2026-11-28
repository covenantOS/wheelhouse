import type { SearchEngine } from "@t3tools/contracts";

export type OmniboxIntent =
  | { readonly kind: "navigate"; readonly url: string }
  | { readonly kind: "search"; readonly query: string; readonly url: string }
  | { readonly kind: "agent"; readonly text: string }
  | { readonly kind: "none" };

export const SEARCH_ENGINE_CHOICES: ReadonlyArray<{
  readonly id: SearchEngine;
  readonly label: string;
}> = [
  { id: "google", label: "Google" },
  { id: "bing", label: "Bing" },
  { id: "duckduckgo", label: "DuckDuckGo" },
  { id: "kagi", label: "Kagi" },
];

const SEARCH_URLS: Record<SearchEngine, string> = {
  google: "https://www.google.com/search?q=",
  bing: "https://www.bing.com/search?q=",
  duckduckgo: "https://duckduckgo.com/?q=",
  kagi: "https://kagi.com/search?q=",
  brave: "https://search.brave.com/search?q=",
};

const ENGINE_LABELS: Record<SearchEngine, string> = {
  google: "Google",
  bing: "Bing",
  duckduckgo: "DuckDuckGo",
  kagi: "Kagi",
  brave: "Brave",
};

export function searchEngineLabel(engine: SearchEngine): string {
  return ENGINE_LABELS[engine];
}

export function searchUrlFor(engine: SearchEngine, query: string): string {
  return `${SEARCH_URLS[engine]}${encodeURIComponent(query)}`;
}

const WEB_SCHEME = /^https?:\/\/\S+$/i;
const FILE_OR_ABOUT = /^(?:file:\/\/\/|about:)\S*$/i;
const LOCAL_HOST = /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3})(?::\d{1,5})?(?:[/?#]\S*)?$/i;
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?::\d{1,5})?(?:[/?#]\S*)?$/i;

export function routeOmniboxInput(raw: string, engine: SearchEngine): OmniboxIntent {
  const input = raw.trim();
  if (input === "") return { kind: "none" };
  if (input.startsWith("?") || input.startsWith("/")) {
    const text = input.slice(1).trim();
    return text === "" ? { kind: "none" } : { kind: "agent", text };
  }
  if (WEB_SCHEME.test(input) || FILE_OR_ABOUT.test(input)) return { kind: "navigate", url: input };
  if (LOCAL_HOST.test(input)) return { kind: "navigate", url: `http://${input}` };
  if (DOMAIN.test(input)) return { kind: "navigate", url: `https://${input}` };
  return { kind: "search", query: input, url: searchUrlFor(engine, input) };
}
