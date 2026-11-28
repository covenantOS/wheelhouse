import { describe, expect, it } from "vite-plus/test";

import { finishExchange, makeStructureLedger, onRequest, placeholderFor } from "./tapCore.ts";

const request = (
  over: Record<string, unknown> = {},
  requestOver: Record<string, unknown> = {},
) => ({
  requestId: "r1",
  type: "Fetch",
  request: {
    method: "POST",
    url: "https://app.example.com/v1/contacts/c_9?token=abc123&page=2",
    headers: { "Content-Type": "application/json", Authorization: "Bearer zzz" },
    postData: JSON.stringify({
      query: "mutation { x }",
      variables: { value: "hunter2", pin: 1234, ok: true, nested: [{ value: "s" }] },
    }),
    ...requestOver,
  },
  ...over,
});

const get = (url: string) => request({}, { method: "GET", url, postData: undefined });

const PLACEHOLDER_WORD = /^\{w-[0-9a-f]{8}\}$/;
const PLACEHOLDER_KEY = /^\{k-[0-9a-f]{8}\}$/;

const pathOf = (structural: string) =>
  new URL(structural).pathname.split("/").filter(Boolean).map(decodeURIComponent);

const queryKeysOf = (structural: string) => [...new URL(structural).searchParams.keys()];

describe("structural capture", () => {
  it("sends no path word, query key or JSON key that was not proven structural", () => {
    const ledger = makeStructureLedger();
    const pending = onRequest(request(), ledger);
    expect(pending).not.toBeNull();
    const sample = finishExchange(
      pending!,
      { contact: { id: "c_9", email: "ada@example.com", status: "won" } },
      [],
      ledger,
    );
    const text = JSON.stringify(sample);
    for (const value of [
      "abc123",
      "hunter2",
      "1234",
      "mutation",
      "ada@example.com",
      "won",
      "c_9",
      "zzz",
      "contacts",
      "token",
      "variables",
      "status",
    ])
      expect(text, value).not.toContain(value);
    const segments = pathOf(sample!.url);
    expect(segments).toHaveLength(3);
    expect(segments[0]).toMatch(PLACEHOLDER_WORD);
    expect(segments[1]).toMatch(PLACEHOLDER_WORD);
    expect(segments[2]).toBe("{id}");
    for (const key of queryKeysOf(sample!.url)) expect(key).toMatch(PLACEHOLDER_KEY);
  });

  it("never sends /users/alice's name, however often the same route repeats", () => {
    const ledger = makeStructureLedger();
    for (let round = 0; round < 6; round++) {
      const pending = onRequest(get("https://app.example.com/users/alice"), ledger);
      expect(pending!.url).not.toContain("alice");
      expect(pathOf(pending!.url)[1]).toMatch(PLACEHOLDER_WORD);
    }
  });

  it("never sends a query key like ?secretvalue=1 until it is proven", () => {
    const ledger = makeStructureLedger();
    const pending = onRequest(get("https://app.example.com/search?secretvalue=1"), ledger);
    expect(pending!.url).not.toContain("secretvalue");
    expect(queryKeysOf(pending!.url)[0]).toMatch(PLACEHOLDER_KEY);
  });

  it("collapses a JSON object keyed by emails into typed placeholders", () => {
    const ledger = makeStructureLedger();
    const pending = onRequest(get("https://app.example.com/team"), ledger);
    const sample = finishExchange(
      pending!,
      {
        "alice@example.com": { role: "owner" },
        "bob@example.org": { role: "viewer" },
        "carol@example.net": { role: "viewer" },
      },
      [],
      ledger,
    );
    const text = JSON.stringify(sample!.responseBody);
    for (const value of ["alice", "bob", "carol", "example"]) expect(text).not.toContain(value);
    expect(Object.keys(sample!.responseBody as object)).toEqual(["{email}"]);
  });

  it("never promotes a word from traffic, however many distinct requests carry it", () => {
    const ledger = makeStructureLedger();
    for (let id = 100; id < 120; id++)
      onRequest(get(`https://app.example.com/v1/contacts/${id}?page=${id}`), ledger);
    const later = onRequest(get("https://app.example.com/v1/contacts/404?page=9"), ledger);
    expect(later!.url).not.toContain("contacts");
    expect(later!.url).not.toContain("page");
    expect(pathOf(later!.url)[1]).toMatch(PLACEHOLDER_WORD);
  });

  it("sends a word as itself only once Will approved it for that origin", () => {
    const ledger = makeStructureLedger({ salt: new Uint8Array(32).fill(7) });
    ledger.configure({
      salt: new Uint8Array(32).fill(7),
      approved: {
        "https://app.example.com": { segments: ["v1", "contacts"], keys: ["page", "name"] },
      },
    });
    const pending = onRequest(get("https://app.example.com/v1/contacts/404?page=9"), ledger);
    expect(pending!.url).toBe("https://app.example.com/v1/contacts/{num}?page=");
    const body = finishExchange(pending!, { name: "Ada", email: "ada@example.com" }, [], ledger);
    const keys = Object.keys(body!.responseBody as object);
    expect(keys).toContain("name");
    expect(keys.filter((key) => key !== "name").every((key) => PLACEHOLDER_KEY.test(key))).toBe(
      true,
    );
    const other = onRequest(get("https://other.example.com/v1/contacts/404"), ledger);
    expect(other!.url).not.toContain("contacts");
  });

  it("lets the holder of the salt recompute a placeholder to check a name Will typed", () => {
    const salt = new Uint8Array(32).fill(3);
    const ledger = makeStructureLedger({ salt });
    const pending = onRequest(get("https://app.example.com/users/alice"), ledger);
    const [usersPlaceholder] = pathOf(pending!.url);
    expect(placeholderFor(salt, "https://app.example.com", "segment", "users")).toBe(
      usersPlaceholder,
    );
    expect(placeholderFor(salt, "https://app.example.com", "segment", "invoices")).not.toBe(
      usersPlaceholder,
    );
  });

  it("does not promote a word whose other segments never differ", () => {
    const ledger = makeStructureLedger();
    for (let round = 0; round < 5; round++)
      onRequest(get(`https://app.example.com/api/me?nonce=${round}`), ledger);
    const pending = onRequest(get("https://app.example.com/api/me"), ledger);
    expect(pending!.url).not.toContain("/me");
  });

  it("never promotes a word that is not an identifier, however often it repeats", () => {
    const ledger = makeStructureLedger();
    for (const tail of ["a", "b", "c", "d"])
      onRequest(get(`https://app.example.com/u/ada%40example.com/${tail}1`), ledger);
    const pending = onRequest(get("https://app.example.com/u/ada%40example.com/x1"), ledger);
    expect(pathOf(pending!.url)[1]).toBe("{email}");
  });

  it("never keeps the value after a sensitive route word", () => {
    const ledger = makeStructureLedger();
    for (const tail of ["a", "b", "c", "d"])
      onRequest(get(`https://app.example.com/reset/hunter/confirm${tail}`), ledger);
    const pending = onRequest(get("https://app.example.com/reset/hunter/confirm"), ledger);
    expect(pending!.url).not.toContain("hunter");
  });

  it("keys the word placeholders with the configured salt", () => {
    const one = onRequest(get("https://app.example.com/users/alice"), makeStructureLedger());
    const two = onRequest(get("https://app.example.com/users/alice"), makeStructureLedger());
    expect(one!.url).not.toBe(two!.url);
  });

  it("excludes WebSocket traffic and non-JSON bodies", () => {
    expect(onRequest(request({ type: "WebSocket" }))).toBeNull();
    expect(onRequest(request({ type: "EventSource" }))).toBeNull();
    expect(onRequest(request({ type: undefined }))).toBeNull();
    expect(
      onRequest(
        request(
          {},
          {
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            postData: "password=hunter2",
          },
        ),
      ),
    ).toBeNull();
    expect(onRequest(request({}, { postData: undefined, hasPostData: true }))).toBeNull();
    expect(
      onRequest(request({}, { headers: { "Content-Type": "text/plain" }, postData: '{"a":1}' })),
    ).toBeNull();
  });

  it("refuses URLs whose path decodes to a separator", () => {
    expect(onRequest(get("https://app.example.com/%2F%2Fevil.example"))).toBeNull();
  });
});
