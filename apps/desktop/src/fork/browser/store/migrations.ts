/**
 * Schema migrations for the Wheelhouse store. `node:sqlite` applies them in order; the applied
 * version lives in `meta.schema_version`. Only append: never edit a shipped entry.
 */

export interface BrowserStoreMigration {
  readonly version: number;
  readonly sql: string;
}

const V1_TABLES = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS spaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  icon TEXT,
  color TEXT,
  profileId TEXT NOT NULL,
  position REAL NOT NULL,
  archiveAfterMs INTEGER NOT NULL,
  searchEngine TEXT NOT NULL,
  createdAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS space_adblock (
  spaceId TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  spaceId TEXT,
  kind TEXT NOT NULL,
  parentId TEXT,
  position REAL NOT NULL,
  url TEXT,
  title TEXT NOT NULL DEFAULT '',
  customTitle TEXT,
  faviconUrl TEXT,
  pinnedUrl TEXT,
  keepAwake INTEGER NOT NULL DEFAULT 0,
  collapsed INTEGER NOT NULL DEFAULT 0,
  openerItemId TEXT,
  createdAt TEXT NOT NULL,
  lastShownAt TEXT,
  archivedAt TEXT,
  sleepState TEXT
);
CREATE INDEX IF NOT EXISTS items_space ON items(spaceId, kind, position) WHERE archivedAt IS NULL;
CREATE INDEX IF NOT EXISTS items_parent ON items(parentId, position);
CREATE INDEX IF NOT EXISTS items_archived ON items(archivedAt) WHERE archivedAt IS NOT NULL;

CREATE TABLE IF NOT EXISTS splits (
  id TEXT PRIMARY KEY,
  spaceId TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  layout TEXT NOT NULL,
  paneItemIds TEXT NOT NULL,
  ratios TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS splits_space ON splits(spaceId);

CREATE TABLE IF NOT EXISTS windows (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  bounds TEXT,
  maximized INTEGER NOT NULL DEFAULT 0,
  activeSpaceId TEXT,
  activeItemId TEXT,
  sidebarWidth INTEGER NOT NULL,
  sidebarCollapsed INTEGER NOT NULL DEFAULT 0,
  panelOpen INTEGER NOT NULL DEFAULT 0,
  panelWidth INTEGER NOT NULL,
  panelThread TEXT
);

CREATE TABLE IF NOT EXISTS history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  url TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  visitedAt TEXT NOT NULL,
  transition TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS history_visited ON history(visitedAt);
CREATE INDEX IF NOT EXISTS history_url ON history(url);

CREATE VIRTUAL TABLE IF NOT EXISTS history_fts USING fts5(
  url,
  title,
  content = 'history',
  content_rowid = 'id'
);

CREATE TRIGGER IF NOT EXISTS history_ai AFTER INSERT ON history BEGIN
  INSERT INTO history_fts(rowid, url, title) VALUES (new.id, new.url, new.title);
END;
CREATE TRIGGER IF NOT EXISTS history_ad AFTER DELETE ON history BEGIN
  INSERT INTO history_fts(history_fts, rowid, url, title)
    VALUES ('delete', old.id, old.url, old.title);
END;
CREATE TRIGGER IF NOT EXISTS history_au AFTER UPDATE ON history BEGIN
  INSERT INTO history_fts(history_fts, rowid, url, title)
    VALUES ('delete', old.id, old.url, old.title);
  INSERT INTO history_fts(rowid, url, title) VALUES (new.id, new.url, new.title);
END;

CREATE TABLE IF NOT EXISTS credentials (
  id TEXT PRIMARY KEY,
  origin TEXT NOT NULL,
  username TEXT NOT NULL,
  secret BLOB NOT NULL,
  source TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  lastUsedAt TEXT,
  UNIQUE (origin, username)
);
CREATE INDEX IF NOT EXISTS credentials_origin ON credentials(origin);

CREATE TABLE IF NOT EXISTS credential_never_save (
  origin TEXT PRIMARY KEY,
  createdAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  operation TEXT NOT NULL,
  toolName TEXT,
  result TEXT NOT NULL,
  reason TEXT,
  principalLabel TEXT NOT NULL,
  environmentId TEXT,
  threadId TEXT,
  clientId TEXT,
  itemId TEXT,
  origin TEXT
);
CREATE INDEX IF NOT EXISTS agent_audit_id ON agent_audit(id DESC);

CREATE TABLE IF NOT EXISTS closed_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  spaceId TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  closedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS closed_items_space ON closed_items(spaceId, id DESC);
`;

const V2_FAVORITES_PER_PROFILE = `
ALTER TABLE items ADD COLUMN profileId TEXT;
ALTER TABLE items ADD COLUMN liveFolder TEXT;
UPDATE items SET profileId = 'default' WHERE kind = 'favorite';
CREATE INDEX IF NOT EXISTS items_favorites ON items(profileId, position)
  WHERE kind = 'favorite' AND archivedAt IS NULL;
`;

const V3_WAVE_TWO_TABLES = `
CREATE TABLE IF NOT EXISTS history_vectors (
  historyId INTEGER PRIMARY KEY REFERENCES history(id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  vector BLOB NOT NULL,
  textSha256 TEXT NOT NULL,
  embeddedAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS download_rules (
  id TEXT PRIMARY KEY,
  origin TEXT,
  namePattern TEXT,
  mime TEXT,
  client TEXT,
  project TEXT,
  kind TEXT NOT NULL,
  createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS download_rules_origin ON download_rules(origin);

CREATE TABLE IF NOT EXISTS app_state (
  appId TEXT PRIMARY KEY,
  itemId TEXT,
  unread INTEGER NOT NULL DEFAULT 0,
  lastUrl TEXT,
  lastNoticeAt TEXT,
  updatedAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_ops (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  recordId TEXT NOT NULL,
  field TEXT,
  value TEXT,
  deleted INTEGER NOT NULL DEFAULT 0,
  hlc TEXT NOT NULL,
  machine TEXT NOT NULL,
  pushedAt TEXT
);
CREATE INDEX IF NOT EXISTS sync_ops_record ON sync_ops(kind, recordId, field, hlc);
CREATE INDEX IF NOT EXISTS sync_ops_unpushed ON sync_ops(seq) WHERE pushedAt IS NULL;

CREATE TABLE IF NOT EXISTS boosts (
  id TEXT PRIMARY KEY,
  origin TEXT NOT NULL,
  name TEXT NOT NULL,
  css TEXT,
  js TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  author TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS boosts_origin ON boosts(origin);

CREATE TABLE IF NOT EXISTS warmup_stats (
  fromItemId TEXT NOT NULL,
  toItemId TEXT NOT NULL,
  hourOfDay INTEGER NOT NULL,
  switches INTEGER NOT NULL DEFAULT 0,
  lastSwitchAt TEXT NOT NULL,
  PRIMARY KEY (fromItemId, toItemId, hourOfDay)
);

CREATE TABLE IF NOT EXISTS site_prefs (
  origin TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  source TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  PRIMARY KEY (origin, key)
);

CREATE TABLE IF NOT EXISTS agent_items (
  itemId TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  runId TEXT NOT NULL,
  leaseOwner TEXT,
  navigation TEXT NOT NULL DEFAULT '[]',
  checkpoint TEXT,
  updatedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_items_run ON agent_items(runId);
`;

const V4_HISTORY_TEXT = `
CREATE TABLE IF NOT EXISTS history_text (
  historyId INTEGER PRIMARY KEY REFERENCES history(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  capturedAt TEXT NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS history_text_fts USING fts5(
  text,
  content = 'history_text',
  content_rowid = 'historyId'
);
CREATE TRIGGER IF NOT EXISTS history_text_ai AFTER INSERT ON history_text BEGIN
  INSERT INTO history_text_fts(rowid, text) VALUES (new.historyId, new.text);
END;
CREATE TRIGGER IF NOT EXISTS history_text_ad AFTER DELETE ON history_text BEGIN
  INSERT INTO history_text_fts(history_text_fts, rowid, text) VALUES ('delete', old.historyId, old.text);
END;
CREATE TRIGGER IF NOT EXISTS history_text_au AFTER UPDATE ON history_text BEGIN
  INSERT INTO history_text_fts(history_text_fts, rowid, text) VALUES ('delete', old.historyId, old.text);
  INSERT INTO history_text_fts(rowid, text) VALUES (new.historyId, new.text);
END;
`;

const V5_GHOST_PARTITION = `
ALTER TABLE items ADD COLUMN ghostPartition TEXT;
`;

// Pre-V5 databases may hold durable ephemeral Ghost rows without `ghostPartition`. Preserve
// the purged ghost opener IDs before deletion so V7 can quarantine their ordinary-ID children.
const V6_PURGE_PRE_UPGRADE_GHOST_TABS = `
CREATE TABLE IF NOT EXISTS _v6_purged_ghost_ids (
  id TEXT PRIMARY KEY
);
INSERT OR IGNORE INTO _v6_purged_ghost_ids (id)
SELECT id FROM items
WHERE ghostPartition IS NOT NULL
   OR (
     kind = 'today'
     AND pinnedUrl IS NULL
     AND LOWER(id) LIKE 'ghost%'
   );
INSERT OR IGNORE INTO _v6_purged_ghost_ids (id)
SELECT CAST(json_extract(snapshot, '$.id') AS TEXT)
FROM closed_items
WHERE json_extract(snapshot, '$.id') IS NOT NULL
  AND (
    json_extract(snapshot, '$.ghostPartition') IS NOT NULL
    OR json_extract(snapshot, '$.ghost') = 1
    OR json_extract(snapshot, '$.ephemeral') = 1
    OR LOWER(COALESCE(json_extract(snapshot, '$.id'), '')) LIKE 'ghost%'
  );
DELETE FROM items
WHERE ghostPartition IS NOT NULL
   OR (
     kind = 'today'
     AND pinnedUrl IS NULL
     AND LOWER(id) LIKE 'ghost%'
   );
DELETE FROM closed_items
WHERE json_extract(snapshot, '$.ghostPartition') IS NOT NULL
   OR json_extract(snapshot, '$.ghost') = 1
   OR json_extract(snapshot, '$.ephemeral') = 1
   OR LOWER(COALESCE(json_extract(snapshot, '$.id'), '')) LIKE 'ghost%';
`;

// Quarantine rows with positive legacy ghost/agent provenance (agent-linked unpinned today items,
// descendants of purged/live ghost or agent openers, explicit `ghost*` opener IDs, and closed
// snapshots carrying ghost/agent provenance) without deleting user data or harming ordinary tabs
// whose historical parent was closed without an `id` in `closed_items.snapshot`.
const V7_QUARANTINE_AMBIGUOUS_LEGACY_TABS = `
CREATE TABLE IF NOT EXISTS _v6_purged_ghost_ids (
  id TEXT PRIMARY KEY
);
ALTER TABLE items ADD COLUMN ghostQuarantined INTEGER NOT NULL DEFAULT 0;
ALTER TABLE closed_items ADD COLUMN quarantined INTEGER NOT NULL DEFAULT 0;
UPDATE items
SET ghostQuarantined = 1
WHERE kind = 'today'
  AND pinnedUrl IS NULL
  AND ghostPartition IS NULL
  AND id IN (
    WITH RECURSIVE ghost_lineage(id) AS (
      SELECT itemId FROM agent_items
      UNION
      SELECT id FROM items
      WHERE kind = 'agent'
         OR ghostPartition IS NOT NULL
         OR LOWER(id) LIKE 'ghost%'
      UNION
      SELECT id FROM _v6_purged_ghost_ids
      UNION
      SELECT CAST(json_extract(snapshot, '$.id') AS TEXT)
      FROM closed_items
      WHERE json_extract(snapshot, '$.id') IS NOT NULL
        AND (
          json_extract(snapshot, '$.quarantined') = 1
          OR json_extract(snapshot, '$.kind') = 'agent'
          OR json_extract(snapshot, '$.ghost') = 1
          OR json_extract(snapshot, '$.ephemeral') = 1
          OR json_extract(snapshot, '$.ghostPartition') IS NOT NULL
          OR LOWER(CAST(json_extract(snapshot, '$.id') AS TEXT)) LIKE 'ghost%'
        )
      UNION
      SELECT id FROM items
      WHERE kind = 'today'
        AND pinnedUrl IS NULL
        AND ghostPartition IS NULL
        AND openerItemId IS NOT NULL
        AND LOWER(openerItemId) LIKE 'ghost%'
      UNION
      SELECT child.id
      FROM items AS child
      JOIN ghost_lineage AS parent ON child.openerItemId = parent.id
      WHERE child.kind = 'today'
        AND child.pinnedUrl IS NULL
        AND child.ghostPartition IS NULL
    )
    SELECT id FROM ghost_lineage
  );
UPDATE closed_items
SET quarantined = 1
WHERE json_extract(snapshot, '$.quarantined') = 1
   OR json_extract(snapshot, '$.kind') = 'agent'
   OR json_extract(snapshot, '$.ghost') = 1
   OR json_extract(snapshot, '$.ephemeral') = 1
   OR json_extract(snapshot, '$.ghostPartition') IS NOT NULL
   OR LOWER(COALESCE(json_extract(snapshot, '$.id'), '')) LIKE 'ghost%'
   OR LOWER(COALESCE(json_extract(snapshot, '$.openerItemId'), '')) LIKE 'ghost%'
   OR json_extract(snapshot, '$.openerItemId') IN (SELECT id FROM _v6_purged_ghost_ids)
   OR json_extract(snapshot, '$.openerItemId') IN (SELECT itemId FROM agent_items)
   OR json_extract(snapshot, '$.openerItemId') IN (
     SELECT id FROM items
     WHERE kind = 'agent'
        OR ghostPartition IS NOT NULL
        OR ghostQuarantined = 1
        OR LOWER(id) LIKE 'ghost%'
   )
   OR json_extract(snapshot, '$.openerItemId') IN (
     SELECT CAST(json_extract(c.snapshot, '$.id') AS TEXT)
     FROM closed_items AS c
     WHERE json_extract(c.snapshot, '$.id') IS NOT NULL
       AND (
         c.quarantined = 1
         OR json_extract(c.snapshot, '$.quarantined') = 1
         OR json_extract(c.snapshot, '$.kind') = 'agent'
         OR json_extract(c.snapshot, '$.ghost') = 1
         OR json_extract(c.snapshot, '$.ephemeral') = 1
         OR json_extract(c.snapshot, '$.ghostPartition') IS NOT NULL
         OR LOWER(CAST(json_extract(c.snapshot, '$.id') AS TEXT)) LIKE 'ghost%'
       )
   );
DROP TABLE IF EXISTS _v6_purged_ghost_ids;
`;

// Idempotent repair for databases upgrading from earlier V6/V7 builds: quarantine only rows with
// positive ghost/agent provenance (`_v6_purged_ghost_ids`, `ghost*` opener IDs, agent-linked or
// quarantined lineage) so ordinary tabs whose historical parent closed without an `id` survive.
const V8_REPAIR_ORPHANED_GHOST_DESCENDANTS = `
CREATE TABLE IF NOT EXISTS _v6_purged_ghost_ids (
  id TEXT PRIMARY KEY
);
UPDATE items
SET ghostQuarantined = 1
WHERE ghostQuarantined = 0
  AND kind = 'today'
  AND pinnedUrl IS NULL
  AND ghostPartition IS NULL
  AND id IN (
    WITH RECURSIVE ghost_lineage(id) AS (
      SELECT itemId FROM agent_items
      UNION
      SELECT id FROM items
      WHERE kind = 'agent'
         OR ghostPartition IS NOT NULL
         OR ghostQuarantined = 1
         OR LOWER(id) LIKE 'ghost%'
      UNION
      SELECT id FROM _v6_purged_ghost_ids
      UNION
      SELECT CAST(json_extract(snapshot, '$.id') AS TEXT)
      FROM closed_items
      WHERE json_extract(snapshot, '$.id') IS NOT NULL
        AND (
          quarantined = 1
          OR json_extract(snapshot, '$.quarantined') = 1
          OR json_extract(snapshot, '$.kind') = 'agent'
          OR json_extract(snapshot, '$.ghost') = 1
          OR json_extract(snapshot, '$.ephemeral') = 1
          OR json_extract(snapshot, '$.ghostPartition') IS NOT NULL
          OR LOWER(CAST(json_extract(snapshot, '$.id') AS TEXT)) LIKE 'ghost%'
        )
      UNION
      SELECT id FROM items
      WHERE kind = 'today'
        AND pinnedUrl IS NULL
        AND ghostPartition IS NULL
        AND openerItemId IS NOT NULL
        AND LOWER(openerItemId) LIKE 'ghost%'
      UNION
      SELECT child.id
      FROM items AS child
      JOIN ghost_lineage AS parent ON child.openerItemId = parent.id
      WHERE child.kind = 'today'
        AND child.pinnedUrl IS NULL
        AND child.ghostPartition IS NULL
    )
    SELECT id FROM ghost_lineage
  );
UPDATE closed_items
SET quarantined = 1
WHERE quarantined = 0
  AND (
    json_extract(snapshot, '$.quarantined') = 1
    OR json_extract(snapshot, '$.kind') = 'agent'
    OR json_extract(snapshot, '$.ghost') = 1
    OR json_extract(snapshot, '$.ephemeral') = 1
    OR json_extract(snapshot, '$.ghostPartition') IS NOT NULL
    OR LOWER(COALESCE(json_extract(snapshot, '$.id'), '')) LIKE 'ghost%'
    OR LOWER(COALESCE(json_extract(snapshot, '$.openerItemId'), '')) LIKE 'ghost%'
    OR json_extract(snapshot, '$.openerItemId') IN (SELECT id FROM _v6_purged_ghost_ids)
    OR json_extract(snapshot, '$.openerItemId') IN (SELECT itemId FROM agent_items)
    OR json_extract(snapshot, '$.openerItemId') IN (
      SELECT id FROM items
      WHERE kind = 'agent'
         OR ghostPartition IS NOT NULL
         OR ghostQuarantined = 1
         OR LOWER(id) LIKE 'ghost%'
    )
    OR json_extract(snapshot, '$.openerItemId') IN (
      SELECT CAST(json_extract(c.snapshot, '$.id') AS TEXT)
      FROM closed_items AS c
      WHERE json_extract(c.snapshot, '$.id') IS NOT NULL
        AND (
          c.quarantined = 1
          OR json_extract(c.snapshot, '$.quarantined') = 1
          OR json_extract(c.snapshot, '$.kind') = 'agent'
          OR json_extract(c.snapshot, '$.ghost') = 1
          OR json_extract(c.snapshot, '$.ephemeral') = 1
          OR json_extract(c.snapshot, '$.ghostPartition') IS NOT NULL
          OR LOWER(CAST(json_extract(c.snapshot, '$.id') AS TEXT)) LIKE 'ghost%'
        )
    )
  );
DROP TABLE IF EXISTS _v6_purged_ghost_ids;
`;

export const BROWSER_STORE_MIGRATIONS: ReadonlyArray<BrowserStoreMigration> = [
  { version: 1, sql: V1_TABLES },
  { version: 2, sql: V2_FAVORITES_PER_PROFILE },
  { version: 3, sql: V3_WAVE_TWO_TABLES },
  { version: 4, sql: V4_HISTORY_TEXT },
  { version: 5, sql: V5_GHOST_PARTITION },
  { version: 6, sql: V6_PURGE_PRE_UPGRADE_GHOST_TABS },
  { version: 7, sql: V7_QUARANTINE_AMBIGUOUS_LEGACY_TABS },
  { version: 8, sql: V8_REPAIR_ORPHANED_GHOST_DESCENDANTS },
];

export const BROWSER_STORE_SCHEMA_VERSION =
  BROWSER_STORE_MIGRATIONS[BROWSER_STORE_MIGRATIONS.length - 1]?.version ?? 0;
