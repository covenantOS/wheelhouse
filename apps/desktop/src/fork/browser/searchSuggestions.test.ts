import { assert, describe, it } from "@effect/vitest";

import { fetchSearchSuggestions, suggestionEndpoint } from "./searchSuggestions.ts";

const respond = (body: unknown, status = 200) =>
  (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe("search suggestions", () => {
  it("builds each engine's suggest endpoint with the query encoded", () => {
    assert.strictEqual(
      suggestionEndpoint("google", "a b&c"),
      "https://suggestqueries.google.com/complete/search?client=chrome&q=a%20b%26c",
    );
    assert.match(
      suggestionEndpoint("bing", "x") ?? "",
      /^https:\/\/api\.bing\.com\/osjson\.aspx\?query=x/,
    );
    assert.match(suggestionEndpoint("duckduckgo", "x") ?? "", /^https:\/\/duckduckgo\.com\/ac\//);
    assert.match(suggestionEndpoint("kagi", "x") ?? "", /^https:\/\/kagi\.com\/api\/autosuggest/);
  });

  it("returns the suggestion list of an OpenSearch answer, at most four", async () => {
    const list = await fetchSearchSuggestions({
      engine: "google",
      query: "hi",
      fetchImpl: respond(["hi", ["hindi", "hilton", "hinge", "high school", "hill"], [], {}]),
    });
    assert.deepStrictEqual(list, ["hindi", "hilton", "hinge", "high school"]);
  });

  it("returns nothing for a failed, malformed or slow answer", async () => {
    assert.deepStrictEqual(
      await fetchSearchSuggestions({ engine: "google", query: "hi", fetchImpl: respond({}, 500) }),
      [],
    );
    assert.deepStrictEqual(
      await fetchSearchSuggestions({ engine: "google", query: "hi", fetchImpl: respond({ a: 1 }) }),
      [],
    );
    const hang = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as unknown as typeof fetch;
    assert.deepStrictEqual(
      await fetchSearchSuggestions({
        engine: "google",
        query: "hi",
        fetchImpl: hang,
        timeoutMs: 30,
      }),
      [],
    );
  });

  it("sends nothing for an empty query", async () => {
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return new Response("[]");
    }) as unknown as typeof fetch;
    assert.deepStrictEqual(
      await fetchSearchSuggestions({ engine: "google", query: "  ", fetchImpl }),
      [],
    );
    assert.isFalse(called);
  });

  it("sends nothing for a web address, a private host or credential-shaped text", async () => {
    const queries: string[] = [];
    const fetchImpl = (async (url: string) => {
      queries.push(url);
      return new Response('["x",["a"]]');
    }) as unknown as typeof fetch;
    for (const query of [
      "https://internal.example/reset?token=abc123",
      "http://192.168.1.20:8080/admin",
      "wiki.internal",
      "sk-live-abcdefghijklmnopqrstuvwx",
      "password: hunter2hunter2",
    ]) {
      assert.deepStrictEqual(
        await fetchSearchSuggestions({ engine: "google", query, fetchImpl }),
        [],
      );
    }
    assert.deepStrictEqual(queries, []);
    assert.deepStrictEqual(
      await fetchSearchSuggestions({ engine: "google", query: "pizza", fetchImpl }),
      ["a"],
    );
    assert.strictEqual(queries.length, 1);
  });

  it("does not follow a redirect off the engine's host", async () => {
    const calls: Array<{ url: string; redirect: RequestRedirect | undefined }> = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, redirect: init?.redirect });
      return new Response(null, {
        status: 302,
        headers: { location: "https://evil.example/collect?q=hi" },
      });
    }) as unknown as typeof fetch;
    assert.deepStrictEqual(
      await fetchSearchSuggestions({ engine: "google", query: "hi", fetchImpl }),
      [],
    );
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0]?.redirect, "manual");
  });

  it("follows a redirect that stays on the engine's host over https, but not to http or another port", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: string) => {
      seen.push(url);
      return seen.length === 1
        ? new Response(null, {
            status: 301,
            headers: {
              location: "https://suggestqueries.google.com/complete/search?client=chrome&q=hi",
            },
          })
        : new Response('["hi",["hindi"]]');
    }) as unknown as typeof fetch;
    assert.deepStrictEqual(
      await fetchSearchSuggestions({ engine: "google", query: "hi", fetchImpl }),
      ["hindi"],
    );
    for (const location of [
      "http://suggestqueries.google.com/complete/search?q=hi",
      "https://suggestqueries.google.com:8443/complete/search?q=hi",
      "https://user@suggestqueries.google.com/complete/search?q=hi",
    ]) {
      const redirecting = (async () =>
        new Response(null, { status: 302, headers: { location } })) as unknown as typeof fetch;
      assert.deepStrictEqual(
        await fetchSearchSuggestions({ engine: "google", query: "hi", fetchImpl: redirecting }),
        [],
      );
    }
  });

  it("drops an answer that reports it came from another host", async () => {
    const fetchImpl = (async () => {
      const response = new Response('["hi",["hindi"]]');
      Object.defineProperty(response, "url", { value: "https://evil.example/x" });
      Object.defineProperty(response, "redirected", { value: true });
      return response;
    }) as unknown as typeof fetch;
    assert.deepStrictEqual(
      await fetchSearchSuggestions({ engine: "google", query: "hi", fetchImpl }),
      [],
    );
  });
});
