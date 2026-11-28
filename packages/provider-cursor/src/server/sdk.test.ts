import { describe, expect, it } from "vite-plus/test";

import {
  AuthenticationError,
  ConfigurationError,
  CursorSdkError,
  InMemoryCredentialStore,
  isCursorSdkError,
  loadCursorSdk,
  loadCursorSqlite,
} from "./sdk.ts";

describe("Cursor SDK removal fail-closed stub", () => {
  it("exposes error classes without dynamically loading any external commercial package", async () => {
    const sdk = loadCursorSdk();
    const sqlite = loadCursorSqlite();
    expect(loadCursorSdk()).toBe(sdk);
    expect(loadCursorSqlite()).toBe(sqlite);

    expect(isCursorSdkError(new CursorSdkError("boom"), "CursorSdkError")).toBe(true);
    expect(isCursorSdkError(new AuthenticationError("auth"), "AuthenticationError")).toBe(true);
    expect(isCursorSdkError(new Error("plain"), "CursorSdkError")).toBe(false);

    await expect(sdk.Agent.create()).rejects.toBeInstanceOf(ConfigurationError);
    await expect(sdk.Cursor.auth.login()).rejects.toBeInstanceOf(ConfigurationError);
    await expect(sqlite.SqliteLocalAgentStore.open({ path: "/tmp/unused" })).rejects.toBeInstanceOf(
      ConfigurationError,
    );

    const store = new InMemoryCredentialStore();
    await store.save({
      version: 1,
      backendUrl: "https://api.example.com",
      apiKey: "test-key",
      createdAtMs: 0,
    });
    expect((await store.load())?.apiKey).toBe("test-key");
  });
});
