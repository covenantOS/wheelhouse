import { describe, expect, it } from "vite-plus/test";

import { suggestionQuerySensitive } from "./suggestionGuard.ts";

describe("search suggestions skip sensitive typed text", () => {
  it.each([
    "https://internal.example/reset?token=abc123",
    "http://192.168.1.20:8080/admin",
    "http://localhost:3000/login",
    "http://user:hunter2@intranet/ops",
    "intranet.corp/wiki/page",
    "wiki.internal",
    "10.0.0.5",
    "192.168.0.1/admin",
    "[::1]:8080",
    "service:9200",
    "file:///etc/passwd",
    "chrome://settings",
    "javascript:alert(1)",
    "www.example.com",
    "github.com",
    "docs.example.com/reset",
    "why does https://payroll.corp/run fail",
    "reset link //accounts.example.com/x",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N",
    "sk-live-abcdefghijklmnopqrstuvwx",
    "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
    "xoxb-123456789012-abcdefghij",
    "AKIAIOSFODNN7EXAMPLE",
    "password: hunter2hunter2",
    "token=abc123def456",
    "Authorization: Bearer abcdefghijklmnop",
    "4242 4242 4242 4242",
    "123-45-6789",
    "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
    "aGVsbG8gd29ybGQgdGhpcyBpcyBhIHNlY3JldCB2YWx1ZQ",
    "-----BEGIN RSA PRIVATE KEY-----",
  ])("skips %j", (query) => {
    expect(suggestionQuerySensitive(query)).toBe(true);
  });

  it.each([
    "hi",
    "best pizza near me",
    "how to center a div",
    "weather in paris",
    "what is the speed of light",
    "node js tutorial",
    "react vs vue 2026",
    "mac os sonoma release date",
    "tay swift tickets",
    "c++ pointers",
    "why is the sky blue?",
    "e.g. things",
    "2026 tax brackets",
    "iphone 17 pro max price",
    "sneaker release 4/20",
  ])("lets %j through", (query) => {
    expect(suggestionQuerySensitive(query)).toBe(false);
  });
});
