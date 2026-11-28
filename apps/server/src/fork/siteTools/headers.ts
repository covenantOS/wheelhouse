/**
 * Request-header handling for site tools. Only names and value *sources* are kept — the value
 * itself is compared inside the page that produced it and then dropped (ARCHITECTURE-W2 2.4.2).
 */
import type { CapturedHeader } from "@t3tools/contracts";

/** Names worth resolving against in-page sources; everything else is recorded as `none`. */
const AUTH_LIKE =
  /^authorization$|token|csrf|xsrf|api[-_]?key|apikey|auth|session|signature|device|client[-_]?id|x-csrf|x-xsrf/i;

const BROWSER_OWNED = new Set([
  "accept",
  "accept-encoding",
  "accept-language",
  "cache-control",
  "connection",
  "content-length",
  "content-type",
  "cookie",
  "dnt",
  "host",
  "origin",
  "pragma",
  "priority",
  "referer",
  "sec-ch-ua",
  "sec-ch-ua-mobile",
  "sec-ch-ua-platform",
  "sec-fetch-dest",
  "sec-fetch-mode",
  "sec-fetch-site",
  "sec-fetch-user",
  "upgrade-insecure-requests",
  "user-agent",
]);

const isAuthLikeHeader = (name: string): boolean =>
  AUTH_LIKE.test(name) && !BROWSER_OWNED.has(name.toLowerCase());

/**
 * A `CapturedHeader` skeleton for an observed header name. The capture side upgrades `source`
 * from `none` via the in-page probe; unresolved auth headers keep `constant` (seen, unexplained).
 */
export const headerStub = (name: string, resolved: CapturedHeader | undefined): CapturedHeader => ({
  name: name.slice(0, 128) as CapturedHeader["name"],
  source:
    resolved?.source ??
    (name.toLowerCase() === "cookie" ? "cookie" : isAuthLikeHeader(name) ? "constant" : "none"),
  sourceKey: resolved?.sourceKey ?? null,
});

export const mergeHeaders = (
  existing: ReadonlyArray<CapturedHeader>,
  incoming: ReadonlyArray<CapturedHeader>,
): ReadonlyArray<CapturedHeader> => {
  const byName = new Map<string, CapturedHeader>();
  for (const header of existing) byName.set(header.name.toLowerCase(), header);
  for (const header of incoming) {
    const key = header.name.toLowerCase();
    const current = byName.get(key);
    // Prefer a resolved source (cookie/storage/meta) over `none`/`constant`.
    if (
      current === undefined ||
      ((current.source === "none" || current.source === "constant") &&
        header.source !== "none" &&
        header.source !== "constant")
    )
      byName.set(key, header);
  }
  return [...byName.values()];
};

/**
 * The in-page probe (served to the desktop tap via GET .../scripts so both browsers run the same
 * code). Input: `[{name, value}]` pairs from the request event. Output: `[{name, source,
 * sourceKey}]` — values are compared in-page and never returned.
 */
export const PROBE_SOURCE = `function(probePairs) {
  var found = [];
  var lower = function(v) { return String(v).toLowerCase(); };
  var sources = [];
  try {
    (document.cookie || "").split(/;\\s*/).forEach(function(pair) {
      var at = pair.indexOf("=");
      if (at > 0) sources.push({ source: "cookie", sourceKey: pair.slice(0, at), value: pair.slice(at + 1) });
    });
  } catch (e) {}
  [["localStorage", localStorage], ["sessionStorage", sessionStorage]].forEach(function(entry) {
    try {
      var store = entry[1];
      for (var i = 0; i < store.length; i++) {
        var key = store.key(i);
        var raw = store.getItem(key);
        if (raw == null) continue;
        sources.push({ source: entry[0], sourceKey: key, value: raw });
        try {
          var parsed = JSON.parse(raw);
          if (typeof parsed === "string") sources.push({ source: entry[0], sourceKey: key, value: parsed });
          else if (parsed && typeof parsed === "object") {
            Object.keys(parsed).forEach(function(k) {
              if (typeof parsed[k] === "string")
                sources.push({ source: entry[0], sourceKey: key + "." + k, value: parsed[k] });
            });
          }
        } catch (e) {}
      }
    } catch (e) {}
  });
  try {
    document.querySelectorAll("meta[name],meta[property]").forEach(function(meta) {
      var key = meta.getAttribute("name") || meta.getAttribute("property");
      var value = meta.getAttribute("content");
      if (key && value) sources.push({ source: "csrfMeta", sourceKey: key, value: value });
    });
  } catch (e) {}
  probePairs.forEach(function(pair) {
    var match = sources.find(function(candidate) {
      return candidate.value === pair.value ||
        (pair.value.length > 3 && lower(pair.value).indexOf(lower(candidate.value)) === 0) ||
        (candidate.value.length > 3 && lower(pair.value).indexOf(lower(candidate.value)) >= 0 &&
          lower(pair.value).indexOf("bearer ") === 0);
    });
    if (match !== undefined) {
      var bare = lower(pair.value).indexOf("bearer ") === 0 ? pair.value.slice(7) : pair.value;
      var exact = sources.find(function(candidate) { return candidate.value === bare; });
      found.push({ name: pair.name, source: (exact || match).source, sourceKey: (exact || match).sourceKey });
    } else {
      found.push({ name: pair.name, source: "constant", sourceKey: null });
    }
  });
  return found;
}`;
