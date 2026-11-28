import { describe, expect, it } from "vite-plus/test";

import type { SiteEndpoint } from "@t3tools/contracts";

import { buildCallPlan, siteCallExpression } from "./callPlan.ts";
import { inferEndpoints } from "./inference.ts";
import { templateOf } from "./pathTemplate.ts";

const ORIGIN = "https://app.example.com";

const endpoint = (pathTemplate: string, method: SiteEndpoint["method"] = "GET"): SiteEndpoint => ({
  id: "ep_1" as SiteEndpoint["id"],
  origin: ORIGIN as SiteEndpoint["origin"],
  name: "example.thing" as SiteEndpoint["name"],
  description: "",
  method,
  pathTemplate: pathTemplate as SiteEndpoint["pathTemplate"],
  querySchema: null,
  bodySchema: null,
  responseSchema: null,
  headers: [{ name: "X-Api-Key" as never, source: "localStorage", sourceKey: "apiKey" as never }],
  risk: "read",
  riskOverriddenByWill: false,
  verification: { status: "unverified", verifiedAt: null },
  observedCount: 1,
  updatedAt: "2026-11-01T00:00:00.000Z" as SiteEndpoint["updatedAt"],
});

const runInPage = async (
  expression: string,
  page: {
    readonly origin: string;
    readonly respond: (url: string, init: RequestInit) => Partial<Response>;
  },
) => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetch = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const response = page.respond(url, init);
    return {
      status: 200,
      type: "basic",
      url,
      text: async () => "{}",
      ...response,
    };
  };
  const storage = { getItem: () => "k_live_secret", length: 0, key: () => null };
  const location = { origin: page.origin, href: `${page.origin}/home` };
  const document = { querySelector: () => null };
  const run = new Function(
    "fetch",
    "location",
    "localStorage",
    "sessionStorage",
    "document",
    `return ${expression};`,
  ) as (...args: unknown[]) => Promise<Record<string, unknown>>;
  const result = await run(fetch, location, storage, storage, document);
  return { result, calls };
};

describe("replay stays on the approved origin", () => {
  it("refuses a template whose segment decodes to a separator or dot segment", () => {
    for (const template of [
      "/%2F%2Fevil.example",
      "/%2F%2Fevil.example/x",
      "/a/%2E%2E/%2E%2E/admin",
      "/a/../admin",
      "/a/%5Cevil",
      "/a/%3Fx=1",
      "/a/%23frag",
    ]) {
      const plan = buildCallPlan(endpoint(template), {});
      expect(typeof plan.refused, template).toBe("string");
    }
  });

  it("refuses an arg that would become a dot segment", () => {
    const plan = buildCallPlan(endpoint("/v1/files/{fileId}"), { fileId: ".." });
    expect(typeof plan.refused).toBe("string");
    const encoded = buildCallPlan(endpoint("/v1/files/{fileId}"), { fileId: "a/../../x" });
    expect(encoded.refused).toBeNull();
    expect(new URL(encoded.url).origin).toBe(ORIGIN);
    expect(new URL(encoded.url).pathname).toBe("/v1/files/a%2F..%2F..%2Fx");
  });

  it("never builds a URL on another host", () => {
    const plan = buildCallPlan(endpoint("/%2F%2Fevil.example"), {});
    expect(typeof plan.refused).toBe("string");
    expect(new URL(plan.url).origin).toBe(ORIGIN);
  });

  it("does not learn templates from paths with encoded separators", () => {
    expect(() => templateOf(`${ORIGIN}/%2F%2Fevil.example/x`)).toThrow();
    const { created } = inferEndpoints(
      ORIGIN,
      [],
      [
        {
          method: "GET",
          url: `${ORIGIN}/%2F%2Fevil.example/x`,
          requestHeaders: [],
          requestBody: null,
          responseStatus: 200,
          responseBody: { ok: true },
        },
      ],
    );
    expect(created).toEqual([]);
  });

  it("the page refuses a URL whose origin differs from the approved origin before fetching", async () => {
    const plan = buildCallPlan(endpoint("/v1/contacts"), {});
    const tampered = { ...plan, url: "https://evil.example/v1/contacts" };
    const { result, calls } = await runInPage(siteCallExpression(tampered, 1_000), {
      origin: ORIGIN,
      respond: () => ({}),
    });
    expect(calls).toEqual([]);
    expect(result["blocked"]).toBe("origin");
  });

  it("the page refuses to run in a tab on another origin", async () => {
    const plan = buildCallPlan(endpoint("/v1/contacts"), {});
    const { result, calls } = await runInPage(siteCallExpression(plan, 1_000), {
      origin: "https://evil.example",
      respond: () => ({}),
    });
    expect(calls).toEqual([]);
    expect(result["blocked"]).toBe("origin");
  });

  it("the page does not follow redirects and reports them as blocked", async () => {
    const plan = buildCallPlan(endpoint("/v1/contacts"), {});
    const { result, calls } = await runInPage(siteCallExpression(plan, 1_000), {
      origin: ORIGIN,
      respond: () => ({ type: "opaqueredirect", status: 0 }),
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init.redirect).toBe("manual");
    expect(calls[0]!.init.credentials).toBe("same-origin");
    expect(result["blocked"]).toBe("redirect");
    expect(result["body"]).toBeNull();
  });

  it("the page answers normally on the approved origin", async () => {
    const plan = buildCallPlan(endpoint("/v1/contacts"), {});
    const { result, calls } = await runInPage(siteCallExpression(plan, 1_000), {
      origin: ORIGIN,
      respond: () => ({}),
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${ORIGIN}/v1/contacts`);
    expect(result["blocked"]).toBeNull();
    expect(result["status"]).toBe(200);
  });
});
