import type { DatabaseSync } from "node:sqlite";
import { researchCatalogSeed } from "./research-catalog-seed.ts";

/** SQLite cannot alter a CHECK constraint. Keep IDs and AUTOINCREMENT history. */
export function extendDiscussionText(db: DatabaseSync) {
  const migration = "2026-11-discussion-4000";
  if (db.prepare("SELECT 1 FROM migrations WHERE id=?").get(migration)) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    const sequence = Number(db.prepare("SELECT seq FROM sqlite_sequence WHERE name='person_comments'").get()?.seq || 0);
    db.exec(`CREATE TABLE person_comments_extended (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL, author_name TEXT NOT NULL DEFAULT '',
      created_ms INTEGER NOT NULL,
      text TEXT NOT NULL CHECK(length(text) BETWEEN 0 AND 4000),
      updated_ms INTEGER CHECK(updated_ms IS NULL OR updated_ms > created_ms),
      attachments TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(attachments) AND json_type(attachments)='array' AND json_array_length(attachments)<=8),
      CHECK(length(trim(text))>0 OR json_array_length(attachments)>0)
    ) STRICT;
    INSERT INTO person_comments_extended SELECT id,person_id,author_id,author_name,created_ms,text,updated_ms,attachments FROM person_comments;
    DROP TABLE person_comments;
    ALTER TABLE person_comments_extended RENAME TO person_comments;
    CREATE INDEX person_comments_person ON person_comments(person_id,id DESC);
    CREATE INDEX person_comments_author ON person_comments(author_id);`);
    db.prepare("UPDATE sqlite_sequence SET seq=MAX(seq,?) WHERE name='person_comments'").run(sequence);
    db.prepare("INSERT INTO sqlite_sequence(name,seq) SELECT 'person_comments',? WHERE NOT EXISTS(SELECT 1 FROM sqlite_sequence WHERE name='person_comments')").run(sequence);
    db.prepare("INSERT INTO migrations(id) VALUES(?)").run(migration);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export const ARCHIVE_SCHEMA_VERSION = 21;

const coreSchema = `
CREATE TABLE IF NOT EXISTS archive (
  id INTEGER PRIMARY KEY CHECK(id=1),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  demo INTEGER NOT NULL,
  revision INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS people (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL CHECK(json_valid(data))
) STRICT;
CREATE TABLE IF NOT EXISTS relations (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  target TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK(type IN ('parent','spouse','adoptive_parent','godparent','nurse','sworn_sibling','guardian')),
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  CHECK(source<>target),
  UNIQUE(source,target,type)
) STRICT;
CREATE INDEX IF NOT EXISTS relations_target ON relations(target);
CREATE TABLE IF NOT EXISTS photos (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL CHECK(json_valid(data))
) STRICT;
CREATE TABLE IF NOT EXISTS photo_tags (
  id TEXT PRIMARY KEY,
  photo_id TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  data TEXT NOT NULL CHECK(json_valid(data))
) STRICT;
CREATE INDEX IF NOT EXISTS photo_tags_person ON photo_tags(person_id);
CREATE TABLE IF NOT EXISTS history (
  revision INTEGER PRIMARY KEY,
  saved_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  data TEXT NOT NULL CHECK(json_valid(data))
) STRICT;
`;

const personalResearchSchema = `
CREATE TABLE IF NOT EXISTS personal_bookmarks (
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('person','photo','document')),
  entity_id TEXT NOT NULL CHECK(length(entity_id) BETWEEN 1 AND 200),
  created_ms INTEGER NOT NULL,
  PRIMARY KEY(user_id,kind,entity_id)
) STRICT;
CREATE TABLE IF NOT EXISTS personal_people_filters (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
  criteria TEXT NOT NULL CHECK(json_valid(criteria)),
  created_ms INTEGER NOT NULL,
  PRIMARY KEY(user_id,id)
) STRICT;
CREATE TABLE IF NOT EXISTS audit_reverts (
  revision INTEGER PRIMARY KEY CHECK(revision>0),
  reverted_revision INTEGER NOT NULL CHECK(reverted_revision>revision)
) STRICT;
`;

const serviceSchema = `${personalResearchSchema}
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('admin','relative','reader')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX IF NOT EXISTS users_created_at_id ON users(created_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS auth_sessions_expiry ON auth_sessions(expires_at);
CREATE TABLE IF NOT EXISTS access_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  public_tree INTEGER NOT NULL CHECK(public_tree IN (0,1)),
  public_albums INTEGER NOT NULL CHECK(public_albums IN (0,1))
) STRICT;
CREATE TABLE IF NOT EXISTS tree_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  reverse_timeline INTEGER NOT NULL DEFAULT 0 CHECK(reverse_timeline IN (0,1))
) STRICT;
CREATE TABLE IF NOT EXISTS audit_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  label TEXT NOT NULL,
  revision INTEGER,
  details TEXT NOT NULL CHECK(json_valid(details))
) STRICT;
CREATE TABLE IF NOT EXISTS audit_people (
  entry_id INTEGER NOT NULL REFERENCES audit_entries(id) ON DELETE CASCADE,
  person_id TEXT NOT NULL,
  PRIMARY KEY(entry_id,person_id)
) STRICT;
CREATE INDEX IF NOT EXISTS audit_people_person ON audit_people(person_id,entry_id);
CREATE INDEX IF NOT EXISTS audit_actor ON audit_entries(actor_id,id);
CREATE INDEX IF NOT EXISTS notification_events ON audit_entries(id DESC)
  WHERE (entity='people' AND action='Добавлено') OR
    (entity='person_comment' AND action='Добавлено сообщение в обсуждение');
CREATE TABLE IF NOT EXISTS notification_cursors (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  read_through INTEGER NOT NULL DEFAULT 0 CHECK(read_through>=0)
) STRICT;
CREATE TABLE IF NOT EXISTS notification_reads (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id INTEGER NOT NULL REFERENCES audit_entries(id) ON DELETE CASCADE,
  PRIMARY KEY(user_id,event_id)
) STRICT;
CREATE TABLE IF NOT EXISTS share_links (
  id TEXT PRIMARY KEY,
  token_hash TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  anchor_id TEXT NOT NULL,
  person_ids TEXT NOT NULL CHECK(json_valid(person_ids)),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_name TEXT NOT NULL,
  revoked_at TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS geocode_cache (
  query TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  saved_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS migrations (
  id TEXT PRIMARY KEY
) STRICT;
`;

function version(db: DatabaseSync) {
  return Number(db.prepare("PRAGMA user_version").get()?.user_version ?? 0);
}

function tableHasColumn(db: DatabaseSync, table: string, column: string) {
  return db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .some((row) => row.name === column);
}

function relationHasCreatedBy(db: DatabaseSync) {
  return tableHasColumn(db, "relations", "created_by");
}

function migrate(db: DatabaseSync, target: number) {
  if (target === 21) {
    if (!tableHasColumn(db, "ai_chats", "provider_cleanup_ref"))
      db.exec("ALTER TABLE ai_chats ADD COLUMN provider_cleanup_ref TEXT");
    db.exec(`CREATE TABLE IF NOT EXISTS platform_ai_cleanup_keys (
      version INTEGER PRIMARY KEY CHECK(version=1), fingerprint TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS platform_ai_conversations (
      id TEXT PRIMARY KEY, key_version INTEGER NOT NULL,
      encrypted_snapshot TEXT, archive_id TEXT NOT NULL,
      local_chat_id TEXT NOT NULL, state TEXT NOT NULL,
      available_at INTEGER NOT NULL DEFAULT 0, lease_token TEXT,
      lease_until INTEGER, attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS platform_ai_conversations_due
      ON platform_ai_conversations(state,available_at);`);
    return;
  }
  if (target === 20) {
    if (
      !db
        .prepare("PRAGMA table_info(ai_chats)")
        .all()
        .some((column) => column.name === "stop_token")
    )
      db.exec("ALTER TABLE ai_chats ADD COLUMN stop_token TEXT");
    return;
  }
  if (target === 19) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS family_unions (
        id TEXT PRIMARY KEY,
        participant_a TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        participant_b TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        data TEXT NOT NULL CHECK(json_valid(data)),
        CHECK(participant_a <> participant_b)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS family_unions_participant_a ON family_unions(participant_a);
      CREATE INDEX IF NOT EXISTS family_unions_participant_b ON family_unions(participant_b);
    `);
    return;
  }
  if (target === 1) {
    db.exec(coreSchema);
    // Legacy-базы до schema v1 создавали relations без created_by.
    if (!relationHasCreatedBy(db))
      db.exec("ALTER TABLE relations ADD COLUMN created_by TEXT");
    return;
  }
  if (target === 2) {
    db.exec(serviceSchema);
    return;
  }
  if (target === 3) {
    db.exec(`
      CREATE TABLE face_descriptors (
        id TEXT PRIMARY KEY,
        person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        data TEXT NOT NULL CHECK(json_valid(data)),
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      ) STRICT;
      CREATE INDEX face_descriptors_person ON face_descriptors(person_id);
    `);
    return;
  }
  if (target === 4) {
    db.exec(coreSchema);
    db.exec(`
      CREATE TABLE relations_v4 (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        target TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        type TEXT NOT NULL CHECK(type IN ('parent','spouse','adoptive_parent','step_parent','godparent','nurse','sworn_sibling','guardian')),
        note TEXT NOT NULL DEFAULT '',
        created_by TEXT,
        CHECK(source<>target),
        UNIQUE(source,target,type)
      ) STRICT;
      INSERT INTO relations_v4(id,source,target,type,note,created_by)
        SELECT id,source,target,type,note,created_by FROM relations;
      DROP TABLE relations;
      ALTER TABLE relations_v4 RENAME TO relations;
      CREATE INDEX relations_target ON relations(target);
    `);
    return;
  }
  if (target === 5) {
    db.exec(`
    `);
    return;
  }
  if (target === 6) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS research_suggestions (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK(kind IN ('person_update')),
        status TEXT NOT NULL CHECK(status IN ('pending','accepted','rejected')),
        person_id TEXT NOT NULL,
        payload TEXT NOT NULL CHECK(json_valid(payload)),
        reason TEXT NOT NULL,
        evidence TEXT NOT NULL CHECK(json_valid(evidence)),
        base_revision INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        created_by TEXT NOT NULL,
        reviewed_at TEXT,
        reviewed_by TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS research_suggestions_status
        ON research_suggestions(status,created_at DESC);
      CREATE INDEX IF NOT EXISTS research_suggestions_creator
        ON research_suggestions(created_by,status);
    `);
    return;
  }
  if (target === 7) {
    db.exec(`
      DROP TABLE IF EXISTS research_suggestions_v7;
      CREATE TABLE research_suggestions_v7 (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK(kind IN ('person_update','source','relation')),
        status TEXT NOT NULL CHECK(status IN ('pending','accepted','rejected')),
        person_id TEXT NOT NULL,
        payload TEXT NOT NULL CHECK(json_valid(payload)),
        reason TEXT NOT NULL,
        evidence TEXT NOT NULL CHECK(json_valid(evidence)),
        base_revision INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        created_by TEXT NOT NULL,
        reviewed_at TEXT,
        reviewed_by TEXT
      ) STRICT;
      INSERT INTO research_suggestions_v7(
        id,kind,status,person_id,payload,reason,evidence,base_revision,
        created_at,created_by,reviewed_at,reviewed_by
      )
        SELECT
          id,kind,status,person_id,payload,reason,evidence,base_revision,
          created_at,created_by,reviewed_at,reviewed_by
        FROM research_suggestions;
      DROP TABLE research_suggestions;
      ALTER TABLE research_suggestions_v7 RENAME TO research_suggestions;
      CREATE INDEX research_suggestions_status
        ON research_suggestions(status,created_at DESC);
      CREATE INDEX research_suggestions_creator
        ON research_suggestions(created_by,status);
    `);
    return;
  }
  if (target === 8) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ai_settings (
        id INTEGER PRIMARY KEY CHECK(id=1),
        enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
        model TEXT NOT NULL DEFAULT ''
      ) STRICT;
      INSERT OR IGNORE INTO ai_settings(id,enabled,model) VALUES(1,1,'');
    `);
    return;
  }
  if (target === 9) {
    if (!tableHasColumn(db, "ai_settings", "requests_per_minute"))
      db.exec(`
        ALTER TABLE ai_settings ADD COLUMN requests_per_minute INTEGER NOT NULL DEFAULT 6
          CHECK(requests_per_minute BETWEEN 0 AND 120);
      `);
    if (!tableHasColumn(db, "ai_settings", "daily_requests"))
      db.exec(`
        ALTER TABLE ai_settings ADD COLUMN daily_requests INTEGER NOT NULL DEFAULT 100
          CHECK(daily_requests BETWEEN 0 AND 100000);
      `);
    if (!tableHasColumn(db, "ai_settings", "daily_tokens"))
      db.exec(`
        ALTER TABLE ai_settings ADD COLUMN daily_tokens INTEGER NOT NULL DEFAULT 250000
          CHECK(daily_tokens BETWEEN 0 AND 1000000000);
      `);
    db.exec(`
      CREATE TABLE IF NOT EXISTS ai_usage (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        started_ms INTEGER NOT NULL,
        user_id TEXT NOT NULL,
        model TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('ok','error')),
        provider_calls INTEGER NOT NULL,
        input_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        total_tokens INTEGER NOT NULL,
        latency_ms INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS ai_usage_user_started
        ON ai_usage(user_id,started_ms DESC);
      CREATE INDEX IF NOT EXISTS ai_usage_started
        ON ai_usage(started_ms DESC);
    `);
    return;
  }
  // Versions 10 and 11 belonged to the removed MCP transport. Existing tables
  // remain untouched; new archives do not create token or usage tables.
  if (target === 10 || target === 11) return;
  if (target === 12) {
    if (!tableHasColumn(db, "ai_settings", "api_key_ciphertext"))
      db.exec(`
        ALTER TABLE ai_settings
          ADD COLUMN api_key_ciphertext TEXT NOT NULL DEFAULT '';
      `);
    if (!tableHasColumn(db, "ai_settings", "folder_id"))
      db.exec(`
        ALTER TABLE ai_settings
          ADD COLUMN folder_id TEXT NOT NULL DEFAULT '';
      `);
    return;
  }
  if (target === 13) {
    db.exec(`
      DROP TABLE IF EXISTS research_suggestions_v13;
      CREATE TABLE research_suggestions_v13 (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK(kind IN ('person_create','person_update','source','relation')),
        status TEXT NOT NULL CHECK(status IN ('pending','accepted','rejected')),
        person_id TEXT NOT NULL,
        payload TEXT NOT NULL CHECK(json_valid(payload)),
        reason TEXT NOT NULL,
        evidence TEXT NOT NULL CHECK(json_valid(evidence)),
        base_revision INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        created_by TEXT NOT NULL,
        reviewed_at TEXT,
        reviewed_by TEXT
      ) STRICT;
      INSERT INTO research_suggestions_v13(
        id,kind,status,person_id,payload,reason,evidence,base_revision,
        created_at,created_by,reviewed_at,reviewed_by
      )
        SELECT
          id,kind,status,person_id,payload,reason,evidence,base_revision,
          created_at,created_by,reviewed_at,reviewed_by
        FROM research_suggestions;
      DROP TABLE research_suggestions;
      ALTER TABLE research_suggestions_v13 RENAME TO research_suggestions;
      CREATE INDEX research_suggestions_status
        ON research_suggestions(status,created_at DESC);
      CREATE INDEX research_suggestions_creator
        ON research_suggestions(created_by,status);
    `);
    return;
  }
  if (target === 14) {
    // Fresh databases reach v14 before the older provenance extension runs.
    // In that case only add the nullable tag reference; the extension below
    // will add created_by/source_photo_id/model afterwards.
    if (!tableHasColumn(db, "face_descriptors", "source_photo_id")) {
      db.exec(`
        ALTER TABLE face_descriptors
          ADD COLUMN source_tag_id TEXT REFERENCES photo_tags(id) ON DELETE CASCADE;
        CREATE INDEX IF NOT EXISTS face_descriptors_source_tag
          ON face_descriptors(source_tag_id);
      `);
      return;
    }

    // Existing descriptors only knew the source photo. Bind them to a current
    // confirmed tag where possible and drop orphaned samples left by corrected
    // or removed photo annotations.
    db.exec(`
      DROP TRIGGER IF EXISTS face_descriptor_tag_update;
      DROP TABLE IF EXISTS face_descriptors_v14;
      CREATE TABLE face_descriptors_v14 (
        id TEXT PRIMARY KEY,
        person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        data TEXT NOT NULL CHECK(json_valid(data)),
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        created_by TEXT,
        source_photo_id TEXT REFERENCES photos(id) ON DELETE CASCADE,
        source_tag_id TEXT REFERENCES photo_tags(id) ON DELETE CASCADE,
        model TEXT NOT NULL DEFAULT 'face-api-1.7.15'
      ) STRICT;
      INSERT INTO face_descriptors_v14(
        id,person_id,data,created_at,created_by,source_photo_id,source_tag_id,model
      )
      SELECT
        d.id,d.person_id,d.data,d.created_at,d.created_by,d.source_photo_id,
        CASE
          WHEN d.source_photo_id IS NULL THEN NULL
          ELSE (
            SELECT pt.id
              FROM photo_tags pt
             WHERE pt.photo_id=d.source_photo_id
               AND pt.person_id=d.person_id
             ORDER BY pt.rowid
             LIMIT 1
          )
        END,
        d.model
      FROM face_descriptors d
      WHERE d.source_photo_id IS NULL
         OR EXISTS (
           SELECT 1
             FROM photo_tags pt
            WHERE pt.photo_id=d.source_photo_id
              AND pt.person_id=d.person_id
         );
      DROP TABLE face_descriptors;
      ALTER TABLE face_descriptors_v14 RENAME TO face_descriptors;
      CREATE INDEX face_descriptors_person ON face_descriptors(person_id);
      CREATE INDEX face_descriptors_source_tag ON face_descriptors(source_tag_id);
    `);
    return;
  }
  if (target === 15) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ai_usage_models (
        usage_id INTEGER NOT NULL REFERENCES ai_usage(id) ON DELETE CASCADE,
        model TEXT NOT NULL,
        provider_calls INTEGER NOT NULL,
        input_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        total_tokens INTEGER NOT NULL,
        PRIMARY KEY(usage_id,model)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS ai_usage_models_model
        ON ai_usage_models(model,usage_id);
      INSERT OR IGNORE INTO ai_usage_models(
        usage_id,model,provider_calls,input_tokens,output_tokens,total_tokens
      )
        SELECT id,model,provider_calls,input_tokens,output_tokens,total_tokens
        FROM ai_usage
        WHERE provider_calls>0 OR total_tokens>0;
    `);
    return;
  }
  if (target === 16) {
    for (const [table, column, sql] of [
      [
        "ai_settings",
        "compaction_enabled",
        "INTEGER NOT NULL DEFAULT 1 CHECK(compaction_enabled IN (0,1))",
      ],
      [
        "ai_settings",
        "compact_threshold_tokens",
        "INTEGER NOT NULL DEFAULT 32000 CHECK(compact_threshold_tokens BETWEEN 1000 AND 1000000)",
      ],
      [
        "ai_settings",
        "automatic_truncation",
        "INTEGER NOT NULL DEFAULT 1 CHECK(automatic_truncation IN (0,1))",
      ],
      [
        "ai_settings",
        "max_tool_iterations",
        "INTEGER NOT NULL DEFAULT 8 CHECK(max_tool_iterations BETWEEN 1 AND 20)",
      ],
      ["ai_usage", "cached_input_tokens", "INTEGER NOT NULL DEFAULT 0"],
    ])
      if (!tableHasColumn(db, table, column))
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${sql}`);
    db.exec(`
      CREATE TABLE IF NOT EXISTS ai_chats (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        access_scope TEXT NOT NULL,
        yandex_conversation_id TEXT,
        session_state TEXT NOT NULL DEFAULT '{"schemaVersion":1,"activePersonIds":[]}'
          CHECK(json_valid(session_state)),
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        busy_token TEXT,
        busy_until INTEGER
      ) STRICT;
      CREATE INDEX IF NOT EXISTS ai_chats_user_updated ON ai_chats(user_id,updated_at DESC);
      CREATE TRIGGER IF NOT EXISTS ai_chats_user_delete AFTER DELETE ON users
        BEGIN DELETE FROM ai_chats WHERE user_id=OLD.id; END;
      CREATE TABLE IF NOT EXISTS ai_chat_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_id TEXT NOT NULL REFERENCES ai_chats(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK(role IN ('user','assistant')),
        content TEXT NOT NULL,
        data TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(data)),
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      ) STRICT;
      CREATE INDEX IF NOT EXISTS ai_chat_messages_chat_id ON ai_chat_messages(chat_id,id);
    `);
    return;
  }
  if (target === 17) {
    const existingCatalog = db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='research_categories'",
      )
      .get();
    db.exec(`
      CREATE TABLE IF NOT EXISTS research_categories (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL COLLATE NOCASE UNIQUE,
        sort_order INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS research_resources (
        id TEXT PRIMARY KEY,
        category_id TEXT NOT NULL REFERENCES research_categories(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        url TEXT NOT NULL,
        description TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        UNIQUE(category_id,url)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS research_resources_category_order
        ON research_resources(category_id,sort_order,id);
    `);
    if (existingCatalog) return;
    const category = db.prepare(
      "INSERT INTO research_categories(id,name,sort_order) VALUES(?,?,?)",
    );
    const resource = db.prepare(
      "INSERT INTO research_resources(id,category_id,name,url,description,sort_order) VALUES(?,?,?,?,?,?)",
    );
    for (const [categoryIndex, group] of researchCatalogSeed.entries()) {
      const categoryId = `seed-category-${categoryIndex}`;
      category.run(categoryId, group.name, categoryIndex);
      for (const [resourceIndex, item] of group.resources.entries())
        resource.run(
          `seed-resource-${categoryIndex}-${resourceIndex}`,
          categoryId,
          item.name,
          item.url,
          item.description,
          resourceIndex,
        );
    }
    return;
  }
  if (target === 18) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        title_search TEXT NOT NULL,
        file_name TEXT NOT NULL UNIQUE,
        file_size INTEGER NOT NULL CHECK(file_size>0),
        uploaded_by TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS documents_created ON documents(created_at DESC,id DESC);
      CREATE TABLE IF NOT EXISTS document_people (
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        PRIMARY KEY(document_id,person_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS document_people_person ON document_people(person_id,document_id);
    `);
    return;
  }
  throw new Error(`Нет миграции SQLite до версии ${target}`);
}

export function initializeArchiveSchema(db: DatabaseSync) {
  const current = version(db);
  if (!Number.isInteger(current) || current < 0)
    throw new Error("Некорректная версия схемы SQLite");
  if (current > ARCHIVE_SCHEMA_VERSION)
    throw new Error(
      `База создана более новой версией Drevo (схема ${current}, поддерживается ${ARCHIVE_SCHEMA_VERSION})`,
    );

  // Эти PRAGMA относятся к текущему соединению. Проверка future-version выше
  // намеренно выполняется первой, чтобы незнакомую базу не менять вообще.
  db.exec(
    "PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;",
  );

  db.exec(`CREATE TABLE IF NOT EXISTS upload_limits (
    id INTEGER PRIMARY KEY CHECK(id=1),
    data TEXT NOT NULL CHECK(json_valid(data))
  ) STRICT;`);
  db.exec(`CREATE TABLE IF NOT EXISTS platform_chronicle_settings (
    id INTEGER PRIMARY KEY CHECK(id=1),
    version INTEGER NOT NULL CHECK(version>0),
    data TEXT NOT NULL CHECK(json_valid(data) AND json_type(data)='object')
  ) STRICT;`);

  for (let target = current + 1; target <= ARCHIVE_SCHEMA_VERSION; target++) {
    db.exec("BEGIN IMMEDIATE");
    try {
      migrate(db, target);
      db.exec(`PRAGMA user_version=${target}; COMMIT;`);
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  if (!tableHasColumn(db, "tree_settings", "external_geocoding"))
    db.exec("ALTER TABLE tree_settings ADD COLUMN external_geocoding INTEGER NOT NULL DEFAULT 1 CHECK(external_geocoding IN (0,1))");

  // Independent additive migration; the family-union schema owns v19.
  db.exec(`CREATE TABLE IF NOT EXISTS source_catalog (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL CHECK(json_valid(data)),
    version INTEGER NOT NULL DEFAULT 1 CHECK(version>0)
  ) STRICT;`);
  const familyLinkExtension = "2026-10-family-link-types";
  if (
    !db.prepare("SELECT 1 FROM migrations WHERE id=?").get(familyLinkExtension)
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`
        CREATE TABLE relations_new (
          id TEXT PRIMARY KEY,
          source TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
          target TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
          type TEXT NOT NULL CHECK(type IN ('parent','spouse','adoptive_parent','foster_parent','presumed_parent','step_parent','godparent','nurse','sworn_sibling','guardian','twin')),
          note TEXT NOT NULL DEFAULT '',
          twin_kind TEXT CHECK(twin_kind IS NULL OR (type='twin' AND twin_kind IN ('identical','fraternal','unknown'))),
          created_by TEXT,
          CHECK(source<>target),
          UNIQUE(source,target,type)
        ) STRICT;
        INSERT INTO relations_new(id,source,target,type,note,created_by)
          SELECT id,source,target,type,note,created_by FROM relations;
        DROP TABLE relations;
        ALTER TABLE relations_new RENAME TO relations;
        CREATE INDEX relations_target ON relations(target);
      `);
      db.prepare("INSERT INTO migrations(id) VALUES(?)").run(
        familyLinkExtension,
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const linkSourcesExtension = "2026-10-family-link-sources";
  if (
    !db
      .prepare("SELECT 1 FROM migrations WHERE id=?")
      .get(linkSourcesExtension) ||
    !tableHasColumn(db, "relations", "sources")
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!tableHasColumn(db, "relations", "sources"))
        db.exec(
          "ALTER TABLE relations ADD COLUMN sources TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(sources) AND json_type(sources)='array')",
        );
      db.prepare("INSERT OR IGNORE INTO migrations(id) VALUES(?)").run(
        linkSourcesExtension,
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const linkConfidenceExtension = "2026-10-family-link-confidence";
  if (
    !db
      .prepare("SELECT 1 FROM migrations WHERE id=?")
      .get(linkConfidenceExtension) ||
    !tableHasColumn(db, "relations", "confidence")
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!tableHasColumn(db, "relations", "confidence"))
        db.exec(
          "ALTER TABLE relations ADD COLUMN confidence TEXT CHECK(confidence IS NULL OR (type NOT IN ('parent','spouse') AND confidence IN ('confirmed','probable','tentative','conflicting','unknown')))",
        );
      db.prepare("INSERT OR IGNORE INTO migrations(id) VALUES(?)").run(
        linkConfidenceExtension,
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const parentConfidenceExtension = "2026-10-parent-confidence";
  if (
    !db
      .prepare("SELECT 1 FROM migrations WHERE id=?")
      .get(parentConfidenceExtension)
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const oldSql = String(
        db
          .prepare(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='relations'",
          )
          .get()?.sql || "",
      )
        .replace(/\s+/g, " ")
        .toLowerCase();
      const columns = db
        .prepare("PRAGMA table_info(relations)")
        .all()
        .map((row) => String(row.name));
      const indexes = db
        .prepare("PRAGMA index_list(relations)")
        .all()
        .map((row) => String(row.name));
      const triggers = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='relations'",
        )
        .all();
      if (
        !oldSql.includes(
          "confidence text check(confidence is null or (type not in ('parent','spouse') and confidence in ('confirmed','probable','tentative','conflicting','unknown')))",
        ) ||
        columns.join(",") !==
          "id,source,target,type,note,twin_kind,created_by,sources,confidence" ||
        indexes.some(
          (name) =>
            name !== "relations_target" &&
            !name.startsWith("sqlite_autoindex_relations_"),
        ) ||
        triggers.length
      )
        throw new Error(
          "Unexpected relations schema before parent confidence migration",
        );
      db.exec(`
        CREATE TABLE relations_parent_confidence (
          id TEXT PRIMARY KEY,
          source TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
          target TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
          type TEXT NOT NULL CHECK(type IN ('parent','spouse','adoptive_parent','foster_parent','presumed_parent','step_parent','godparent','nurse','sworn_sibling','guardian','twin')),
          note TEXT NOT NULL DEFAULT '',
          twin_kind TEXT CHECK(twin_kind IS NULL OR (type='twin' AND twin_kind IN ('identical','fraternal','unknown'))),
          created_by TEXT,
          sources TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(sources) AND json_type(sources)='array'),
          confidence TEXT CHECK(confidence IS NULL OR (type<>'spouse' AND confidence IN ('confirmed','probable','tentative','conflicting','unknown'))),
          CHECK(source<>target),
          UNIQUE(source,target,type)
        ) STRICT;
        INSERT INTO relations_parent_confidence(id,source,target,type,note,twin_kind,created_by,sources,confidence)
          SELECT id,source,target,type,note,twin_kind,created_by,sources,confidence FROM relations;
        DROP TABLE relations;
        ALTER TABLE relations_parent_confidence RENAME TO relations;
        CREATE INDEX relations_target ON relations(target);
        CREATE TRIGGER protect_parent_evidence_delete BEFORE DELETE ON relations
          WHEN OLD.type='parent' AND (OLD.sources<>'[]' OR OLD.confidence IS NOT NULL)
          BEGIN
            SELECT RAISE(ABORT,'Unsupported writer for parent evidence')
              WHERE NOT EXISTS (SELECT 1 FROM pragma_function_list
                WHERE name='drevo_parent_evidence_writer' AND narg=0);
          END;
        CREATE TRIGGER protect_parent_evidence_update BEFORE UPDATE ON relations
          WHEN OLD.type='parent' AND (OLD.sources<>'[]' OR OLD.confidence IS NOT NULL)
            AND (NEW.source<>OLD.source OR NEW.target<>OLD.target OR NEW.type<>OLD.type
              OR NEW.sources<>OLD.sources OR NEW.confidence IS NOT OLD.confidence)
          BEGIN
            SELECT RAISE(ABORT,'Unsupported writer for parent evidence')
              WHERE NOT EXISTS (SELECT 1 FROM pragma_function_list
                WHERE name='drevo_parent_evidence_writer' AND narg=0);
          END;
      `);
      if (db.prepare("PRAGMA foreign_key_check").all().length)
        throw new Error("Нарушены связи после обновления оценки родительства");
      db.prepare("INSERT INTO migrations(id) VALUES(?)").run(
        parentConfidenceExtension,
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  // Nullable columns remain readable by the previous release. Its relation
  // writer cannot change an annotated parent edge after the guard below.
  const visitsExtension = "2026-09-user-last-visit";
  if (!db.prepare("SELECT 1 FROM migrations WHERE id=?").get(visitsExtension)) {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!tableHasColumn(db, "users", "last_visit_at"))
        db.exec("ALTER TABLE users ADD COLUMN last_visit_at TEXT");
      db.prepare("INSERT INTO migrations(id) VALUES(?)").run(visitsExtension);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const shareActivityExtension = "2026-09-share-last-visit";
  if (
    !db
      .prepare("SELECT 1 FROM migrations WHERE id=?")
      .get(shareActivityExtension)
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS share_link_activity (
          share_id TEXT PRIMARY KEY REFERENCES share_links(id) ON DELETE CASCADE,
          last_visited_at TEXT NOT NULL
        ) STRICT;
      `);
      db.prepare("INSERT INTO migrations(id) VALUES(?)").run(
        shareActivityExtension,
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const extension = "2026-09-access-media-index-face-provenance";
  if (!db.prepare("SELECT 1 FROM migrations WHERE id=?").get(extension)) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`
        ALTER TABLE users ADD COLUMN approved INTEGER NOT NULL DEFAULT 1 CHECK(approved IN (0,1));
        ALTER TABLE face_descriptors ADD COLUMN created_by TEXT;
        ALTER TABLE face_descriptors ADD COLUMN source_photo_id TEXT REFERENCES photos(id) ON DELETE CASCADE;
        ALTER TABLE face_descriptors ADD COLUMN model TEXT NOT NULL DEFAULT 'face-api-1.7.15';
        CREATE TABLE oauth_transactions (
          state_hash TEXT PRIMARY KEY,
          verifier TEXT NOT NULL,
          expires_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX oauth_transactions_expiry ON oauth_transactions(expires_at);
      `);
      db.prepare("INSERT INTO migrations(id) VALUES(?)").run(extension);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  if (
    db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='photo_tags'",
      )
      .get()
  )
    db.exec(
      "CREATE INDEX IF NOT EXISTS photo_tags_photo ON photo_tags(photo_id)",
    );
  if (
    tableHasColumn(db, "face_descriptors", "source_tag_id") &&
    tableHasColumn(db, "face_descriptors", "source_photo_id")
  )
    db.exec(`
      DROP TRIGGER IF EXISTS face_descriptor_tag_person_update;
      DROP TRIGGER IF EXISTS face_descriptor_tag_update;
      CREATE TRIGGER face_descriptor_tag_update
      AFTER UPDATE OF person_id, photo_id ON photo_tags
      BEGIN
        UPDATE face_descriptors
           SET person_id=NEW.person_id,
               source_photo_id=NEW.photo_id
         WHERE source_tag_id=NEW.id;
      END;
    `);
  const workflowExtension = "2026-09-persistent-workflow-stages";
  if (
    !db.prepare("SELECT 1 FROM migrations WHERE id=?").get(workflowExtension)
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`
        CREATE TABLE workflow_stages (
          token TEXT PRIMARY KEY,
          kind TEXT NOT NULL CHECK(kind IN ('gedcom','restore','drevo')),
          actor_id TEXT NOT NULL,
          revision INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          data TEXT NOT NULL CHECK(json_valid(data)),
          directory TEXT,
          UNIQUE(kind, actor_id)
        ) STRICT;
        CREATE INDEX workflow_stages_expiry ON workflow_stages(expires_at);
      `);
      db.prepare("INSERT INTO migrations(id) VALUES(?)").run(workflowExtension);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const stagesSql = String(
    db
      .prepare(
        "SELECT sql FROM sqlite_schema WHERE type='table' AND name='workflow_stages'",
      )
      .get()?.sql || "",
  );
  if (stagesSql && !stagesSql.includes("'drevo'")) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`
        CREATE TABLE workflow_stages_v2 (
          token TEXT PRIMARY KEY,
          kind TEXT NOT NULL CHECK(kind IN ('gedcom','restore','drevo')),
          actor_id TEXT NOT NULL,
          revision INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          data TEXT NOT NULL CHECK(json_valid(data)),
          directory TEXT,
          UNIQUE(kind, actor_id)
        ) STRICT;
        INSERT INTO workflow_stages_v2 SELECT * FROM workflow_stages;
        DROP TABLE workflow_stages;
        ALTER TABLE workflow_stages_v2 RENAME TO workflow_stages;
        CREATE INDEX workflow_stages_expiry ON workflow_stages(expires_at);
      `);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const identityExtension = "2026-09-user-tree-identity-and-scope";
  if (
    !db.prepare("SELECT 1 FROM migrations WHERE id=?").get(identityExtension)
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`
        ALTER TABLE users ADD COLUMN person_id TEXT REFERENCES people(id) ON DELETE SET NULL;
        ALTER TABLE users ADD COLUMN tree_access TEXT NOT NULL DEFAULT 'all'
          CHECK(tree_access IN ('all','common_ancestors'));
        CREATE UNIQUE INDEX users_person_id ON users(person_id) WHERE person_id IS NOT NULL;
      `);
      db.prepare("INSERT INTO migrations(id) VALUES(?)").run(identityExtension);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const storageExtension = "2026-09-upload-reservations-and-media-indexes";
  if (
    !db.prepare("SELECT 1 FROM migrations WHERE id=?").get(storageExtension)
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`
    CREATE TABLE IF NOT EXISTS document_upload_requests (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      started_ms INTEGER NOT NULL,
      expires_ms INTEGER NOT NULL,
      reserved_bytes INTEGER NOT NULL CHECK(reserved_bytes>=0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS document_upload_requests_user ON document_upload_requests(user_id,started_ms);
    CREATE INDEX IF NOT EXISTS media_photo_url ON photos(json_extract(data,'$.url'));
    CREATE INDEX IF NOT EXISTS media_person_photo ON people(json_extract(data,'$.photo'));
  `);
      db.prepare("INSERT INTO migrations(id) VALUES(?)").run(storageExtension);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const backupExtension = "2026-09-managed-backups";
  if (!db.prepare("SELECT 1 FROM migrations WHERE id=?").get(backupExtension)) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(
        [
          "CREATE TABLE backup_settings (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL CHECK(json_valid(data)), next_run INTEGER NOT NULL) STRICT;",
          "CREATE TABLE backup_catalog (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, data TEXT NOT NULL CHECK(json_valid(data))) STRICT;",
          "CREATE INDEX backup_catalog_date ON backup_catalog(created_at DESC);",
          "CREATE TABLE backup_job (id INTEGER PRIMARY KEY CHECK(id=1), owner TEXT NOT NULL, actor_id TEXT NOT NULL, lease_until INTEGER NOT NULL, data TEXT NOT NULL CHECK(json_valid(data))) STRICT;",
        ].join("\n"),
      );
      db.prepare("INSERT INTO migrations(id) VALUES(?)").run(backupExtension);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const mediaGrantExtension = "2026-09-media-upload-provenance";
  if (
    !db.prepare("SELECT 1 FROM migrations WHERE id=?").get(mediaGrantExtension)
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`CREATE TABLE media_upload_grants (
        url TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        expires_ms INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX media_upload_grants_expiry ON media_upload_grants(expires_ms);`);
      db.prepare("INSERT INTO migrations(id) VALUES(?)").run(
        mediaGrantExtension,
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const mediaOriginalsExtension = "2026-09-media-originals";
  if (
    !db
      .prepare("SELECT 1 FROM migrations WHERE id=?")
      .get(mediaOriginalsExtension)
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`CREATE TABLE media_originals (
        url TEXT PRIMARY KEY,
        size_bytes INTEGER NOT NULL CHECK(size_bytes>0),
        uploaded_by TEXT,
        created_at TEXT NOT NULL
      ) STRICT;`);
      db.prepare("INSERT INTO migrations(id) VALUES(?)").run(
        mediaOriginalsExtension,
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const mediaUsageExtension = "2026-10-media-storage-usage";
  if (
    !db.prepare("SELECT 1 FROM migrations WHERE id=?").get(mediaUsageExtension)
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`CREATE TABLE media_storage_usage (
        id INTEGER PRIMARY KEY CHECK(id=1),
        files INTEGER NOT NULL CHECK(files>=0),
        bytes INTEGER NOT NULL CHECK(bytes>=0)
      ) STRICT;
      INSERT INTO media_storage_usage SELECT 1,count(*),coalesce(sum(size_bytes),0) FROM media_originals;
      CREATE TRIGGER media_usage_insert AFTER INSERT ON media_originals BEGIN
        UPDATE media_storage_usage SET files=files+1,bytes=bytes+NEW.size_bytes WHERE id=1;
      END;
      CREATE TRIGGER media_usage_delete AFTER DELETE ON media_originals BEGIN
        UPDATE media_storage_usage SET files=files-1,bytes=bytes-OLD.size_bytes WHERE id=1;
      END;
      CREATE TRIGGER media_usage_update AFTER UPDATE OF size_bytes ON media_originals BEGIN
        UPDATE media_storage_usage SET bytes=bytes+NEW.size_bytes-OLD.size_bytes WHERE id=1;
      END;`);
      db.prepare("INSERT INTO migrations(id) VALUES(?)").run(
        mediaUsageExtension,
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const discussionExtension = "2026-09-person-discussions";
  if (
    !db.prepare("SELECT 1 FROM migrations WHERE id=?").get(discussionExtension)
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`
        CREATE TABLE person_comments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
          author_id TEXT NOT NULL,
          author_name TEXT NOT NULL DEFAULT '',
          created_ms INTEGER NOT NULL,
          text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 2000)
        ) STRICT;
        CREATE INDEX person_comments_person ON person_comments(person_id,id DESC);
      `);
      db.prepare("INSERT INTO migrations(id) VALUES(?)").run(
        discussionExtension,
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  if (!tableHasColumn(db, "person_comments", "author_name")) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(
        "ALTER TABLE person_comments ADD COLUMN author_name TEXT NOT NULL DEFAULT ''",
      );
      db.exec(
        "UPDATE person_comments SET author_name=COALESCE((SELECT name FROM users WHERE users.id=person_comments.author_id),'')",
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  if (!tableHasColumn(db, "person_comments", "updated_ms")) {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!tableHasColumn(db, "person_comments", "updated_ms"))
        db.exec(
          "ALTER TABLE person_comments ADD COLUMN updated_ms INTEGER CHECK(updated_ms IS NULL OR updated_ms > created_ms)",
        );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  if (!tableHasColumn(db, "person_comments", "attachments")) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const sequence = Number(
        db
          .prepare(
            "SELECT seq FROM sqlite_sequence WHERE name='person_comments'",
          )
          .get()?.seq || 0,
      );
      db.exec(`CREATE TABLE person_comments_with_files (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        author_id TEXT NOT NULL, author_name TEXT NOT NULL DEFAULT '',
        created_ms INTEGER NOT NULL,
        text TEXT NOT NULL CHECK(length(text) BETWEEN 0 AND 2000),
        updated_ms INTEGER CHECK(updated_ms IS NULL OR updated_ms > created_ms),
        attachments TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(attachments) AND json_type(attachments)='array' AND json_array_length(attachments)<=8),
        CHECK(length(trim(text))>0 OR json_array_length(attachments)>0)
      ) STRICT;
      INSERT INTO person_comments_with_files(id,person_id,author_id,author_name,created_ms,text,updated_ms)
        SELECT id,person_id,author_id,author_name,created_ms,text,updated_ms FROM person_comments;
      DROP TABLE person_comments;
      ALTER TABLE person_comments_with_files RENAME TO person_comments;
      CREATE INDEX person_comments_person ON person_comments(person_id,id DESC);
      CREATE INDEX person_comments_author ON person_comments(author_id);`);
      db.prepare(
        "INSERT INTO sqlite_sequence(name,seq) SELECT 'person_comments',? WHERE NOT EXISTS(SELECT 1 FROM sqlite_sequence WHERE name='person_comments')",
      ).run(sequence);
      db.prepare(
        "UPDATE sqlite_sequence SET seq=MAX(seq,?) WHERE name='person_comments'",
      ).run(sequence);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  extendDiscussionText(db);
  const treePreferencesExtension = "2026-09-user-tree-preferences";
  if (
    !db
      .prepare("SELECT 1 FROM migrations WHERE id=?")
      .get(treePreferencesExtension)
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`
        CREATE TABLE user_tree_preferences (
          user_id TEXT PRIMARY KEY,
          reverse_timeline INTEGER NOT NULL CHECK(reverse_timeline IN (0,1)),
          card_variant TEXT NOT NULL CHECK(card_variant IN ('classic','portrait'))
        ) STRICT;
        INSERT INTO user_tree_preferences(user_id,reverse_timeline,card_variant)
          SELECT u.id,t.reverse_timeline,'portrait'
          FROM users u CROSS JOIN tree_settings t WHERE t.id=1;
        INSERT INTO user_tree_preferences(user_id,reverse_timeline,card_variant)
          SELECT 'local',reverse_timeline,'portrait' FROM tree_settings WHERE id=1;
      `);
      db.prepare("INSERT INTO migrations(id) VALUES(?)").run(
        treePreferencesExtension,
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const treeColorExtension = "2026-09-user-tree-color-scheme";
  if (
    !db.prepare("SELECT 1 FROM migrations WHERE id=?").get(treeColorExtension)
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(
        "ALTER TABLE user_tree_preferences ADD COLUMN color_scheme TEXT NOT NULL DEFAULT 'warm' CHECK(color_scheme IN ('warm','white'))",
      );
      db.prepare("INSERT INTO migrations(id) VALUES(?)").run(
        treeColorExtension,
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const portraitCardsExtension = "2026-09-default-portrait-cards";
  if (!tableHasColumn(db, "user_tree_preferences", "fragment_threshold"))
    db.exec(
      "ALTER TABLE user_tree_preferences ADD COLUMN fragment_threshold INTEGER CHECK(fragment_threshold IS NULL OR fragment_threshold=0 OR fragment_threshold BETWEEN 100 AND 10000)",
    );
  if (!tableHasColumn(db, "user_tree_preferences", "generation_limits"))
    db.exec(
      "ALTER TABLE user_tree_preferences ADD COLUMN generation_limits TEXT CHECK(generation_limits IS NULL OR json_valid(generation_limits))",
    );
  if (!tableHasColumn(db, "user_tree_preferences", "presentation"))
    db.exec(
      "ALTER TABLE user_tree_preferences ADD COLUMN presentation TEXT NOT NULL DEFAULT 'flat' CHECK(presentation IN ('flat','depth'))",
    );
  if (!tableHasColumn(db, "user_tree_preferences", "animate_on_load"))
    db.exec(
      "ALTER TABLE user_tree_preferences ADD COLUMN animate_on_load INTEGER NOT NULL DEFAULT 1 CHECK(animate_on_load IN (0,1))",
    );
  if (
    !db
      .prepare("SELECT 1 FROM migrations WHERE id=?")
      .get(portraitCardsExtension)
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(
        "UPDATE user_tree_preferences SET card_variant='portrait' WHERE card_variant='classic'",
      );
      db.prepare("INSERT INTO migrations(id) VALUES(?)").run(
        portraitCardsExtension,
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  db.exec(`CREATE TABLE IF NOT EXISTS vk_auth_settings (
    id INTEGER PRIMARY KEY CHECK(id=1),
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
    client_id TEXT NOT NULL
  ) STRICT;`);
  const webSearchExtension = "2026-09-web-search";
  if (
    !db.prepare("SELECT 1 FROM migrations WHERE id=?").get(webSearchExtension)
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(
        "ALTER TABLE research_resources ADD COLUMN ai_search TEXT CHECK(ai_search IS NULL OR json_valid(ai_search))",
      );
      db.exec(
        "ALTER TABLE ai_settings ADD COLUMN web_search_enabled INTEGER CHECK(web_search_enabled IS NULL OR web_search_enabled IN (0,1))",
      );
      db.prepare("INSERT INTO migrations(id) VALUES(?)").run(
        webSearchExtension,
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const profilesExtension = "2026-09-ai-role-profiles";
  if (
    !db.prepare("SELECT 1 FROM migrations WHERE id=?").get(profilesExtension)
  ) {
    // SQLite cannot alter a CHECK constraint. Rebuild only users, keeping all
    // columns/indexes and the original table name used by foreign keys.
    const foreignKeys = Number(
      db.prepare("PRAGMA foreign_keys").get()?.foreign_keys,
    );
    db.exec("PRAGMA foreign_keys=OFF");
    db.exec("BEGIN IMMEDIATE");
    try {
      const sql = String(
        db
          .prepare(
            "SELECT sql FROM sqlite_schema WHERE type='table' AND name='users'",
          )
          .get()!.sql,
      );
      if (!sql.includes("'researcher'")) {
        const indexes = db
          .prepare(
            "SELECT sql FROM sqlite_schema WHERE tbl_name='users' AND type IN ('index','trigger') AND sql IS NOT NULL",
          )
          .all();
        db.exec(
          sql
            .replace(
              /CREATE TABLE\s+(?:IF NOT EXISTS\s+)?["`]?users["`]?/i,
              "CREATE TABLE users_with_researcher",
            )
            .replace(
              /CHECK\s*\(\s*role\s+IN\s*\(\s*'admin'\s*,\s*'relative'\s*,\s*'reader'\s*\)\s*\)/i,
              "CHECK(role IN ('admin','researcher','relative','reader'))",
            ),
        );
        db.exec(
          "INSERT INTO users_with_researcher SELECT * FROM users; DROP TABLE users; ALTER TABLE users_with_researcher RENAME TO users;",
        );
        for (const index of indexes) db.exec(String(index.sql));
      }
      db.exec(
        "ALTER TABLE ai_settings ADD COLUMN role_profiles TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(role_profiles))",
      );
      if (db.prepare("PRAGMA foreign_key_check").all().length)
        throw new Error("Нарушены связи при обновлении ролей пользователей");
      db.prepare("INSERT INTO migrations(id) VALUES(?)").run(profilesExtension);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    } finally {
      db.exec(`PRAGMA foreign_keys=${foreignKeys ? "ON" : "OFF"}`);
    }
  }
  const annotationExtension = "2026-09-document-annotations";
  if (
    !db.prepare("SELECT 1 FROM migrations WHERE id=?").get(annotationExtension)
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(
        "ALTER TABLE documents ADD COLUMN annotations TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(annotations) AND json_type(annotations)='array')",
      );
      db.prepare("INSERT INTO migrations(id) VALUES(?)").run(
        annotationExtension,
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const documentExtension = "2026-09-document-metadata";
  if (
    !db.prepare("SELECT 1 FROM migrations WHERE id=?").get(documentExtension)
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const name of [
        "document_type",
        "document_date",
        "place",
        "description",
        "provenance",
      ])
        if (!tableHasColumn(db, "documents", name))
          db.exec(
            `ALTER TABLE documents ADD COLUMN ${name} TEXT NOT NULL DEFAULT ''`,
          );
      db.prepare("INSERT INTO migrations(id) VALUES(?)").run(documentExtension);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const documentLinksExtension = "2026-10-document-events-pages";
  if (
    !db
      .prepare("SELECT 1 FROM migrations WHERE id=?")
      .get(documentLinksExtension)
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!tableHasColumn(db, "documents", "event_links"))
        db.exec(
          "ALTER TABLE documents ADD COLUMN event_links TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(event_links) AND json_type(event_links)='array')",
        );
      if (!tableHasColumn(db, "documents", "pages"))
        db.exec(
          "ALTER TABLE documents ADD COLUMN pages TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(pages) AND json_type(pages)='array')",
        );
      db.prepare("INSERT INTO migrations(id) VALUES(?)").run(
        documentLinksExtension,
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  if (!tableHasColumn(db, "ai_settings", "code_interpreter_enabled"))
    db.exec(
      "ALTER TABLE ai_settings ADD COLUMN code_interpreter_enabled INTEGER NOT NULL DEFAULT 0 CHECK(code_interpreter_enabled IN (0,1))",
    );
  const publishedPeopleExtension = "2026-09-published-people";
  if (
    !db
      .prepare("SELECT 1 FROM migrations WHERE id=?")
      .get(publishedPeopleExtension)
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`CREATE TABLE published_people (
        person_id TEXT PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE,
        published_at TEXT NOT NULL,
        published_by TEXT NOT NULL
      ) STRICT;`);
      db.prepare("INSERT INTO migrations(id) VALUES(?)").run(
        publishedPeopleExtension,
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const publicationFieldsExtension = "2026-09-publication-fields";
  if (
    !db
      .prepare("SELECT 1 FROM migrations WHERE id=?")
      .get(publicationFieldsExtension)
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const field of [
        "birth_year_visible",
        "death_year_visible",
        "birth_place_visible",
        "death_place_visible",
        "birth_surname_visible",
      ] as const) {
        const defaultValue = field === "birth_surname_visible" ? 0 : 1;
        db.exec(
          `ALTER TABLE published_people ADD COLUMN ${field} INTEGER NOT NULL DEFAULT ${defaultValue} CHECK(${field} IN (0,1))`,
        );
      }
      db.prepare("INSERT INTO migrations(id) VALUES(?)").run(
        publicationFieldsExtension,
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const revokeIneligiblePublication = "2026-10-revoke-ineligible-publication";
  if (
    !db
      .prepare("SELECT 1 FROM migrations WHERE id=?")
      .get(revokeIneligiblePublication)
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`CREATE TRIGGER discovery_revoke_ineligible_publication
        AFTER UPDATE OF data ON people
        WHEN OLD.data IS NOT NEW.data AND (
          NOT (json_extract(OLD.data,'$.deceased') = 1 OR
            COALESCE(json_extract(OLD.data,'$.death'),'') <> '') OR
          NOT (json_extract(NEW.data,'$.deceased') = 1 OR
            COALESCE(json_extract(NEW.data,'$.death'),'') <> '')
        )
        BEGIN
          DELETE FROM published_people WHERE person_id=NEW.id;
        END`);
      db.exec(`DELETE FROM published_people WHERE EXISTS (
        SELECT 1 FROM people WHERE people.id=published_people.person_id
          AND NOT (json_extract(people.data,'$.deceased') = 1 OR
            COALESCE(json_extract(people.data,'$.death'),'') <> '')
      )`);
      db.prepare("INSERT INTO migrations(id) VALUES(?)").run(
        revokeIneligiblePublication,
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  initializeSqliteAiChatCursors(db);
  const branchRootsExtension = "2026-12-member-branch-roots";
  if (!db.prepare("SELECT 1 FROM migrations WHERE id=?").get(branchRootsExtension)) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`
        ALTER TABLE users ADD COLUMN branch_root_ids TEXT NOT NULL DEFAULT '[]'
          CHECK(json_valid(branch_root_ids) AND json_type(branch_root_ids)='array' AND json_array_length(branch_root_ids)<=100);
        CREATE TRIGGER revoke_deleted_branch_root AFTER DELETE ON people BEGIN
          UPDATE users SET branch_root_ids=(
            SELECT json_group_array(value) FROM json_each(users.branch_root_ids) WHERE value<>OLD.id
          ) WHERE EXISTS (SELECT 1 FROM json_each(users.branch_root_ids) WHERE value=OLD.id);
        END;
      `);
      db.prepare("INSERT INTO migrations(id) VALUES(?)").run(branchRootsExtension);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  db.exec(personalResearchSchema);
  db.exec(`CREATE TRIGGER IF NOT EXISTS remove_personal_research_after_user
    AFTER DELETE ON users BEGIN
      DELETE FROM personal_bookmarks WHERE user_id=OLD.id;
      DELETE FROM personal_people_filters WHERE user_id=OLD.id;
    END`);
  if (!db.prepare("PRAGMA table_info(ai_usage)").all().some((column) => column.name === "reserved_tokens"))
    db.exec("ALTER TABLE ai_usage ADD COLUMN reserved_tokens INTEGER NOT NULL DEFAULT 0 CHECK(reserved_tokens>=0)");
  if (!db.prepare("PRAGMA table_info(ai_usage)").all().some((column) => column.name === "uncertain_tokens"))
    db.exec("ALTER TABLE ai_usage ADD COLUMN uncertain_tokens INTEGER NOT NULL DEFAULT 0 CHECK(uncertain_tokens>=0)");
}


/** Kept alongside the PostgreSQL cursor migration; call inside schema startup. */
function initializeSqliteAiChatCursors(db: DatabaseSync) {
  const migration = "2026-10-ai-chat-message-cursors";
  if (db.prepare("SELECT 1 FROM migrations WHERE id=?").get(migration)) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(`ALTER TABLE ai_chats ADD COLUMN messages_version INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE ai_chat_messages ADD COLUMN change_version INTEGER NOT NULL DEFAULT 0;
      UPDATE ai_chat_messages SET change_version=id;
      UPDATE ai_chats SET messages_version=COALESCE((SELECT max(change_version) FROM ai_chat_messages WHERE chat_id=ai_chats.id),0);
      CREATE INDEX ai_chat_messages_change_cursor ON ai_chat_messages(chat_id,change_version,id);
      CREATE TRIGGER ai_message_insert_cursor AFTER INSERT ON ai_chat_messages BEGIN
        UPDATE ai_chats SET messages_version=messages_version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=NEW.chat_id;
        UPDATE ai_chat_messages SET change_version=(SELECT messages_version FROM ai_chats WHERE id=NEW.chat_id) WHERE id=NEW.id;
      END;
      CREATE TRIGGER ai_message_update_cursor AFTER UPDATE OF content,data,role ON ai_chat_messages BEGIN
        UPDATE ai_chats SET messages_version=messages_version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=NEW.chat_id;
        UPDATE ai_chat_messages SET change_version=(SELECT messages_version FROM ai_chats WHERE id=NEW.chat_id) WHERE id=NEW.id;
      END;
      CREATE TRIGGER ai_proposal_status_cursor AFTER UPDATE OF status ON research_suggestions WHEN NEW.status<>OLD.status BEGIN
        UPDATE ai_chat_messages SET data=json_set(data,'$.suggestionStatuses',
          json_patch(COALESCE(json_extract(data,'$.suggestionStatuses'),'{}'),json_object(NEW.id,NEW.status)))
        WHERE EXISTS (SELECT 1 FROM json_each(ai_chat_messages.data,'$.suggestionIds') WHERE value=NEW.id);
      END;`);
    db.prepare("INSERT INTO migrations(id) VALUES(?)").run(migration);
    db.exec("COMMIT");
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}
