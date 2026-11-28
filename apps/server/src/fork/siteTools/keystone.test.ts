import { describe, expect, it } from "vite-plus/test";

import type { SiteEndpoint } from "@t3tools/contracts";

import { keystoneName, siteKeyFor, toEndpointDef, toSiteToolRows } from "./keystone.ts";

const ENDPOINT_NAME = /^[a-zA-Z][a-zA-Z0-9_]{0,60}$/;
const SITE_KEY = /^[a-z0-9][a-z0-9.-]{1,120}$/;
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,80}$/;
const RESPONSE_FIELD = /^[A-Za-z0-9_-]{1,80}(\.[A-Za-z0-9_-]{1,80}){0,7}$/;
const RISKS = new Set(["read", "write", "people", "money"]);
const STATUSES = new Set(["draft", "verified", "graduated", "disabled"]);

const NOW_ISO = "2026-11-17T00:00:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);

const endpoint: SiteEndpoint = {
  id: "ep_1" as SiteEndpoint["id"],
  origin: "https://app.gohighlevel.com" as SiteEndpoint["origin"],
  name: "ghl.getContact" as SiteEndpoint["name"],
  description: "GET /v2/contacts/{contactId} learned from 3 observed calls.",
  method: "GET",
  pathTemplate: "/v2/contacts/{contactId}" as SiteEndpoint["pathTemplate"],
  querySchema: {
    type: "object",
    properties: { expand: { type: "string" } },
    required: ["expand"],
  } as SiteEndpoint["querySchema"],
  bodySchema: null,
  responseSchema: {
    type: "object",
    properties: {
      contact: {
        type: "object",
        properties: { id: { type: "string" }, name: { type: "string" } },
        required: ["id"],
      },
      tags: { type: "array", items: { type: "string" } },
    },
    required: ["contact"],
  } as SiteEndpoint["responseSchema"],
  headers: [
    {
      name: "Authorization" as never,
      source: "localStorage",
      sourceKey: "ghl.token",
    },
    { name: "Cookie" as never, source: "cookie", sourceKey: null },
    { name: "Accept" as never, source: "none", sourceKey: null },
  ],
  risk: "read",
  riskOverriddenByWill: false,
  verification: { status: "verified", verifiedAt: NOW_ISO as never },
  observedCount: 3,
  updatedAt: NOW_ISO as SiteEndpoint["updatedAt"],
};

describe("keystone export", () => {
  it("matches Keystone's endpointDefShape field for field", () => {
    const def = toEndpointDef(endpoint, NOW_MS);
    expect(def.name).toMatch(ENDPOINT_NAME);
    expect(def.url).toMatch(/^https:\/\//);
    expect(def.url).toBe("https://app.gohighlevel.com/v2/contacts/{contactId}");
    expect(RISKS.has(def.risk)).toBe(true);
    expect(STATUSES.has(def.status)).toBe(true);
    for (const name of def.header_names ?? []) expect(name).toMatch(HEADER_NAME);
    for (const field of def.response_fields ?? []) expect(field).toMatch(RESPONSE_FIELD);
    // Flat args: the path placeholder plus required query keys.
    const required = (def.args_schema as { required?: string[] }).required ?? [];
    expect(required).toEqual(expect.arrayContaining(["contactId", "expand"]));
    // Names only — Authorization/Cookie appear, plain headers don't, values never do.
    expect(def.header_names).toEqual(["Authorization", "Cookie"]);
    expect(JSON.stringify(def)).not.toContain("ghl.token");
    expect(JSON.stringify(def)).not.toContain("secret");
  });

  it("maps risk classes onto Keystone's four values", () => {
    const riskOf = (risk: SiteEndpoint["risk"]) =>
      toEndpointDef({ ...endpoint, risk }, NOW_MS).risk;
    expect(riskOf("money")).toBe("money");
    expect(riskOf("people")).toBe("people");
    expect(riskOf("submit")).toBe("write");
    expect(riskOf("destructive")).toBe("write");
    expect(riskOf("navigate")).toBe("read");
  });

  it("strips [] markers so response_fields pass the Keystone regex", () => {
    const def = toEndpointDef(endpoint, NOW_MS);
    for (const field of def.response_fields ?? []) {
      expect(field).not.toContain("[");
      expect(field).toMatch(RESPONSE_FIELD);
    }
  });

  it("produces SiteToolRow-shaped rows for storage", () => {
    const [row] = toSiteToolRows([endpoint], NOW_MS);
    expect(row!.site).toMatch(SITE_KEY);
    expect(row!.site).toBe("gohighlevel.com");
    expect(JSON.parse(row!.header_names)).toEqual(["Authorization", "Cookie"]);
    expect(JSON.parse(row!.args_schema).type).toBe("object");
    expect(JSON.parse(row!.response_fields)).toContain("contact.id");
    expect(row!.connector).toBe("wheelhouse");
  });
});

describe("keystoneName / siteKeyFor", () => {
  it("converts dotted names and strips api/app/www prefixes", () => {
    expect(keystoneName("ghl.searchContacts")).toBe("ghl_searchContacts");
    expect(siteKeyFor("https://api.stripe.com")).toBe("stripe.com");
    expect(siteKeyFor("https://app.gohighlevel.com")).toBe("gohighlevel.com");
    expect(siteKeyFor("https://wheelhouse.dev")).toBe("wheelhouse.dev");
  });
});
