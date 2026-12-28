import { Elysia, t } from 'elysia'
import type { AppContext } from '../context.ts'
import { canManageGuild } from '../services/auth.ts'
import { sessionPlugin } from './session.ts'

const Snowflake = t.String({ pattern: '^[0-9]{15,22}$' })

export const SubscriptionBody = t.Object({
  id: t.Optional(t.String({ maxLength: 64 })),
  channel_id: Snowflake,
  // `*` = tous les projets.
  project_slug: t.String({ pattern: '^(\\*|[A-Za-z0-9][A-Za-z0-9._-]{0,63})$' }),
  event_type: t.Union([t.Literal('release'), t.Literal('screenshot'), t.Literal('alert')]),
  ping_role_id: t.Optional(t.Nullable(Snowflake)),
  enabled: t.Boolean({ default: true }),
  template_json: t.Optional(t.Nullable(t.String({ maxLength: 4000 }))),
  format: t.Optional(t.Union([t.Literal('embed'), t.Literal('card')])),
})

export const guildRoutes = (ctx: AppContext) =>
  new Elysia({ prefix: '/api/guilds' })
    .use(sessionPlugin(ctx))
    .onBeforeHandle({ as: 'local' }, ({ session, set }) => {
      if (!session) {
        set.status = 401
        return { error: 'unauthenticated' }
      }
    })
    // Serveurs que l'utilisateur peut administrer, avec la présence du bot.
    .get('/', async ({ session }) => {
      const guilds = await ctx.auth.userGuilds(session!)
      return {
        invite_url: ctx.directory.inviteUrl(),
        guilds: guilds.filter(canManageGuild).map((g) => ({
          id: g.id,
          name: g.name,
          icon: g.icon ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=64` : null,
          bot_present: ctx.directory.hasGuild(g.id),
        })),
      }
    })
    .guard({ params: t.Object({ guildId: Snowflake }) }, (app) =>
      app
        .onBeforeHandle(async ({ session, params, set }) => {
          if (!(await ctx.auth.canManage(session!, params.guildId))) {
            set.status = 403
            return { error: 'forbidden', message: 'Permission « Gérer le serveur » requise.' }
          }
          if (!ctx.directory.hasGuild(params.guildId)) {
            set.status = 404
            return { error: 'bot_absent', message: "Le bot n'est pas présent sur ce serveur." }
          }
        })
        .get('/:guildId', async ({ params, session }) => {
          const guild = (await ctx.auth.userGuilds(session!)).find((g) => g.id === params.guildId)
          return {
            id: params.guildId,
            name: guild?.name ?? ctx.repo.getGuild(params.guildId)?.name ?? params.guildId,
            channels: ctx.directory.channels(params.guildId),
            roles: ctx.directory.roles(params.guildId),
          }
        })
        .get('/:guildId/subscriptions', ({ params }) => ctx.repo.listSubscriptions(params.guildId))
        .put(
          '/:guildId/subscriptions',
          async ({ params, body, session, set }) => {
            const channels = new Set(ctx.directory.channels(params.guildId).map((c) => c.id))
            const roles = new Set(ctx.directory.roles(params.guildId).map((r) => r.id))
            for (const sub of body) {
              if (!channels.has(sub.channel_id)) {
                set.status = 422
                return { error: 'unknown_channel', message: `Salon inconnu ou inaccessible au bot : ${sub.channel_id}` }
              }
              if (sub.ping_role_id && !roles.has(sub.ping_role_id)) {
                set.status = 422
                return { error: 'unknown_role', message: `Rôle inconnu : ${sub.ping_role_id}` }
              }
              if (sub.template_json) {
                try {
                  JSON.parse(sub.template_json)
                } catch {
                  set.status = 422
                  return { error: 'invalid_template', message: 'template_json doit être du JSON valide.' }
                }
              }
            }
            const guild = (await ctx.auth.userGuilds(session!)).find((g) => g.id === params.guildId)
            ctx.repo.upsertGuild(params.guildId, guild?.name ?? params.guildId)
            const saved = ctx.repo.replaceSubscriptions(params.guildId, body)
            // Prise en compte immédiate par le bot : le prochain webhook relit la base.
            ctx.cache.invalidate()
            return saved
          },
          { body: t.Array(SubscriptionBody, { maxItems: 200 }) },
        ),
    )
