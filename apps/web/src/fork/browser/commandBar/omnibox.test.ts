import { describe, expect, it } from "vite-plus/test";

import { routeOmniboxInput, searchUrlFor } from "./omnibox";

describe("omnibox routing", () => {
  it("sends plain text to a Google search", () => {
    expect(routeOmniboxInput("hi", "google")).toEqual({
      kind: "search",
      query: "hi",
      url: "https://www.google.com/search?q=hi",
    });
    expect(routeOmniboxInput("best pizza near me", "google")).toMatchObject({
      kind: "search",
      url: "https://www.google.com/search?q=best%20pizza%20near%20me",
    });
  });

  it("opens domains, hosts with ports and full URLs directly", () => {
    expect(routeOmniboxInput("github.com", "google")).toEqual({
      kind: "navigate",
      url: "https://github.com",
    });
    expect(routeOmniboxInput("  docs.github.com/en?x=1 ", "google")).toEqual({
      kind: "navigate",
      url: "https://docs.github.com/en?x=1",
    });
    expect(routeOmniboxInput("https://example.org/a b", "google")).toMatchObject({
      kind: "search",
    });
    expect(routeOmniboxInput("http://example.org/a", "google")).toEqual({
      kind: "navigate",
      url: "http://example.org/a",
    });
    expect(routeOmniboxInput("localhost:3000/app", "google")).toEqual({
      kind: "navigate",
      url: "http://localhost:3000/app",
    });
    expect(routeOmniboxInput("192.168.1.10:8080", "google")).toEqual({
      kind: "navigate",
      url: "http://192.168.1.10:8080",
    });
  });

  it("never treats a sentence or a dangerous scheme as an address", () => {
    expect(routeOmniboxInput("what is github.com", "google").kind).toBe("search");
    expect(routeOmniboxInput("javascript:alert(1)", "google").kind).toBe("search");
    expect(routeOmniboxInput("hello.", "google").kind).toBe("search");
  });

  it("routes to the agent only with a / or ? prefix", () => {
    expect(routeOmniboxInput("?summarize this page", "google")).toEqual({
      kind: "agent",
      text: "summarize this page",
    });
    expect(routeOmniboxInput("/ find my invoices", "google")).toEqual({
      kind: "agent",
      text: "find my invoices",
    });
    expect(routeOmniboxInput("?", "google")).toEqual({ kind: "none" });
    expect(routeOmniboxInput("   ", "google")).toEqual({ kind: "none" });
  });

  it("honors the chosen engine", () => {
    expect(searchUrlFor("bing", "a b")).toBe("https://www.bing.com/search?q=a%20b");
    expect(searchUrlFor("duckduckgo", "a")).toBe("https://duckduckgo.com/?q=a");
    expect(searchUrlFor("kagi", "a")).toBe("https://kagi.com/search?q=a");
    expect(routeOmniboxInput("hi", "duckduckgo")).toMatchObject({
      url: "https://duckduckgo.com/?q=hi",
    });
  });
});
