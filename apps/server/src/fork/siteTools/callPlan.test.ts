import { describe, expect, it } from "vite-plus/test";

import type { CapturedHeader, SiteEndpoint } from "@t3tools/contracts";

import { buildCallPlan, siteCallExpression } from "./callPlan.ts";

const endpoint = (over: Partial<SiteEndpoint>): SiteEndpoint => ({
  id: "ep_1" as SiteEndpoint["id"],
  origin: "https://app.example.com" as SiteEndpoint["origin"],
  name: "example.getContact" as SiteEndpoint["name"],
  description: "",
  method: "GET",
  pathTemplate: "/v1/contacts/{contactId}" as SiteEndpoint["pathTemplate"],
  querySchema: {
    type: "object",
    properties: { expand: { type: "string" } },
    required: ["expand"],
  } as SiteEndpoint["querySchema"],
  bodySchema: null,
  responseSchema: null,
  headers: [],
  risk: "read",
  riskOverriddenByWill: false,
  verification: { status: "unverified", verifiedAt: null },
  observedCount: 3,
  updatedAt: "2026-11-01T00:00:00.000Z" as SiteEndpoint["updatedAt"],
  ...over,
});

const csrf: CapturedHeader = {
  name: "X-CSRF-Token" as CapturedHeader["name"],
  source: "csrfMeta",
  sourceKey: "csrf-token",
};

describe("buildCallPlan", () => {
  it("fills path slots, then sends leftovers as query on GET", () => {
    const plan = buildCallPlan(endpoint({}), { contactId: "c_9", expand: "deals" });
    expect(plan.missing).toEqual([]);
    expect(plan.url).toBe("https://app.example.com/v1/contacts/c_9?expand=deals");
    expect(plan.body).toBeUndefined();
  });

  it("refuses a route that still holds a word Will has not named", () => {
    const plan = buildCallPlan(
      endpoint({ pathTemplate: "/v1/{w-1a2b3c4d}/{contactId}" as SiteEndpoint["pathTemplate"] }),
      { contactId: "c_9", expand: "deals" },
    );
    expect(plan.refused).toContain("not been named");
  });

  it("never asks for or sends a placeholder key", () => {
    const plan = buildCallPlan(
      endpoint({
        querySchema: {
          type: "object",
          properties: { expand: { type: "string" }, "{k-1a2b3c4d}": { type: "string" } },
          required: ["expand", "{k-1a2b3c4d}", "{email}"],
        } as SiteEndpoint["querySchema"],
      }),
      { contactId: "c_9", expand: "deals", "{k-1a2b3c4d}": "x" },
    );
    expect(plan.missing).toEqual([]);
    expect(plan.url).toBe("https://app.example.com/v1/contacts/c_9?expand=deals");
  });

  it("reports missing required args", () => {
    const plan = buildCallPlan(endpoint({}), { contactId: "c_9" });
    expect(plan.missing).toEqual(["expand"]);
  });

  it("sends the body on POST and keeps auth headers as a resolution spec", () => {
    const plan = buildCallPlan(
      endpoint({
        method: "POST",
        pathTemplate: "/v1/messages" as SiteEndpoint["pathTemplate"],
        querySchema: null,
        headers: [csrf],
      }),
      { body: "hi", conversationId: "conv_1" },
    );
    expect(plan.url).toBe("https://app.example.com/v1/messages");
    expect(JSON.parse(plan.body!)).toEqual({ body: "hi", conversationId: "conv_1" });
    expect(plan.headerSpec).toEqual([csrf]);
    expect(JSON.stringify(plan.headerSpec)).not.toContain("s3cr3t");
  });
});

/**
 * Replay the generated in-page fetch in Node with stub page globals: the exact expression an
 * `evaluate` op would run inside the tab. Asserts the request the site would receive.
 */
describe("siteCallExpression (replay)", () => {
  const run = async (
    expression: string,
    page: {
      fetch: (url: string, init: Record<string, unknown>) => Promise<unknown>;
      localStorage?: Record<string, string>;
      meta?: Record<string, string>;
    },
  ) => {
    const globals: Record<string, unknown> = {
      fetch: page.fetch,
      localStorage: {
        getItem: (key: string) => page.localStorage?.[key] ?? null,
      },
      sessionStorage: { getItem: () => null },
      location: { origin: "https://app.example.com", href: "https://app.example.com/" },
      document: {
        querySelector: (selector: string) => {
          const match = /meta\[name="([^"]+)"\]/.exec(selector);
          const value = match === null ? null : page.meta?.[match[1]!];
          return value === undefined || value === null ? null : { getAttribute: () => value };
        },
      },
    };
    const factory = new Function(...Object.keys(globals), `return (${expression});`);
    return factory(...Object.values(globals)) as Promise<{
      status: number;
      body: unknown;
      truncated: boolean;
      unresolved: string[];
    }>;
  };

  it("replays a GET with query args and resolves a csrfMeta header in-page", async () => {
    const calls: Array<{ url: string; init: Record<string, unknown> }> = [];
    const plan = buildCallPlan(endpoint({ headers: [csrf] }), {
      contactId: "c_9",
      expand: "deals",
    });
    const result = await run(siteCallExpression(plan, 200_000), {
      meta: { "csrf-token": "TOKEN_FROM_META" },
      fetch: async (url, init) => {
        calls.push({ url, init });
        return {
          status: 200,
          text: async () => JSON.stringify({ id: "c_9" }),
        };
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://app.example.com/v1/contacts/c_9?expand=deals");
    expect(calls[0]!.init["method"]).toBe("GET");
    expect(calls[0]!.init["credentials"]).toBe("same-origin");
    expect(calls[0]!.init["redirect"]).toBe("manual");
    expect((calls[0]!.init["headers"] as Record<string, string>)["X-CSRF-Token"]).toBe(
      "TOKEN_FROM_META",
    );
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ id: "c_9" });
    expect(result.unresolved).toEqual([]);
  });

  it("replays a POST with a JSON body and resolves a localStorage token", async () => {
    const storageHeader: CapturedHeader = {
      name: "Authorization" as CapturedHeader["name"],
      source: "localStorage",
      sourceKey: "jwt.token",
    };
    const calls: Array<{ url: string; init: Record<string, unknown> }> = [];
    const plan = buildCallPlan(
      endpoint({
        method: "POST",
        pathTemplate: "/v1/messages" as never,
        querySchema: null,
        headers: [storageHeader],
      }),
      { body: "hi" },
    );
    const result = await run(siteCallExpression(plan, 200_000), {
      localStorage: { jwt: JSON.stringify({ token: "STORED_TOKEN" }) },
      fetch: async (url, init) => {
        calls.push({ url, init });
        return { status: 201, text: async () => JSON.stringify({ ok: true }) };
      },
    });
    const headers = calls[0]!.init["headers"] as Record<string, string>;
    expect(headers["Authorization"]).toBe("STORED_TOKEN");
    expect(calls[0]!.init["body"]).toBe(JSON.stringify({ body: "hi" }));
    expect(result.status).toBe(201);
  });

  it("flags an auth header it cannot resolve instead of guessing", async () => {
    const plan = buildCallPlan(endpoint({ headers: [csrf] }), {
      contactId: "c_9",
      expand: "deals",
    });
    const result = await run(siteCallExpression(plan, 200_000), {
      fetch: async () => ({ status: 401, text: async () => "{}" }),
    });
    expect(result.unresolved).toEqual(["X-CSRF-Token"]);
    expect(result.status).toBe(401);
  });
});
