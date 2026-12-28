import type { Database } from 'bun:sqlite'
import { compareGroups, type VersionGroup } from '../services/versions.ts'

export type EventType = 'release' | 'screenshot' | 'alert'
/** Présentation du message Discord : embed classique ou carte (Components V2). */
export type MessageFormat = 'embed' | 'card'
export type ArtifactKind = 'screenshot' | 'release_note'

export interface Guild {
  guild_id: string
  name: string
  updated_at: string
}

export interface Subscription {
  id: string
  guild_id: string
  channel_id: string
  project_slug: string
  event_type: EventType
  ping_role_id: string | null
  enabled: boolean
  template_json: string | null
  format: MessageFormat
}

export interface Artifact {
  id: string
  project_slug: string
  kind: ArtifactKind
  version: string
  commit_sha: string | null
  title: string | null
  file_path: string
  mime_type: string
  size_bytes: number
  created_at: string
}

export interface ApiKey {
  id: string
  name: string
  key_hash: string
  scopes_json: string
  revoked_at: string | null
  created_at: string
}

export interface Session {
  id: string
  user_id: string
  username: string
  avatar: string | null
  access_token: string
  expires_at: string
}

export type SubscriptionInput = Omit<Subscription, 'id' | 'guild_id' | 'ping_role_id' | 'template_json' | 'format'> & {
  id?: string | undefined
  ping_role_id?: string | null | undefined
  template_json?: string | null | undefined
  format?: MessageFormat | undefined
}

type SubscriptionRow = Omit<Subscription, 'enabled'> & { enabled: number }
const toSubscription = (row: SubscriptionRow): Subscription => ({ ...row, enabled: row.enabled === 1 })

export interface ArtifactFilter {
  project_slug?: string | undefined
  kind?: ArtifactKind | undefined
  version?: string | undefined
  /** `recent` (défaut) : date décroissante ; `project` : par projet, puis par version. */
  sort?: 'recent' | 'project' | undefined
  limit: number
  offset: number
}

export interface GitHubAppRow {
  app_id: number
  slug: string
  client_id: string
  pem: string
  created_at: string
}

export interface GitHubLink {
  repo_full_name: string
  installation_id: number
  project_slug: string
  api_key_id: string
  pr_url: string | null
  created_at: string
}

export const createRepo = (db: Database) => ({
  db,

  // ── guilds ────────────────────────────────────────────────────────────────
  upsertGuild(guildId: string, name: string): void {
    db.query(
      `INSERT INTO guilds (guild_id, name, updated_at) VALUES ($id, $name, CURRENT_TIMESTAMP)
       ON CONFLICT (guild_id) DO UPDATE SET name = excluded.name, updated_at = CURRENT_TIMESTAMP`,
    ).run({ id: guildId, name })
  },

  getGuild(guildId: string): Guild | null {
    return db.query('SELECT * FROM guilds WHERE guild_id = ?').get(guildId) as Guild | null
  },

  // ── subscriptions ─────────────────────────────────────────────────────────
  /** « * » d'abord, puis les projets dans l'ordre de branchement de leur dépôt, puis les autres par nom. */
  listSubscriptions(guildId: string): Subscription[] {
    const rows = db
      .query(
        `SELECT s.* FROM subscriptions s
         LEFT JOIN (SELECT project_slug, MIN(created_at) AS linked_at, MIN(rowid) AS link_rowid
                    FROM github_links GROUP BY project_slug) l ON l.project_slug = s.project_slug
         WHERE s.guild_id = ?
         ORDER BY s.project_slug <> '*', l.linked_at IS NULL, l.linked_at, l.link_rowid, s.project_slug, s.event_type`,
      )
      .all(guildId) as SubscriptionRow[]
    return rows.map(toSubscription)
  },

  listActiveSubscriptions(): Subscription[] {
    const rows = db.query('SELECT * FROM subscriptions WHERE enabled = 1').all() as SubscriptionRow[]
    return rows.map(toSubscription)
  },

  /** Remplace atomiquement l'ensemble des abonnements d'un serveur. */
  replaceSubscriptions(guildId: string, subs: SubscriptionInput[]): Subscription[] {
    const insert = db.query(
      `INSERT INTO subscriptions (id, guild_id, channel_id, project_slug, event_type, ping_role_id, enabled, template_json, format)
       VALUES ($id, $guild_id, $channel_id, $project_slug, $event_type, $ping_role_id, $enabled, $template_json, $format)`,
    )
    db.transaction(() => {
      db.query('DELETE FROM subscriptions WHERE guild_id = ?').run(guildId)
      for (const sub of subs) {
        insert.run({
          id: sub.id || crypto.randomUUID(),
          guild_id: guildId,
          channel_id: sub.channel_id,
          project_slug: sub.project_slug,
          event_type: sub.event_type,
          ping_role_id: sub.ping_role_id ?? null,
          enabled: sub.enabled ? 1 : 0,
          template_json: sub.template_json ?? null,
          format: sub.format ?? 'embed',
        })
      }
    })()
    return this.listSubscriptions(guildId)
  },

  // ── artifacts ─────────────────────────────────────────────────────────────
  insertArtifact(artifact: Omit<Artifact, 'created_at'>): Artifact {
    db.query(
      `INSERT INTO artifacts (id, project_slug, kind, version, commit_sha, title, file_path, mime_type, size_bytes)
       VALUES ($id, $project_slug, $kind, $version, $commit_sha, $title, $file_path, $mime_type, $size_bytes)`,
    ).run(artifact)
    return this.getArtifact(artifact.id)!
  },

  getArtifact(id: string): Artifact | null {
    return db.query('SELECT * FROM artifacts WHERE id = ?').get(id) as Artifact | null
  },

  listArtifacts(filter: ArtifactFilter): { items: Artifact[]; total: number } {
    const where: string[] = []
    const params: Record<string, string | number> = {}
    if (filter.project_slug) {
      where.push('project_slug = $project_slug')
      params.project_slug = filter.project_slug
    }
    if (filter.kind) {
      where.push('kind = $kind')
      params.kind = filter.kind
    }
    if (filter.version) {
      where.push('version = $version')
      params.version = filter.version
    }
    const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''
    const { total } = db.query(`SELECT COUNT(*) AS total FROM artifacts ${clause}`).get(params) as { total: number }

    if (filter.sort === 'project') {
      // SQLite ne sait pas ordonner des numéros de version : on trie les groupes ici, puis on ne lit
      // que les lignes des groupes qui recoupent la page demandée.
      const groups = db
        .query(
          `SELECT project_slug, version, COUNT(*) AS count, MAX(created_at) AS last_at
           FROM artifacts ${clause} GROUP BY project_slug, version`,
        )
        .all(params) as VersionGroup[]
      const rows = db.query(
        `SELECT * FROM artifacts WHERE project_slug = $project_slug AND version = $version ${filter.kind ? 'AND kind = $kind' : ''}
         ORDER BY kind, created_at DESC, rowid DESC LIMIT $limit OFFSET $offset`,
      )
      const items: Artifact[] = []
      let skip = filter.offset
      for (const { project_slug, version, count } of groups.sort(compareGroups)) {
        if (items.length >= filter.limit) break
        if (skip < count) {
          const kind: Record<string, string> = filter.kind ? { kind: filter.kind } : {}
          items.push(...(rows.all({ project_slug, version, ...kind, limit: filter.limit - items.length, offset: skip }) as Artifact[]))
        }
        skip = Math.max(0, skip - count)
      }
      return { items, total }
    }

    const items = db
      .query(`SELECT * FROM artifacts ${clause} ORDER BY created_at DESC, rowid DESC LIMIT $limit OFFSET $offset`)
      .all({ ...params, limit: filter.limit, offset: filter.offset }) as Artifact[]
    return { items, total }
  },

  /** Artefacts de la dernière version publiée d'un projet (toutes natures confondues). */
  latestArtifacts(projectSlug: string): Artifact[] {
    const last = db
      .query('SELECT version FROM artifacts WHERE project_slug = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
      .get(projectSlug) as { version: string } | null
    if (!last) return []
    return db
      .query('SELECT * FROM artifacts WHERE project_slug = ? AND version = ? ORDER BY created_at DESC, rowid DESC')
      .all(projectSlug, last.version) as Artifact[]
  },

  listProjects(): string[] {
    const rows = db.query('SELECT DISTINCT project_slug FROM artifacts ORDER BY project_slug').all() as {
      project_slug: string
    }[]
    return rows.map((r) => r.project_slug)
  },

  /** Supprime les artefacts plus vieux que `days` jours et renvoie leurs chemins. */
  purgeArtifactsOlderThan(days: number): string[] {
    const rows = db
      .query(`SELECT file_path FROM artifacts WHERE created_at < datetime('now', ?)`)
      .all(`-${days} days`) as { file_path: string }[]
    db.query(`DELETE FROM artifacts WHERE created_at < datetime('now', ?)`).run(`-${days} days`)
    return rows.map((r) => r.file_path)
  },

  // ── api keys ──────────────────────────────────────────────────────────────
  insertApiKey(key: Pick<ApiKey, 'id' | 'name' | 'key_hash' | 'scopes_json'>): void {
    db.query(
      'INSERT INTO api_keys (id, name, key_hash, scopes_json) VALUES ($id, $name, $key_hash, $scopes_json)',
    ).run(key)
  },

  findActiveApiKeyByHash(hash: string): ApiKey | null {
    return db
      .query('SELECT * FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL')
      .get(hash) as ApiKey | null
  },

  listApiKeys(): Omit<ApiKey, 'key_hash'>[] {
    return db
      .query('SELECT id, name, scopes_json, revoked_at, created_at FROM api_keys ORDER BY created_at')
      .all() as Omit<ApiKey, 'key_hash'>[]
  },

  revokeApiKey(id: string): boolean {
    return db.query('UPDATE api_keys SET revoked_at = CURRENT_TIMESTAMP WHERE id = ? AND revoked_at IS NULL').run(id)
      .changes > 0
  },

  // ── sessions ──────────────────────────────────────────────────────────────
  insertSession(session: Session): void {
    db.query(
      `INSERT INTO sessions (id, user_id, username, avatar, access_token, expires_at)
       VALUES ($id, $user_id, $username, $avatar, $access_token, $expires_at)`,
    ).run({ ...session })
  },

  getSession(id: string): Session | null {
    return db
      .query(`SELECT * FROM sessions WHERE id = ? AND expires_at > datetime('now')`)
      .get(id) as Session | null
  },

  deleteSession(id: string): void {
    db.query('DELETE FROM sessions WHERE id = ?').run(id)
  },

  purgeExpiredSessions(): void {
    db.query(`DELETE FROM sessions WHERE expires_at <= datetime('now')`).run()
  },

  // ── connecteur GitHub ─────────────────────────────────────────────────────
  getGitHubApp(): GitHubAppRow | null {
    return db.query('SELECT app_id, slug, client_id, pem, created_at FROM github_app WHERE id = 1').get() as GitHubAppRow | null
  },

  saveGitHubApp(app: Omit<GitHubAppRow, 'created_at'>): void {
    db.query(
      `INSERT INTO github_app (id, app_id, slug, client_id, pem) VALUES (1, $app_id, $slug, $client_id, $pem)
       ON CONFLICT (id) DO UPDATE SET app_id = excluded.app_id, slug = excluded.slug,
         client_id = excluded.client_id, pem = excluded.pem, created_at = datetime('now')`,
    ).run({ ...app })
  },

  deleteGitHubApp(): void {
    db.transaction(() => {
      db.query('DELETE FROM github_links').run()
      db.query('DELETE FROM github_app').run()
    })()
  },

  /** Dans l'ordre de branchement (rebrancher un dépôt ne change pas sa place). */
  listGitHubLinks(): GitHubLink[] {
    return db.query('SELECT * FROM github_links ORDER BY created_at, rowid').all() as GitHubLink[]
  },

  getGitHubLink(repoFullName: string): GitHubLink | null {
    return db.query('SELECT * FROM github_links WHERE repo_full_name = ?').get(repoFullName) as GitHubLink | null
  },

  upsertGitHubLink(link: Omit<GitHubLink, 'created_at'>): void {
    db.query(
      `INSERT INTO github_links (repo_full_name, installation_id, project_slug, api_key_id, pr_url)
       VALUES ($repo_full_name, $installation_id, $project_slug, $api_key_id, $pr_url)
       ON CONFLICT (repo_full_name) DO UPDATE SET installation_id = excluded.installation_id,
         project_slug = excluded.project_slug, api_key_id = excluded.api_key_id, pr_url = excluded.pr_url`,
    ).run({ ...link })
  },

  deleteGitHubLink(repoFullName: string): void {
    db.query('DELETE FROM github_links WHERE repo_full_name = ?').run(repoFullName)
  },
})

export type Repo = ReturnType<typeof createRepo>
