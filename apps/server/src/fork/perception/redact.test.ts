import { expect, it } from "@effect/vitest";

import type { PageMap, SpaceReadResult } from "@t3tools/contracts";

import { redactPageMap, redactSpaceRead } from "./redact.ts";

const map = (fields: Record<string, string>): PageMap =>
  ({
    url: "https://app.example.com/account",
    pathTemplate: "/account",
    structureHash: "a".repeat(64),
    kind: "detail",
    title: "Account",
    entities: [{ type: "Account", name: "Acme", source: "dom", fields }],
    tables: [],
    forms: [],
    actions: [],
    pagination: null,
    signedIn: true,
    siteTools: [],
    manualExcerpt: null,
    tokenEstimate: 120,
    builtAt: "2026-11-17T12:00:00.000Z",
  }) as PageMap;

it("redacts a key the page printed in an entity field", () => {
  const redacted = redactPageMap(map({ apiKey: "sk-proj-abcdefghijklmnopqrstuvwxyz012345" }));
  expect(redacted.entities[0]?.fields["apiKey"]).not.toContain(
    "sk-proj-abcdefghijklmnopqrstuvwxyz012345",
  );
  expect(redacted.url).toBe("https://app.example.com/account");
});

it("redacts a bearer token and a card in space_read results", () => {
  const result: SpaceReadResult = {
    awake: [
      {
        tabId: "tab-1" as SpaceReadResult["awake"][number]["tabId"],
        map: map({
          note: "Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345",
          card: "4111 1111 1111 1111",
        }),
      },
    ],
    sleeping: [{ title: "Billing", origin: null }],
    merged: [{ card: "4111 1111 1111 1111" }],
  };
  const redacted = redactSpaceRead(result);
  expect(redacted.awake[0]?.map.entities[0]?.fields["note"]).not.toContain(
    "abcdefghijklmnopqrstuvwxyz012345",
  );
  expect(redacted.awake[0]?.map.entities[0]?.fields["card"]).toBe("[card ending 1111]");
  expect(redacted.merged[0]?.["card"]).toBe("[card ending 1111]");
  expect(redacted.sleeping).toEqual(result.sleeping);
});
