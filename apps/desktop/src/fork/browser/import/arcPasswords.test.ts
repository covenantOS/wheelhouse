// @effect-diagnostics nodeBuiltinImport:off - Builds a throwaway Login Data database with
// Chromium's own schema; no real Arc data is read.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { credentialOrigin, readArcPasswordDatabase } from "./arcPasswords.ts";
import { encryptV10 } from "./windowsV10.ts";

const key = NodeCrypto.createHash("sha256").update("arc password test key").digest();
const nonce = NodeCrypto.createHash("sha256")
  .update("arc password test nonce")
  .digest()
  .subarray(0, 12);

const directories: Array<string> = [];

const loginDatabase = (rows: ReadonlyArray<Record<string, unknown>>): string => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "arc-login-test-"));
  directories.push(directory);
  const file = NodePath.join(directory, "Login Data");
  const database = new NodeSqlite.DatabaseSync(file);
  database.exec(`create table logins (
    origin_url varchar not null,
    action_url varchar,
    username_element varchar,
    username_value varchar,
    password_element varchar,
    password_value blob,
    submit_element varchar,
    signon_realm varchar,
    date_created integer not null,
    blacklisted_by_user integer not null,
    scheme integer not null,
    password_type integer,
    times_used integer,
    date_last_used integer
  )`);
  const insert = database.prepare(
    `insert into logins (origin_url, username_value, password_value, signon_realm,
      date_created, blacklisted_by_user, scheme, times_used, date_last_used)
     values (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
  );
  for (const row of rows) {
    insert.run(
      row["origin_url"] as string,
      row["username_value"] as string,
      row["password_value"] as Uint8Array,
      row["signon_realm"] as string,
      row["date_created"] as number,
      row["blacklisted_by_user"] as number,
      row["times_used"] as number,
      row["date_last_used"] as number,
    );
  }
  database.close();
  return file;
};

const cleanup = () => {
  for (const directory of directories.splice(0))
    NodeFS.rmSync(directory, { recursive: true, force: true });
};

describe("credentialOrigin", () => {
  it("reduces a login URL to scheme, host and port", () => {
    expect(credentialOrigin("https://user:pass@mail.example/inbox?q=1", "")).toBe(
      "https://mail.example",
    );
    expect(credentialOrigin("http://localhost:3000/login", "")).toBe("http://localhost:3000");
  });

  it("falls back to the signon realm and drops non-web schemes", () => {
    expect(credentialOrigin("", "https://app.example")).toBe("https://app.example");
    expect(credentialOrigin("", "app.example")).toBe("https://app.example");
    expect(credentialOrigin("android://abc@com.example/", "")).toBeNull();
    expect(credentialOrigin("", "")).toBeNull();
  });
});

describe("readArcPasswordDatabase", () => {
  it.effect("decrypts v10 rows and skips empty, blacklisted and app-bound rows", () =>
    Effect.gen(function* () {
      const file = loginDatabase([
        {
          origin_url: "https://mail.example/login",
          username_value: "will@example.com",
          password_value: encryptV10("first password", key, nonce),
          signon_realm: "https://mail.example",
          date_created: 13_300_000_000_000_000,
          blacklisted_by_user: 0,
          times_used: 4,
          date_last_used: 13_300_000_100_000_000,
        },
        {
          origin_url: "https://bank.example/",
          username_value: "will",
          password_value: encryptV10("second password", key, nonce),
          signon_realm: "https://bank.example",
          date_created: 13_300_000_000_000_000,
          blacklisted_by_user: 0,
          times_used: 0,
          date_last_used: 0,
        },
        {
          origin_url: "https://never.example/",
          username_value: "",
          password_value: new Uint8Array(),
          signon_realm: "https://never.example",
          date_created: 13_300_000_000_000_000,
          blacklisted_by_user: 1,
          times_used: 0,
          date_last_used: 0,
        },
        {
          origin_url: "https://empty.example/",
          username_value: "will",
          password_value: new Uint8Array(),
          signon_realm: "https://empty.example",
          date_created: 13_300_000_000_000_000,
          blacklisted_by_user: 0,
          times_used: 0,
          date_last_used: 0,
        },
        {
          origin_url: "https://appbound.example/",
          username_value: "will",
          password_value: Buffer.from("v20app-bound-record", "latin1"),
          signon_realm: "https://appbound.example",
          date_created: 13_300_000_000_000_000,
          blacklisted_by_user: 0,
          times_used: 0,
          date_last_used: 0,
        },
      ]);

      const read = yield* readArcPasswordDatabase(file, key);

      expect(read.credentials.map((credential) => credential.origin)).toEqual([
        "https://mail.example",
        "https://bank.example",
      ]);
      expect(read.credentials[0]?.password).toBe("first password");
      expect(read.credentials[0]?.username).toBe("will@example.com");
      expect(read.credentials[0]?.timesUsed).toBe(4);
      expect(read.credentials[0]?.createdAt).toBe(1_655_526_400_000);
      expect(read.credentials[1]?.lastUsedAt).toBeNull();
      expect(read.neverSaveOrigins).toEqual(["https://never.example"]);
      expect(read.empty).toBe(1);
      expect(read.undecryptable).toBe(1);
      cleanup();
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("reports every row as undecryptable when the key is wrong", () =>
    Effect.gen(function* () {
      const file = loginDatabase([
        {
          origin_url: "https://mail.example/",
          username_value: "will",
          password_value: encryptV10("secret", key, nonce),
          signon_realm: "https://mail.example",
          date_created: 13_300_000_000_000_000,
          blacklisted_by_user: 0,
          times_used: 0,
          date_last_used: 0,
        },
      ]);
      const wrong = NodeCrypto.createHash("sha256").update("wrong key").digest();
      const read = yield* readArcPasswordDatabase(file, wrong);
      expect(read.credentials).toEqual([]);
      expect(read.undecryptable).toBe(1);
      cleanup();
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
