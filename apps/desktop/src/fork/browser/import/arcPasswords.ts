import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import { snapshotCookieDatabase } from "../../../preview/BrowserImport/CookieDatabase.ts";
import { decryptV10, isAppBoundRecord } from "./windowsV10.ts";

export interface ArcCredential {
  /** Scheme, host and port only. */
  readonly origin: string;
  readonly username: string;
  readonly password: string;
  readonly createdAt: number | null;
  readonly lastUsedAt: number | null;
  readonly timesUsed: number;
}

export interface ArcPasswordRead {
  readonly credentials: ReadonlyArray<ArcCredential>;
  /** Rows whose value this key could not open. */
  readonly undecryptable: number;
  /** Rows Arc marked "never save"; kept so the site does not prompt again. */
  readonly neverSaveOrigins: ReadonlyArray<string>;
  /** Rows with no stored value, which Chromium keeps for the username only. */
  readonly empty: number;
}

const LoginRow = Schema.Struct({
  origin_url: Schema.String,
  signon_realm: Schema.String,
  username_value: Schema.String,
  password_value: Schema.Uint8Array,
  blacklisted_by_user: Schema.Number,
  date_created_ms: Schema.Number,
  date_last_used_ms: Schema.Number,
  times_used: Schema.Number,
});
const decodeLoginRows = Schema.decodeUnknownEffect(Schema.Array(LoginRow));

/** Chromium stores times as microseconds since 1601-01-01; SQL divides to stay inside 2^53. */
const WEBKIT_EPOCH_OFFSET_MS = 11_644_473_600_000;
const fromWebkitMilliseconds = (value: number): number | null => {
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.round(value) - WEBKIT_EPOCH_OFFSET_MS;
};

/** `https://user:pass@host/path?q` becomes `https://host`; anything unparseable is dropped. */
export const credentialOrigin = (originUrl: string, signonRealm: string): string | null => {
  const candidates = [originUrl, signonRealm];
  for (const candidate of candidates) {
    if (candidate === "") continue;
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)
      ? candidate
      : `https://${candidate}`;
    try {
      const url = new URL(withScheme);
      if (url.protocol !== "https:" && url.protocol !== "http:") continue;
      if (url.hostname === "") continue;
      return url.origin;
    } catch {
      continue;
    }
  }
  return null;
};

export const readArcPasswordDatabase = Effect.fn("ArcImport.readArcPasswordDatabase")(function* (
  databasePath: string,
  key: Buffer,
) {
  const snapshotPath = yield* snapshotCookieDatabase(databasePath, "t3code-arc-login-");
  const rows = yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const tables = yield* sql`select 1 from sqlite_master where type = 'table' and name = 'logins'`;
    if (tables.length === 0) return [];
    return yield* decodeLoginRows(
      yield* sql`select origin_url, signon_realm, username_value, password_value,
            blacklisted_by_user, date_created / 1000 as date_created_ms,
            date_last_used / 1000 as date_last_used_ms, times_used from logins`,
    );
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: snapshotPath, readonly: true })));

  const credentials: Array<ArcCredential> = [];
  const neverSaveOrigins = new Set<string>();
  let undecryptable = 0;
  let empty = 0;
  for (const row of rows) {
    const origin = credentialOrigin(row.origin_url, row.signon_realm);
    if (origin === null) continue;
    if (row.blacklisted_by_user !== 0) {
      neverSaveOrigins.add(origin);
      continue;
    }
    const blob = Buffer.from(row.password_value);
    if (blob.length === 0) {
      empty += 1;
      continue;
    }
    if (isAppBoundRecord(blob)) {
      undecryptable += 1;
      continue;
    }
    const password = decryptV10(blob, key);
    if (password === null) {
      undecryptable += 1;
      continue;
    }
    if (password === "") {
      empty += 1;
      continue;
    }
    credentials.push({
      origin,
      username: row.username_value,
      password,
      createdAt: fromWebkitMilliseconds(row.date_created_ms),
      lastUsedAt: fromWebkitMilliseconds(row.date_last_used_ms),
      timesUsed: row.times_used,
    });
  }
  return {
    credentials,
    undecryptable,
    neverSaveOrigins: [...neverSaveOrigins],
    empty,
  } satisfies ArcPasswordRead;
});

/** Reads every profile's `Login Data`, deduplicating on origin and username. */
export const readArcPasswords = Effect.fn("ArcImport.readArcPasswords")(function* (input: {
  readonly profilePaths: ReadonlyArray<string>;
  readonly key: Buffer;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const credentials: Array<ArcCredential> = [];
  const neverSaveOrigins = new Set<string>();
  const seen = new Set<string>();
  let undecryptable = 0;
  let empty = 0;
  let profilesRead = 0;
  for (const profilePath of input.profilePaths) {
    const databasePath = path.join(profilePath, "Login Data");
    if (!(yield* fileSystem.exists(databasePath))) continue;
    const read = yield* readArcPasswordDatabase(databasePath, input.key).pipe(
      Effect.catch(() => Effect.void),
    );
    if (read === undefined) continue;
    profilesRead += 1;
    undecryptable += read.undecryptable;
    empty += read.empty;
    for (const origin of read.neverSaveOrigins) neverSaveOrigins.add(origin);
    for (const credential of read.credentials) {
      const key = `${credential.origin}\u0000${credential.username}`;
      if (seen.has(key)) continue;
      seen.add(key);
      credentials.push(credential);
    }
  }
  return {
    credentials,
    undecryptable,
    empty,
    profilesRead,
    neverSaveOrigins: [...neverSaveOrigins],
  };
});

export type ArcPasswordServices =
  | FileSystem.FileSystem
  | Path.Path
  | Scope.Scope
  | SqlClient.SqlClient;

/** Login count only, for the import wizard's dry run; no value is decrypted. */
export const countArcPasswords = Effect.fn("ArcImport.countArcPasswords")(function* (
  profilePaths: ReadonlyArray<string>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let total = 0;
  for (const profilePath of profilePaths) {
    const databasePath = path.join(profilePath, "Login Data");
    if (!(yield* fileSystem.exists(databasePath))) continue;
    const count = yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const tables =
        yield* sql`select 1 from sqlite_master where type = 'table' and name = 'logins'`;
      if (tables.length === 0) return 0;
      const rows = yield* sql`select count(*) as total from logins
          where blacklisted_by_user = 0 and length(password_value) > 0`;
      const first = rows[0] as { total?: unknown } | undefined;
      return typeof first?.total === "number" ? first.total : 0;
    }).pipe(
      Effect.provide(NodeSqliteClient.layer({ filename: databasePath, readonly: true })),
      Effect.orElseSucceed(() => 0),
    );
    total += count;
  }
  return total;
});
