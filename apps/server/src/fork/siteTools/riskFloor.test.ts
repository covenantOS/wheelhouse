import { describe, expect, it } from "vite-plus/test";

import type { SiteEndpoint } from "@t3tools/contracts";

import { riskFor } from "./inference.ts";
import {
  endpointRiskFloor,
  graphqlOperationOf,
  overriddenRisk,
  siteCallRisk,
} from "./riskFloor.ts";

const endpoint = (over: Partial<SiteEndpoint>): SiteEndpoint => ({
  id: "ep_1" as SiteEndpoint["id"],
  origin: "https://app.example.com" as SiteEndpoint["origin"],
  name: "example.thing" as SiteEndpoint["name"],
  description: "",
  method: "GET",
  pathTemplate: "/v1/contacts" as SiteEndpoint["pathTemplate"],
  querySchema: null,
  bodySchema: null,
  responseSchema: { type: "object" } as SiteEndpoint["responseSchema"],
  headers: [],
  risk: "read",
  riskOverriddenByWill: false,
  verification: { status: "unverified", verifiedAt: null },
  observedCount: 1,
  updatedAt: "2026-11-01T00:00:00.000Z" as SiteEndpoint["updatedAt"],
  ...over,
});

const graphqlGet = endpoint({
  pathTemplate: "/graphql" as SiteEndpoint["pathTemplate"],
  querySchema: {
    type: "object",
    properties: { query: { type: "string" }, variables: { type: "string" } },
  } as SiteEndpoint["querySchema"],
});

describe("graphqlOperationOf", () => {
  it("reads the operation type, ignoring strings and comments", () => {
    expect(graphqlOperationOf("{ contacts { id } }")).toBe("query");
    expect(graphqlOperationOf("query Q($id: ID!) { contact(id: $id) { id } }")).toBe("query");
    expect(graphqlOperationOf("mutation { deleteContact(id: 1) { id } }")).toBe("mutation");
    expect(graphqlOperationOf('# mutation\nquery { search(q: "mutation") { id } }')).toBe("query");
    expect(graphqlOperationOf("query A { a } mutation B { b }")).toBe("mutation");
    expect(graphqlOperationOf("subscription { messages { id } }")).toBe("subscription");
    expect(graphqlOperationOf("not graphql")).toBeNull();
  });
});

describe("risk floors", () => {
  it("parses a GraphQL mutation sent over GET", () => {
    expect(siteCallRisk(graphqlGet, { query: "mutation { deleteContact(id: 1) { id } }" })).toBe(
      "destructive",
    );
    expect(siteCallRisk(graphqlGet, { query: "mutation { renameTag(id: 1) { id } }" })).toBe(
      "submit",
    );
    expect(siteCallRisk(graphqlGet, { query: "{ contacts { id } }" }, true)).toBe("read");
    expect(siteCallRisk(graphqlGet, { query: "{ contacts { id } }" })).toBe("submit");
  });

  it("treats a GraphQL call with no readable operation as a write", () => {
    expect(siteCallRisk(graphqlGet, { extensions: '{"persistedQuery":{}}' })).toBe("submit");
  });

  it("never classes a write method as read", () => {
    for (const method of ["POST", "PUT", "PATCH"] as const) {
      expect(riskFor(method, "/v1/search", false)).toBe("submit");
      expect(siteCallRisk(endpoint({ method, risk: "read" }), {})).toBe("submit");
    }
    expect(siteCallRisk(endpoint({ method: "DELETE", risk: "read" }), {})).toBe("destructive");
  });

  it("treats an unknown GET such as /api/doit as at least submit until it is verified", () => {
    const doit = endpoint({ pathTemplate: "/api/doit" as SiteEndpoint["pathTemplate"] });
    expect(riskFor("GET", "/api/doit", false)).toBe("submit");
    expect(endpointRiskFloor(doit)).toBe("submit");
    expect(siteCallRisk({ ...doit, risk: "read" }, {})).toBe("submit");
    expect(endpointRiskFloor(doit, true)).toBe("read");
    expect(siteCallRisk({ ...doit, risk: "read" }, {}, true)).toBe("read");
  });

  it("treats GET endpoints that act, or return nothing readable, conservatively", () => {
    expect(riskFor("GET", "/v1/contacts", false, true)).toBe("read");
    expect(riskFor("GET", "/v1/users/{userId}", false, true)).toBe("read");
    expect(riskFor("GET", "/api/logout", false, true)).not.toBe("read");
    expect(riskFor("GET", "/v1/contacts/{contactId}/delete", false, true)).toBe("destructive");
    expect(riskFor("GET", "/api/sendInvoice", false, true)).toBe("money");
    expect(endpointRiskFloor(endpoint({ responseSchema: null }), true)).toBe("submit");
  });

  it("an override can raise the risk but never lower it below the floor", () => {
    expect(overriddenRisk(endpoint({ method: "POST" }), "read")).toBe("submit");
    expect(overriddenRisk(endpoint({ method: "DELETE" }), "input")).toBe("destructive");
    expect(overriddenRisk(endpoint({}), "money")).toBe("money");
    expect(overriddenRisk(endpoint({}), "read")).toBe("read");
    expect(
      overriddenRisk(
        endpoint({ pathTemplate: "/api/logout" as SiteEndpoint["pathTemplate"] }),
        "read",
      ),
    ).not.toBe("read");
    expect(
      siteCallRisk(endpoint({ method: "POST", risk: "read", riskOverriddenByWill: true }), {}),
    ).toBe("submit");
  });
});
