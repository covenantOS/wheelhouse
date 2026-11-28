/**
 * Endpoint + flat args → a call plan. Same convention as Keystone's buildRequest: `{arg}` slots
 * in the URL fill from args; GET/DELETE send the rest as query params, other methods as a JSON
 * body. Header values are never in the plan — only a resolution spec the page resolves itself.
 */
import type { CapturedHeader, SiteEndpoint } from "@t3tools/contracts";

import { requiredArgs } from "./jsonSchema.ts";
import {
  isSafePath,
  pathSegments,
  TAP_PLACEHOLDER,
  templateArgs,
  UNNAMED_WORD,
} from "./pathTemplate.ts";

export interface CallPlan {
  readonly origin: string;
  readonly url: string;
  readonly method: SiteEndpoint["method"];
  /** `[{name, source, sourceKey}]` resolved inside the page — no values. */
  readonly headerSpec: ReadonlyArray<CapturedHeader>;
  readonly body: string | undefined;
  readonly missing: ReadonlyArray<string>;
  /** Why the plan must not run: an unsafe path or a URL that would leave the approved origin. */
  readonly refused: string | null;
}

const SLOT = /^\{([A-Za-z][A-Za-z0-9]*)\}$/;

const approvedOriginOf = (origin: string): string | null => {
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.origin === origin.replace(/\/+$/, "") ? parsed.origin : null;
  } catch {
    return null;
  }
};

export const buildCallPlan = (endpoint: SiteEndpoint, args: Record<string, unknown>): CallPlan => {
  const origin = approvedOriginOf(endpoint.origin);
  const refuse = (reason: string): CallPlan => ({
    origin: origin ?? endpoint.origin,
    url: origin ?? "about:blank",
    method: endpoint.method,
    headerSpec: [],
    body: undefined,
    missing: [],
    refused: reason,
  });
  if (origin === null) return refuse("The endpoint's origin is not a plain http(s) origin.");
  if (!isSafePath(endpoint.pathTemplate))
    return refuse("The endpoint's path decodes to a separator or a dot segment.");
  if (pathSegments(endpoint.pathTemplate).some((segment) => UNNAMED_WORD.test(segment)))
    return refuse(
      "Part of this route has not been named yet; ask Will to name it in the site tools review.",
    );
  const remaining = new Map(
    Object.entries(args).filter(([name]) => !TAP_PLACEHOLDER.test(name) && name !== "{}"),
  );
  const pathArgs = templateArgs(endpoint.pathTemplate);
  const missing: string[] = [];
  let unsafeArg: string | null = null;
  const path = pathSegments(endpoint.pathTemplate)
    .map((segment) => {
      const slot = SLOT.exec(segment);
      if (slot === null) return encodeURIComponent(segment);
      const name = slot[1]!;
      const value = remaining.get(name);
      remaining.delete(name);
      if (value === undefined) {
        missing.push(name);
        return `{${name}}`;
      }
      const text = String(value);
      if (text === "" || text === "." || text === "..") unsafeArg = name;
      return encodeURIComponent(text);
    })
    .join("/");
  if (unsafeArg !== null) return refuse(`The value of ${unsafeArg} would change the path.`);

  const sendable = (name: string) => !TAP_PLACEHOLDER.test(name) && name !== "{}";
  const declaredQuery = new Set(requiredArgs(endpoint.querySchema).filter(sendable));
  const declaredBody = new Set(requiredArgs(endpoint.bodySchema).filter(sendable));
  for (const name of declaredQuery) {
    if (!remaining.has(name) && !pathArgs.includes(name)) missing.push(name);
  }
  for (const name of declaredBody) {
    if (!remaining.has(name) && !pathArgs.includes(name)) missing.push(name);
  }

  const url = new URL(origin);
  url.pathname = `/${path}`;
  if (url.origin !== origin || url.pathname !== `/${path}`)
    return refuse("The built URL does not stay on the endpoint's origin and path.");
  const headerSpec = endpoint.headers.filter((header) => header.source !== "none");
  let body: string | undefined;
  if (endpoint.method === "GET" || endpoint.method === "DELETE") {
    for (const [name, value] of remaining) {
      if (Array.isArray(value))
        for (const item of value) url.searchParams.append(name, String(item));
      else url.searchParams.set(name, String(value));
    }
  } else if (remaining.size > 0) {
    body = JSON.stringify(Object.fromEntries(remaining));
  }
  if (url.origin !== origin) return refuse("The built URL left the endpoint's origin.");
  return {
    origin,
    url: url.toString(),
    method: endpoint.method,
    headerSpec,
    body,
    missing,
    refused: null,
  };
};

const SITE_CALL_SOURCE = `async function(spec) {
  var blocked = function(reason) {
    return { status: 0, body: null, truncated: false, unresolved: [], blocked: reason };
  };
  var target;
  try { target = new URL(spec.url); } catch (e) { return blocked("origin"); }
  if (target.origin !== spec.origin || location.origin !== spec.origin) return blocked("origin");
  var resolve = function(h) {
    try {
      if (h.source === "cookie") return null;
      if (h.source === "localStorage" || h.source === "sessionStorage") {
        var store = h.source === "localStorage" ? localStorage : sessionStorage;
        var parts = String(h.sourceKey || "").split(".");
        var raw = store.getItem(parts[0]);
        if (raw == null) return null;
        var value = raw;
        try { value = JSON.parse(raw); } catch (e) {}
        for (var i = 1; i < parts.length; i++) {
          if (value && typeof value === "object") value = value[parts[i]];
        }
        return typeof value === "string" && value.length > 0 ? value : (typeof raw === "string" ? raw : null);
      }
      if (h.source === "csrfMeta") {
        var meta = document.querySelector('meta[name="' + h.sourceKey + '"],meta[property="' + h.sourceKey + '"]');
        return meta ? meta.getAttribute("content") : null;
      }
      return null;
    } catch (e) { return null; }
  };
  var headers = {};
  var unresolved = [];
  (spec.headerSpec || []).forEach(function(h) {
    if (h.source === "cookie") return;
    var value = resolve(h);
    if (value != null) headers[h.name] = value;
    else if (h.source !== "none") unresolved.push(h.name);
  });
  if (!("Accept" in headers)) headers["Accept"] = "application/json";
  if (spec.body !== undefined && !("Content-Type" in headers)) headers["Content-Type"] = "application/json";
  var res = await fetch(target.href, { method: spec.method, headers: headers, body: spec.body, credentials: "same-origin", redirect: "manual" });
  if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) return blocked("redirect");
  if (res.url) {
    var landed;
    try { landed = new URL(res.url).origin; } catch (e) { landed = null; }
    if (landed !== spec.origin) return blocked("redirect");
  }
  var text = await res.text();
  var LIMIT = __BODY_LIMIT__;
  var truncated = text.length > LIMIT;
  var slice = truncated ? text.slice(0, LIMIT) : text;
  var body;
  try { body = JSON.parse(slice); } catch (e) { body = slice; }
  return { status: res.status, body: body, truncated: truncated, unresolved: unresolved, blocked: null };
}`;

/** The `Runtime.evaluate`/`evaluate` expression for one call; returns `SiteCallResult`-shaped JSON. */
export const siteCallExpression = (plan: CallPlan, limit: number): string => {
  const spec = JSON.stringify({
    origin: plan.origin,
    url: plan.url,
    method: plan.method,
    headerSpec: plan.headerSpec,
    body: plan.body,
  });
  return `(${SITE_CALL_SOURCE.replace("__BODY_LIMIT__", String(limit))})(${spec})`;
};
