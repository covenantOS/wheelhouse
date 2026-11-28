/**
 * `siteTools.sqlite` (`<stateDir>/slp-browser/`): taught origins and the learned endpoint
 * rows. JSON columns hold redacted structures only — the schema below has no column that could
 * hold a header value or cookie.
 */
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { SitePageControls, type CapturedHeader, type SiteEndpoint } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { openAreaSql, type AreaMigration } from "../areaDatabase.ts";
import { DisclosureField } from "./outputPolicy.ts";

const PageControlsJson = Schema.fromJsonString(SitePageControls);
const decodePageControls = Schema.decodeUnknownOption(PageControlsJson);
const encodePageControls = Schema.encodeEffect(PageControlsJson);
const FieldsJson = Schema.fromJsonString(Schema.Array(DisclosureField));
const decodeFields = Schema.decodeUnknownOption(FieldsJson);
const encodeFields = Schema.encodeEffect(FieldsJson);

const MIGRATIONS: ReadonlyArray<AreaMigration> = [
  {
    version: 1,
    sql: `
      CREATE TABLE taught_origins (
        origin TEXT PRIMARY KEY,
        taught_at TEXT NOT NULL
      );
      CREATE TABLE site_endpoints (
        id TEXT PRIMARY KEY,
        origin TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        method TEXT NOT NULL,
        path_template TEXT NOT NULL,
        query_schema TEXT,
        body_schema TEXT,
        response_schema TEXT,
        headers TEXT NOT NULL,
        risk TEXT NOT NULL,
        risk_overridden INTEGER NOT NULL DEFAULT 0,
        verification_status TEXT NOT NULL,
        verified_at TEXT,
        observed_count INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX site_endpoints_origin ON site_endpoints(origin);
    `,
  },
  {
    version: 2,
    sql: `
      CREATE TABLE endpoint_read_evidence (
        endpoint_id TEXT PRIMARY KEY,
        nav_reads INTEGER NOT NULL DEFAULT 0,
        marked_read INTEGER NOT NULL DEFAULT 0
      );
    `,
  },
  {
    version: 3,
    sql: `
      CREATE TABLE endpoint_read_marks (
        endpoint_id TEXT PRIMARY KEY,
        marked_at TEXT NOT NULL
      );
      INSERT INTO endpoint_read_marks (endpoint_id, marked_at)
        SELECT endpoint_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        FROM endpoint_read_evidence WHERE marked_read = 1;
      DROP TABLE endpoint_read_evidence;
    `,
  },
  {
    version: 4,
    sql: `
      CREATE TABLE tap_salt (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        salt TEXT NOT NULL
      );
      CREATE TABLE structural_words (
        origin TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('segment', 'key')),
        word TEXT NOT NULL,
        approved_at TEXT NOT NULL,
        PRIMARY KEY (origin, kind, word)
      );
    `,
  },
  {
    version: 5,
    sql: `
      CREATE TABLE endpoint_disclosure (
        endpoint_id TEXT PRIMARY KEY,
        fields TEXT NOT NULL,
        approved_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 6,
    sql: `
      CREATE TABLE site_page_controls (
        origin TEXT PRIMARY KEY,
        controls TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
];

export type StructuralWordKind = "segment" | "key";

export type ApprovedWordsByOrigin = Record<string, { segments: string[]; keys: string[] }>;

interface EndpointRow {
  readonly id: string;
  readonly origin: string;
  readonly name: string;
  readonly description: string;
  readonly method: string;
  readonly path_template: string;
  readonly query_schema: string | null;
  readonly body_schema: string | null;
  readonly response_schema: string | null;
  readonly headers: string;
  readonly risk: string;
  readonly risk_overridden: number;
  readonly verification_status: string;
  readonly verified_at: string | null;
  readonly observed_count: number;
  readonly updated_at: string;
}

const rowToEndpoint = (row: EndpointRow): SiteEndpoint => ({
  id: row.id as SiteEndpoint["id"],
  origin: row.origin as SiteEndpoint["origin"],
  name: row.name as SiteEndpoint["name"],
  description: row.description,
  method: row.method as SiteEndpoint["method"],
  pathTemplate: row.path_template as SiteEndpoint["pathTemplate"],
  querySchema:
    row.query_schema === null
      ? null
      : (JSON.parse(row.query_schema) as SiteEndpoint["querySchema"] & object),
  bodySchema:
    row.body_schema === null
      ? null
      : (JSON.parse(row.body_schema) as SiteEndpoint["bodySchema"] & object),
  responseSchema:
    row.response_schema === null
      ? null
      : (JSON.parse(row.response_schema) as SiteEndpoint["responseSchema"] & object),
  headers: JSON.parse(row.headers) as CapturedHeader[],
  risk: row.risk as SiteEndpoint["risk"],
  riskOverriddenByWill: row.risk_overridden === 1,
  verification: {
    status: row.verification_status as SiteEndpoint["verification"]["status"],
    verifiedAt: row.verified_at as SiteEndpoint["verification"]["verifiedAt"],
  },
  observedCount: row.observed_count as SiteEndpoint["observedCount"],
  updatedAt: row.updated_at as SiteEndpoint["updatedAt"],
});

const endpointToValues = (endpoint: SiteEndpoint) => ({
  id: endpoint.id,
  origin: endpoint.origin,
  name: endpoint.name,
  description: endpoint.description,
  method: endpoint.method,
  path_template: endpoint.pathTemplate,
  query_schema: endpoint.querySchema === null ? null : JSON.stringify(endpoint.querySchema),
  body_schema: endpoint.bodySchema === null ? null : JSON.stringify(endpoint.bodySchema),
  response_schema:
    endpoint.responseSchema === null ? null : JSON.stringify(endpoint.responseSchema),
  headers: JSON.stringify(endpoint.headers),
  risk: endpoint.risk,
  risk_overridden: endpoint.riskOverriddenByWill ? 1 : 0,
  verification_status: endpoint.verification.status,
  verified_at: endpoint.verification.verifiedAt,
  observed_count: endpoint.observedCount,
  updated_at: endpoint.updatedAt,
});

/** Opens the lane database (scoped); the in-memory filename keeps tests off disk. */
export const openSiteToolsStore = Effect.fn("siteTools.openStore")(function* (filename: string) {
  const sql = yield* openAreaSql(filename, MIGRATIONS, "siteTools");

  const taughtOrigins = Effect.fn("siteTools.taughtOrigins")(function* () {
    const rows = yield* sql<{ origin: string }>`SELECT origin FROM taught_origins`;
    return new Set(rows.map((row) => row.origin));
  });

  const setTaught = Effect.fn("siteTools.setTaught")(function* (origin: string, taughtAt: string) {
    yield* sql`INSERT INTO taught_origins (origin, taught_at) VALUES (${origin}, ${taughtAt})
      ON CONFLICT(origin) DO NOTHING`;
  });

  const setUntaught = Effect.fn("siteTools.setUntaught")(function* (origin: string) {
    yield* sql`DELETE FROM taught_origins WHERE origin = ${origin}`;
  });

  const listEndpoints = Effect.fn("siteTools.listEndpoints")(function* (
    origin: string | undefined,
  ) {
    const rows =
      origin === undefined
        ? yield* sql<EndpointRow>`SELECT * FROM site_endpoints ORDER BY origin, name`
        : yield* sql<EndpointRow>`SELECT * FROM site_endpoints WHERE origin = ${origin} ORDER BY name`;
    return rows.map(rowToEndpoint);
  });

  const saveEndpoint = Effect.fn("siteTools.saveEndpoint")(function* (endpoint: SiteEndpoint) {
    const row = endpointToValues(endpoint);
    yield* sql`
      INSERT INTO site_endpoints (id, origin, name, description, method, path_template,
        query_schema, body_schema, response_schema, headers, risk, risk_overridden,
        verification_status, verified_at, observed_count, updated_at)
      VALUES (${row.id}, ${row.origin}, ${row.name}, ${row.description}, ${row.method},
        ${row.path_template}, ${row.query_schema}, ${row.body_schema}, ${row.response_schema},
        ${row.headers}, ${row.risk}, ${row.risk_overridden}, ${row.verification_status},
        ${row.verified_at}, ${row.observed_count}, ${row.updated_at})
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        description = excluded.description,
        path_template = excluded.path_template,
        query_schema = excluded.query_schema,
        body_schema = excluded.body_schema,
        response_schema = excluded.response_schema,
        headers = excluded.headers,
        risk = excluded.risk,
        risk_overridden = excluded.risk_overridden,
        verification_status = excluded.verification_status,
        verified_at = excluded.verified_at,
        observed_count = excluded.observed_count,
        updated_at = excluded.updated_at
    `;
  });

  const readMarks = Effect.fn("siteTools.readMarks")(function* () {
    const rows = yield* sql<{ endpoint_id: string }>`SELECT endpoint_id FROM endpoint_read_marks`;
    return new Set(rows.map((row) => row.endpoint_id)) as ReadonlySet<string>;
  });

  const setMarkedRead = Effect.fn("siteTools.setMarkedRead")(function* (
    endpointId: string,
    marked: boolean,
    markedAt: string,
  ) {
    if (marked)
      yield* sql`INSERT INTO endpoint_read_marks (endpoint_id, marked_at) VALUES (${endpointId}, ${markedAt})
        ON CONFLICT(endpoint_id) DO NOTHING`;
    else yield* sql`DELETE FROM endpoint_read_marks WHERE endpoint_id = ${endpointId}`;
  });

  const tapSalt = Effect.fn("siteTools.tapSalt")(function* () {
    const existing = yield* sql<{ salt: string }>`SELECT salt FROM tap_salt WHERE id = 1`;
    if (existing[0] !== undefined) return existing[0].salt;
    const fresh = Buffer.from(SecureRandom.randomBytesUnsafe(32)).toString("hex");
    yield* sql`INSERT INTO tap_salt (id, salt) VALUES (1, ${fresh}) ON CONFLICT(id) DO NOTHING`;
    const stored = yield* sql<{ salt: string }>`SELECT salt FROM tap_salt WHERE id = 1`;
    return stored[0]?.salt ?? fresh;
  });

  const structuralWords = Effect.fn("siteTools.structuralWords")(function* () {
    const rows = yield* sql<{
      origin: string;
      kind: StructuralWordKind;
      word: string;
    }>`SELECT origin, kind, word FROM structural_words ORDER BY origin, kind, word`;
    const out: ApprovedWordsByOrigin = {};
    for (const row of rows) {
      const entry = (out[row.origin] ??= { segments: [], keys: [] });
      (row.kind === "segment" ? entry.segments : entry.keys).push(row.word);
    }
    return out;
  });

  const approveWord = Effect.fn("siteTools.approveWord")(function* (
    origin: string,
    kind: StructuralWordKind,
    word: string,
    approvedAt: string,
  ) {
    yield* sql`INSERT INTO structural_words (origin, kind, word, approved_at)
      VALUES (${origin}, ${kind}, ${word}, ${approvedAt})
      ON CONFLICT(origin, kind, word) DO NOTHING`;
  });

  const disclosures = Effect.fn("siteTools.disclosures")(function* () {
    const rows = yield* sql<{
      endpoint_id: string;
      fields: string;
    }>`SELECT endpoint_id, fields FROM endpoint_disclosure`;
    const out = new Map<string, ReadonlyArray<DisclosureField>>();
    for (const row of rows) {
      const fields = decodeFields(row.fields);
      if (fields._tag === "Some") out.set(row.endpoint_id, fields.value);
    }
    return out as ReadonlyMap<string, ReadonlyArray<DisclosureField>>;
  });

  const setDisclosure = Effect.fn("siteTools.setDisclosure")(function* (
    endpointId: string,
    fields: ReadonlyArray<DisclosureField> | null,
    approvedAt: string,
  ) {
    if (fields === null) {
      yield* sql`DELETE FROM endpoint_disclosure WHERE endpoint_id = ${endpointId}`;
      return;
    }
    const encoded = yield* encodeFields(fields).pipe(Effect.orDie);
    yield* sql`INSERT INTO endpoint_disclosure (endpoint_id, fields, approved_at)
      VALUES (${endpointId}, ${encoded}, ${approvedAt})
      ON CONFLICT(endpoint_id) DO UPDATE SET fields = excluded.fields, approved_at = excluded.approved_at`;
  });

  const pageControls = Effect.fn("siteTools.pageControls")(function* (origin: string) {
    const rows = yield* sql<{ controls: string }>`SELECT controls FROM site_page_controls
      WHERE origin = ${origin}`;
    const row = rows[0];
    if (row === undefined) return null;
    const decoded = decodePageControls(row.controls);
    return decoded._tag === "Some" ? decoded.value : null;
  });

  const setPageControls = Effect.fn("siteTools.setPageControls")(function* (
    origin: string,
    controls: SitePageControls,
    updatedAt: string,
  ) {
    const encoded = yield* encodePageControls(controls).pipe(Effect.orDie);
    yield* sql`INSERT INTO site_page_controls (origin, controls, updated_at)
      VALUES (${origin}, ${encoded}, ${updatedAt})
      ON CONFLICT(origin) DO UPDATE SET controls = excluded.controls, updated_at = excluded.updated_at`;
  });

  return {
    pageControls,
    setPageControls,
    disclosures,
    setDisclosure,
    tapSalt,
    structuralWords,
    approveWord,
    taughtOrigins,
    setTaught,
    setUntaught,
    listEndpoints,
    saveEndpoint,
    readMarks,
    setMarkedRead,
    sql,
  };
});

export type SiteToolsStore = Effect.Success<ReturnType<typeof openSiteToolsStore>>;
