import { describe, expect, it } from "vite-plus/test";

import type { CapturedHeader, SiteEndpoint } from "@t3tools/contracts";

import { inferEndpoints, nameFor, namespaceFor, riskFor } from "./inference.ts";
import type { CapturedSample } from "./samples.ts";

const header = (name: string, source = "none"): CapturedHeader => ({
  name: name as CapturedHeader["name"],
  source: source as CapturedHeader["source"],
  sourceKey: null,
});

const sample = (
  over: Partial<CapturedSample> & Pick<CapturedSample, "method" | "url">,
): CapturedSample => ({
  responseStatus: 200,
  requestHeaders: [],
  requestBody: null,
  responseBody: null,
  ...over,
});

describe("namespaceFor", () => {
  it("uses the registrable label and skips app/www prefixes", () => {
    expect(namespaceFor("https://app.gohighlevel.com")).toBe("gohighlevel");
    expect(namespaceFor("https://api.stripe.com")).toBe("stripe");
    expect(namespaceFor("http://localhost:3173")).toBe("localhost");
  });
});

describe("nameFor", () => {
  it("names ghl-style verb+resource actions", () => {
    expect(nameFor("ghl", "GET", "/v1/contacts")).toBe("ghl.listContacts");
    expect(nameFor("ghl", "GET", "/v1/contacts/{contactId}")).toBe("ghl.getContact");
    expect(nameFor("ghl", "POST", "/v1/messages")).toBe("ghl.createMessages");
    expect(nameFor("ghl", "DELETE", "/v1/contacts/{contactId}")).toBe("ghl.deleteContacts");
  });
});

describe("riskFor", () => {
  it("classifies reads, destructive writes and escalations", () => {
    expect(riskFor("GET", "/v1/invoices", false)).toBe("submit");
    expect(riskFor("GET", "/v1/invoices", false, true)).toBe("read");
    expect(riskFor("DELETE", "/v1/contacts/{id}", false)).toBe("destructive");
    expect(riskFor("POST", "/v1/payments", true)).toBe("money");
    expect(riskFor("POST", "/v1/messages/send", true)).toBe("people");
    expect(riskFor("POST", "/v1/contacts", true)).toBe("submit");
  });
});

const SECRET_VALUE = "s3cr3t-t0k3n-value";
const COOKIE_VALUE = "session=abc123xyz";

describe("inferEndpoints", () => {
  it("builds path templates and schemas from observed calls", () => {
    const { created } = inferEndpoints(
      "https://app.example.com",
      [],
      [
        sample({
          method: "GET",
          url: "https://app.example.com/v1/contacts/c_100",
          responseBody: { id: "" },
        }),
        sample({ method: "GET", url: "https://app.example.com/v1/contacts/c_200" }),
        sample({ method: "GET", url: "https://app.example.com/v1/contacts/c_300?expand=deals" }),
      ],
    );
    expect(created).toHaveLength(1);
    const endpoint = created[0]!;
    expect(endpoint.pathTemplate).toBe("/v1/contacts/{contactId}");
    expect(endpoint.method).toBe("GET");
    expect(endpoint.risk).toBe("submit");
    expect(endpoint.name).toBe("example.getContact");
    expect(endpoint.observed).toBe(3);
    expect(endpoint.querySchema).not.toBeNull();
    const props = (endpoint.querySchema as { properties: Record<string, unknown> }).properties;
    expect(Object.keys(props)).toContain("expand");
  });

  it("stores header names and sources only — never a header value or cookie", () => {
    const { created } = inferEndpoints(
      "https://app.example.com",
      [],
      [
        sample({
          method: "POST",
          url: "https://app.example.com/v1/messages",
          requestBody: { body: "hi" },
          responseBody: { id: "m1" },
          requestHeaders: [
            header("Authorization"),
            { name: "Cookie" as CapturedHeader["name"], source: "cookie", sourceKey: null },
            {
              name: "X-CSRF-Token" as CapturedHeader["name"],
              source: "csrfMeta",
              sourceKey: "csrf-token",
            },
          ],
        }),
      ],
    );
    const text = JSON.stringify(created);
    expect(text).not.toContain(SECRET_VALUE);
    expect(text).not.toContain(COOKIE_VALUE);
    const endpoint = created[0]!;
    const names = endpoint.headers.map((h) => h.name.toLowerCase());
    expect(names).toContain("authorization");
    expect(names).toContain("cookie");
    for (const h of endpoint.headers) {
      expect(Object.keys(h).sort()).toEqual(["name", "source", "sourceKey"].sort());
    }
    expect(endpoint.risk).toBe("people");
  });

  it("merges new samples into an existing endpoint row", () => {
    const existing: SiteEndpoint = {
      id: "ep_1" as SiteEndpoint["id"],
      origin: "https://app.example.com" as SiteEndpoint["origin"],
      name: "example.getContact" as SiteEndpoint["name"],
      description: "old",
      method: "GET",
      pathTemplate: "/v1/contacts/{contactId}" as SiteEndpoint["pathTemplate"],
      querySchema: null,
      bodySchema: null,
      responseSchema: null,
      headers: [],
      risk: "read",
      riskOverriddenByWill: false,
      verification: { status: "verified", verifiedAt: "2026-11-01T00:00:00.000Z" as never },
      observedCount: 4,
      updatedAt: "2026-11-01T00:00:00.000Z" as SiteEndpoint["updatedAt"],
    };
    const { updated, created } = inferEndpoints(
      "https://app.example.com",
      [existing],
      [
        sample({
          method: "GET",
          url: "https://app.example.com/v1/contacts/c_999?include=notes",
          responseBody: { id: "c_999", name: "Ada" },
        }),
      ],
    );
    expect(created).toHaveLength(0);
    expect(updated).toHaveLength(1);
    expect(updated[0]!.matchesId).toBe("ep_1");
    expect(updated[0]!.querySchema).not.toBeNull();
    expect(updated[0]!.responseSchema).not.toBeNull();
  });

  it("keeps every GET at least submit however often page loads fetched it", () => {
    const origin = "https://app.example.com";
    const pageLoad = (url: string) =>
      ({
        ...sample({ method: "GET", url, responseBody: { id: "" } }),
        navRead: true,
      }) as ReturnType<typeof sample>;
    const repeated = inferEndpoints(
      origin,
      [],
      [
        pageLoad(`${origin}/api/doit`),
        pageLoad(`${origin}/api/doit`),
        pageLoad(`${origin}/api/doit`),
      ],
    );
    expect(repeated.created[0]!.risk).toBe("submit");
  });

  it("labels a GET read only when Will marked it read", () => {
    const origin = "https://app.example.com";
    const row: SiteEndpoint = {
      id: "ep_feed" as SiteEndpoint["id"],
      origin: origin as SiteEndpoint["origin"],
      name: "example.listFeed" as SiteEndpoint["name"],
      description: "",
      method: "GET",
      pathTemplate: "/api/feed" as SiteEndpoint["pathTemplate"],
      querySchema: null,
      bodySchema: null,
      responseSchema: { type: "object" } as SiteEndpoint["responseSchema"],
      headers: [],
      risk: "submit",
      riskOverriddenByWill: false,
      verification: { status: "unverified", verifiedAt: null },
      observedCount: 1,
      updatedAt: "2026-11-01T00:00:00.000Z" as SiteEndpoint["updatedAt"],
    };
    const next = sample({ method: "GET", url: `${origin}/api/feed`, responseBody: { id: "" } });
    expect(inferEndpoints(origin, [row], [next]).updated[0]!.risk).toBe("submit");
    expect(inferEndpoints(origin, [row], [next], new Set(["ep_feed"])).updated[0]!.risk).toBe(
      "read",
    );
  });
});
