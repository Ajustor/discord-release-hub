import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { createApp } from '../src/app.ts'
import type { Config } from '../src/config.ts'
import { openDatabase } from '../src/db/index.ts'
import { createRepo } from '../src/db/repo.ts'
import type { GuildDirectory } from '../src/discord/types.ts'
import { createApiKey } from '../src/services/apikeys.ts'
import { createAuth, type DiscordOAuth, type DiscordUserGuild } from '../src/services/auth.ts'
import { createDispatcher, createSubscriptionCache, type OutgoingMessage } from '../src/services/dispatcher.ts'
import { createStorage } from '../src/services/storage.ts'
import { GitHubError, type GitHubApi } from '../src/services/github.ts'

export const GUILD = '111111111111111111'
export const OTHER_GUILD = '999999999999999999'
export const CHANNEL_A = '222222222222222222'
export const CHANNEL_B = '333333333333333333'
export const ROLE = '444444444444444444'
export const BASE = 'http://localhost'

export const createTestContext = (overrides: Partial<Config> = {}, directoryOverrides: Partial<GuildDirectory> = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'drh-test-'))
  const config: Config = {
    port: 0,
    publicUrl: 'https://hub.example.test',
    extraUrls: ['http://192.168.1.50:8080'],
    webhookPublicUrl: 'https://hooks.example.test',
    adminUserIds: [],
    dataDir: dir,
    sqlitePath: ':memory:',
    artifactsDir: join(dir, 'artifacts'),
    compressThresholdBytes: 8 * 1024 * 1024,
    retentionDays: 0,
    discord: { token: undefined, clientId: 'cid', clientSecret: 'secret', devGuildId: undefined },
    sessionTtlHours: 24,
    galleryPublic: true,
    maxBodyBytes: 50 * 1024 * 1024,
    ...overrides,
  }
  const repo = createRepo(openDatabase(config.sqlitePath))
  const storage = createStorage(config.artifactsDir)
  const cache = createSubscriptionCache(repo)
  const sent: OutgoingMessage[] = []
  const exchanges: string[] = []

  const userGuilds: DiscordUserGuild[] = [
    { id: GUILD, name: 'Serveur test', icon: null, owner: false, permissions: String(0x20) },
    { id: OTHER_GUILD, name: 'Sans droits', icon: null, owner: false, permissions: '0' },
  ]
  const oauth: DiscordOAuth = {
    authorizeUrl: (state, redirectUri) =>
      `https://discord.test/authorize?state=${state}&redirect_uri=${encodeURIComponent(redirectUri)}`,
    exchangeCode: async (_code, redirectUri) => {
      exchanges.push(redirectUri)
      return { access_token: 'token', expires_in: 7 * 86400 }
    },
    fetchUser: async () => ({ id: '555555555555555555', username: 'alice', avatar: null }),
    fetchUserGuilds: async () => userGuilds,
  }
  const directory: GuildDirectory = {
    isReady: () => true,
    hasGuild: (id) => id === GUILD || id === OTHER_GUILD,
    channels: () => [
      { id: CHANNEL_A, name: 'releases', type: 'text' },
      { id: CHANNEL_B, name: 'screens', type: 'text' },
    ],
    roles: () => [{ id: ROLE, name: 'Testeurs', color: 0 }],
    inviteUrl: () => 'https://discord.test/invite',
    ownerIds: () => ['555555555555555555'],
    ...directoryOverrides,
  }
  const auth = createAuth({ repo, oauth, sessionTtlHours: config.sessionTtlHours })
  const dispatcher = createDispatcher({
    cache,
    notifier: { send: async (m) => {
        sent.push(m)
        return undefined
      } },
    publicUrl: config.publicUrl,
  })
  // Faux GitHub : enregistre chaque appel ; `fail` fait échouer l'étape nommée (ex. 'setVariable').
  const github = {
    calls: [] as string[],
    secrets: {} as Record<string, string>,
    files: {} as Record<string, string>,
    fail: null as string | null,
    /** Contenu du workflow déjà présent sur la branche par défaut (dépôt déjà branché et PR fusionnée). */
    defaultBranchWorkflow: null as string | null,
  }
  const githubApi: GitHubApi = {
    convertManifest: async (code) => {
      github.calls.push(`convertManifest ${code}`)
      return { id: 42, slug: 'release-hub-test', client_id: 'Iv1.test', pem: 'PEM' }
    },
    listRepositories: async () => [{ full_name: 'o/r', installation_id: 7, default_branch: 'main', private: false }],
    installationClient: async (_app, installationId) => {
      const step = (name: string, detail: string) => {
        github.calls.push(`${name} ${detail}`.trim())
        if (github.fail && `${name} ${detail}`.startsWith(github.fail)) throw new GitHubError(403, `GitHub ${name} → 403 : interdit`)
      }
      github.calls.push(`installation ${installationId}`)
      return {
        getRepo: async () => ({ default_branch: 'main' }),
        getFile: async () => github.defaultBranchWorkflow,
        setSecret: async (_full, name, value) => {
          step('setSecret', name)
          github.secrets[name] = value
        },
        setVariable: async (_full, name, value) => step('setVariable', `${name}=${value}`),
        ensureBranch: async (_full, branch, from) => step('ensureBranch', `${branch} ${from}`),
        putFile: async (_full, _branch, path, content) => {
          step('putFile', path)
          github.files[path] = content
        },
        ensurePullRequest: async () => {
          step('ensurePullRequest', '')
          return 'https://github.com/o/r/pull/1'
        },
      }
    },
  }
  const context = { config, repo, storage, cache, dispatcher, auth, directory, github: githubApi }
  const app = createApp(context)
  const { key } = createApiKey(repo, 'ci')

  return {
    app,
    context,
    github,
    repo,
    storage,
    sent,
    exchanges,
    apiKey: key,
    config,
    /** Crée une session et renvoie le header Cookie correspondant. */
    async login(): Promise<string> {
      const session = await auth.login('code', `${config.publicUrl}/api/auth/callback`)
      return `drh_session=${session.id}`
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

export const png = async (width = 32, height = 32, color = { r: 255, g: 0, b: 0 }): Promise<Uint8Array> =>
  new Uint8Array(
    await sharp({ create: { width, height, channels: 3, background: color } })
      .png()
      .toBuffer(),
  )

export const ingestForm = (fields: Record<string, string>, files: { name: string; data: Uint8Array; type?: string }[] = []) => {
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) form.append(k, v)
  for (const f of files) form.append('files[]', new File([f.data], f.name, { type: f.type ?? 'image/png' }))
  return form
}
