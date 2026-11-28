import type { SearchEngine } from "@t3tools/contracts";
import { suggestionQuerySensitive } from "@t3tools/contracts/suggestionGuard";

const MAX_SUGGESTIONS = 4;
const DEFAULT_TIMEOUT_MS = 700;
const MAX_REDIRECTS = 2;

export function suggestionEndpoint(engine: SearchEngine, query: string): string | null {
  const q = encodeURIComponent(query);
  switch (engine) {
    case "google":
      return `https://suggestqueries.google.com/complete/search?client=chrome&q=${q}`;
    case "bing":
      return `https://api.bing.com/osjson.aspx?query=${q}`;
    case "duckduckgo":
      return `https://duckduckgo.com/ac/?type=list&q=${q}`;
    case "kagi":
      return `https://kagi.com/api/autosuggest?q=${q}`;
    case "brave":
      return `https://search.brave.com/api/suggest?q=${q}`;
  }
}

const sameEngineOrigin = (candidate: URL, engine: URL): boolean =>
  candidate.protocol === "https:" &&
  candidate.hostname === engine.hostname &&
  candidate.port === engine.port &&
  candidate.username === "" &&
  candidate.password === "";

/** Live suggestions from the engine's own suggest endpoint; any failure or a slow answer is an empty list. */
export async function fetchSearchSuggestions(input: {
  readonly engine: SearchEngine;
  readonly query: string;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}): Promise<ReadonlyArray<string>> {
  const query = input.query.trim();
  if (query === "" || suggestionQuerySensitive(query)) return [];
  const endpoint = suggestionEndpoint(input.engine, query);
  if (endpoint === null) return [];
  try {
    const engineUrl = new URL(endpoint);
    const signal = AbortSignal.timeout(input.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    let target = engineUrl;
    for (let hop = 0; ; hop += 1) {
      const response = await (input.fetchImpl ?? fetch)(target.href, {
        signal,
        redirect: "manual",
        headers: { accept: "application/json" },
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (location === null || hop >= MAX_REDIRECTS) return [];
        target = new URL(location, target);
        if (!sameEngineOrigin(target, engineUrl)) return [];
        continue;
      }
      if (!response.ok) return [];
      if (response.url !== "" && !sameEngineOrigin(new URL(response.url), engineUrl)) return [];
      const body: unknown = await response.json();
      const list = Array.isArray(body) ? body[1] : null;
      if (!Array.isArray(list)) return [];
      return list
        .filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "")
        .slice(0, MAX_SUGGESTIONS);
    }
  } catch {
    return [];
  }
}
