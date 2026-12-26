import { loadConfig } from './config.ts'
import { createApp } from './app.ts'
import { openDatabase } from './db/index.ts'
import { createRepo } from './db/repo.ts'
import { createDiscordBot, type DiscordBot } from './discord/client.ts'
import { nullDirectory } from './discord/types.ts'
import { createAuth, createDiscordOAuth } from './services/auth.ts'
import { createDispatcher, createSubscriptionCache, type Notifier } from './services/dispatcher.ts'
import { runRetention } from './services/retention.ts'
import { createGitHubApi } from './services/github.ts'
import { createStorage } from './services/storage.ts'

const config = loadConfig()
const repo = createRepo(openDatabase(config.sqlitePath))
const storage = createStorage(config.artifactsDir)
const cache = createSubscriptionCache(repo)

let bot: DiscordBot | null = null
if (config.discord.token) {
  bot = createDiscordBot({
    token: config.discord.token,
    devGuildId: config.discord.devGuildId,
    repo,
    storage,
    publicUrl: config.publicUrl,
  })
} else {
  console.warn('[discord] DISCORD_TOKEN absent : le bot est désactivé (les webhooks sont stockés mais pas diffusés).')
}

const notifier: Notifier = bot ?? {
  send: async () => {
    throw new Error('bot Discord désactivé')
  },
}

const oauth =
  config.discord.clientId && config.discord.clientSecret
    ? createDiscordOAuth({
        clientId: config.discord.clientId,
        clientSecret: config.discord.clientSecret,
      })
    : null
if (!oauth) console.warn('[auth] OAuth2 Discord non configuré : l’interface d’administration est inaccessible.')

const app = createApp({
  config,
  repo,
  storage,
  cache,
  dispatcher: createDispatcher({ cache, notifier, publicUrl: config.publicUrl }),
  auth: createAuth({ repo, oauth, sessionTtlHours: config.sessionTtlHours }),
  directory: bot ?? nullDirectory,
  github: createGitHubApi(),
}).listen({ port: config.port, hostname: '0.0.0.0' })

console.log(`[api] à l'écoute sur :${app.server?.port}`)

await bot?.start().catch((error) => console.error('[discord] connexion impossible :', error))

const retention = async () => {
  const purged = await runRetention(repo, storage, config.retentionDays)
  if (purged > 0) console.log(`[retention] ${purged} artefact(s) purgé(s)`)
}
await retention()
const timer = setInterval(retention, 6 * 3600 * 1000)

const shutdown = async () => {
  clearInterval(timer)
  await app.stop()
  await bot?.stop()
  repo.db.close()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
