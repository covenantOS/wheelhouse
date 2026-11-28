import { describe, expect, it } from "vite-plus/test";

import { seedsFromBitwardenCsv, seedsFromBitwardenJson } from "./bitwardenTotp.ts";
import { makeSeedVault } from "./SeedVault.ts";

const SEED = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

const memory = () => {
  const state: { file: string | null } = { file: null };
  return {
    state,
    io: {
      read: async () => state.file,
      write: async (text: string) => {
        state.file = text;
      },
      encrypt: async (text: string) =>
        Buffer.from(text.split("").toReversed().join("")).toString("base64"),
      decrypt: async (blob: string) =>
        Buffer.from(blob, "base64").toString().split("").toReversed().join(""),
    },
  };
};

describe("SeedVault", () => {
  it("keeps seeds encrypted at rest and lists usernames only", async () => {
    const { io, state } = memory();
    const vault = makeSeedVault(io);
    expect(await vault.put("https://app.acme.test", "will@acme.test", SEED)).toBe(true);
    expect(await vault.put("https://app.acme.test", "bad", "not a seed!!")).toBe(false);
    expect(state.file).not.toContain(SEED);
    expect(await vault.usernames("https://app.acme.test")).toEqual(["will@acme.test"]);
    expect(await vault.usernames("https://other.test")).toEqual([]);
    expect((await vault.get("https://app.acme.test", "will@acme.test"))?.secret).toBe(SEED);
    expect((await vault.get("https://app.acme.test", null))?.secret).toBe(SEED);
    expect(await vault.get("https://app.acme.test", "someone-else")).toBeNull();
    await vault.remove("https://app.acme.test", "will@acme.test");
    expect(await vault.get("https://app.acme.test", null)).toBeNull();
  });

  it("survives concurrent puts without losing entries", async () => {
    const { io } = memory();
    const vault = makeSeedVault(io);
    await Promise.all([
      vault.put("https://a.test", "u1", SEED),
      vault.put("https://b.test", "u2", SEED),
      vault.put("https://c.test", "u3", SEED),
    ]);
    expect(await vault.usernames("https://a.test")).toEqual(["u1"]);
    expect(await vault.usernames("https://b.test")).toEqual(["u2"]);
    expect(await vault.usernames("https://c.test")).toEqual(["u3"]);
  });
});

describe("Bitwarden TOTP import", () => {
  it("reads login_totp from a CSV export", () => {
    const csv = [
      "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp",
      `,0,login,Acme,,,0,https://app.acme.test/login,will@acme.test,pw1,${SEED}`,
      `,0,login,NoTotp,,,0,https://x.test,u,pw2,`,
      `,0,login,Url,,,0,example.org,me,pw3,otpauth://totp/Example:me?secret=${SEED}&digits=8`,
    ].join("\n");
    const seeds = seedsFromBitwardenCsv(csv);
    expect(seeds.map((entry) => [entry.origin, entry.username, entry.seed.digits])).toEqual([
      ["https://app.acme.test", "will@acme.test", 6],
      ["https://example.org", "me", 8],
    ]);
  });

  it("reads login.totp from a JSON export", () => {
    const json = JSON.stringify({
      items: [
        { login: { username: "will", totp: SEED, uris: [{ uri: "https://crm.test/x" }] } },
        { login: { username: "n" } },
      ],
    });
    expect(seedsFromBitwardenJson(json).map((entry) => [entry.origin, entry.username])).toEqual([
      ["https://crm.test", "will"],
    ]);
  });
});
