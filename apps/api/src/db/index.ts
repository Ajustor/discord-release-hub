import { Database } from 'bun:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

/**
 * Migrations versionnées via PRAGMA user_version.
 * Ne jamais modifier une migration publiée : en ajouter une nouvelle.
 */
const MIGRATIONS: string[] = [
  /* 1 — schéma initial */ `
  CREATE TABLE guilds (
    guild_id   TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE subscriptions (
    id            TEXT PRIMARY KEY,
    guild_id      TEXT NOT NULL REFERENCES guilds(guild_id) ON DELETE CASCADE,
    channel_id    TEXT NOT NULL,
    project_slug  TEXT NOT NULL,
    event_type    TEXT NOT NULL CHECK (event_type IN ('release', 'screenshot', 'alert')),
    ping_role_id  TEXT,
    enabled       INTEGER NOT NULL DEFAULT 1,
    template_json TEXT
  );
  CREATE INDEX idx_subscriptions_match ON subscriptions (project_slug, event_type, enabled);
  CREATE INDEX idx_subscriptions_guild ON subscriptions (guild_id);

  CREATE TABLE artifacts (
    id           TEXT PRIMARY KEY,
    project_slug TEXT NOT NULL,
    kind         TEXT NOT NULL CHECK (kind IN ('screenshot', 'release_note')),
    version      TEXT NOT NULL,
    commit_sha   TEXT,
    title        TEXT,
    file_path    TEXT NOT NULL,
    mime_type    TEXT NOT NULL,
    size_bytes   INTEGER NOT NULL,
    created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX idx_artifacts_project ON artifacts (project_slug, created_at DESC);

  CREATE TABLE api_keys (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    key_hash    TEXT NOT NULL UNIQUE,
    scopes_json TEXT NOT NULL DEFAULT '[]',
    revoked_at  DATETIME,
    created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE sessions (
    id            TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL,
    username      TEXT NOT NULL,
    avatar        TEXT,
    access_token  TEXT NOT NULL,
    expires_at    DATETIME NOT NULL,
    created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  `,
  // 2 — connecteur GitHub : l'app de l'instance (une ligne) et les dépôts branchés.
  `
  CREATE TABLE github_app (
    id          INTEGER PRIMARY KEY CHECK (id = 1),
    app_id      INTEGER NOT NULL,
    slug        TEXT NOT NULL,
    client_id   TEXT NOT NULL,
    pem         TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE github_links (
    repo_full_name  TEXT PRIMARY KEY,
    installation_id INTEGER NOT NULL,
    project_slug    TEXT NOT NULL,
    api_key_id      TEXT NOT NULL,
    pr_url          TEXT,
    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
  );
  `,
  // 3 — présentation des messages Discord : embed classique ou carte (Components V2).
  `ALTER TABLE subscriptions ADD COLUMN format TEXT NOT NULL DEFAULT 'embed' CHECK (format IN ('embed', 'card'));`,
]

export const openDatabase = (path: string): Database => {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new Database(path, { create: true, strict: true })
  db.exec('PRAGMA journal_mode = WAL;')
  db.exec('PRAGMA foreign_keys = ON;')
  db.exec('PRAGMA busy_timeout = 5000;')
  migrate(db)
  return db
}

const migrate = (db: Database): void => {
  const { user_version: current } = db.query('PRAGMA user_version').get() as { user_version: number }
  for (let version = current; version < MIGRATIONS.length; version++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[version]!)
      db.exec(`PRAGMA user_version = ${version + 1}`)
    })()
  }
}
