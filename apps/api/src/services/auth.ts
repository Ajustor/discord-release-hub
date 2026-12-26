import type { Repo, Session } from '../db/repo.ts'

const DISCORD_API = 'https://discord.com/api/v10'

/** Permissions Discord (bitfield). */
const ADMINISTRATOR = 0x8n
const MANAGE_GUILD = 0x20n

export interface DiscordUserGuild {
  id: string
  name: string
  icon: string | null
  owner: boolean
  permissions: string
}

export interface DiscordUser {
  id: string
  username: string
  global_name?: string | null
  avatar: string | null
}

/** Accès à l'API OAuth2 de Discord — remplaçable en test. */
export interface DiscordOAuth {
  authorizeUrl(state: string, redirectUri: string): string
  exchangeCode(code: string, redirectUri: string): Promise<{ access_token: string; expires_in: number }>
  fetchUser(accessToken: string): Promise<DiscordUser>
  fetchUserGuilds(accessToken: string): Promise<DiscordUserGuild[]>
}

export const createDiscordOAuth = (opts: {
  clientId: string
  clientSecret: string
}): DiscordOAuth => {
  const get = async <T>(path: string, accessToken: string): Promise<T> => {
    const res = await fetch(`${DISCORD_API}${path}`, { headers: { authorization: `Bearer ${accessToken}` } })
    if (!res.ok) throw new Error(`Discord ${path} → HTTP ${res.status}`)
    return (await res.json()) as T
  }

  return {
    authorizeUrl(state, redirectUri) {
      const params = new URLSearchParams({
        client_id: opts.clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'identify guilds',
        state,
        prompt: 'none',
      })
      return `https://discord.com/oauth2/authorize?${params}`
    },

    async exchangeCode(code, redirectUri) {
      const res = await fetch(`${DISCORD_API}/oauth2/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: opts.clientId,
          client_secret: opts.clientSecret,
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
        }),
      })
      if (!res.ok) throw new Error(`Échange du code OAuth2 refusé (HTTP ${res.status})`)
      return (await res.json()) as { access_token: string; expires_in: number }
    },

    fetchUser: (token) => get<DiscordUser>('/users/@me', token),
    fetchUserGuilds: (token) => get<DiscordUserGuild[]>('/users/@me/guilds', token),
  }
}

export const canManageGuild = (guild: DiscordUserGuild): boolean => {
  if (guild.owner) return true
  const perms = BigInt(guild.permissions)
  return (perms & ADMINISTRATOR) !== 0n || (perms & MANAGE_GUILD) !== 0n
}

export const SESSION_COOKIE = 'drh_session'
export const STATE_COOKIE = 'drh_oauth_state'

/** Cache court des serveurs d'un utilisateur : /users/@me/guilds est fortement limité en débit. */
const GUILDS_TTL_MS = 60_000

export const createAuth = (deps: { repo: Repo; oauth: DiscordOAuth | null; sessionTtlHours: number }) => {
  const guildCache = new Map<string, { at: number; guilds: DiscordUserGuild[] }>()

  return {
    oauth: deps.oauth,

    /** maxTtlHours : plafond supplémentaire (sessions ouvertes en HTTP sur le réseau local). */
    async login(code: string, redirectUri: string, maxTtlHours = Infinity): Promise<Session> {
      if (!deps.oauth) throw new Error('OAuth2 Discord non configuré')
      const token = await deps.oauth.exchangeCode(code, redirectUri)
      const user = await deps.oauth.fetchUser(token.access_token)
      const ttlSeconds = Math.min(token.expires_in, Math.min(deps.sessionTtlHours, maxTtlHours) * 3600)
      const session: Session = {
        id: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url'),
        user_id: user.id,
        username: user.global_name ?? user.username,
        avatar: user.avatar,
        access_token: token.access_token,
        expires_at: new Date(Date.now() + ttlSeconds * 1000).toISOString().replace('T', ' ').slice(0, 19),
      }
      deps.repo.insertSession(session)
      return session
    },

    session(id: string | undefined): Session | null {
      return id ? deps.repo.getSession(id) : null
    },

    logout(id: string): void {
      guildCache.delete(id)
      deps.repo.deleteSession(id)
    },

    async userGuilds(session: Session): Promise<DiscordUserGuild[]> {
      if (!deps.oauth) return []
      const cached = guildCache.get(session.id)
      if (cached && Date.now() - cached.at < GUILDS_TTL_MS) return cached.guilds
      const guilds = await deps.oauth.fetchUserGuilds(session.access_token)
      guildCache.set(session.id, { at: Date.now(), guilds })
      return guilds
    },

    async canManage(session: Session, guildId: string): Promise<boolean> {
      const guild = (await this.userGuilds(session)).find((g) => g.id === guildId)
      return guild !== undefined && canManageGuild(guild)
    },
  }
}

export type Auth = ReturnType<typeof createAuth>
