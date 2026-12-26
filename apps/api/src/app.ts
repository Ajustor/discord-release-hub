import { Elysia } from 'elysia'
import type { AppContext } from './context.ts'
import { artifactRoutes } from './routes/artifacts.ts'
import { authRoutes } from './routes/auth.ts'
import { githubRoutes } from './routes/github.ts'
import { guildRoutes } from './routes/guilds.ts'
import { webhookRoutes } from './routes/webhooks.ts'

export const createApp = (ctx: AppContext) =>
  new Elysia({ serve: { maxRequestBodySize: ctx.config.maxBodyBytes } })
    .onError(({ code, error, set }) => {
      if (code === 'VALIDATION') {
        set.status = 422
        return { error: 'validation', message: error.message }
      }
      if (code === 'NOT_FOUND') {
        set.status = 404
        return { error: 'not_found' }
      }
      console.error('[api]', error)
      set.status = 500
      return { error: 'internal' }
    })
    .get('/health', ({ set }) => {
      try {
        ctx.repo.db.query('SELECT 1').get()
      } catch {
        set.status = 503
        return { status: 'error', db: false, discord: ctx.directory.isReady() }
      }
      return { status: 'ok', db: true, discord: ctx.directory.isReady() }
    })
    .use(webhookRoutes(ctx))
    .use(guildRoutes(ctx))
    .use(artifactRoutes(ctx))
    .use(authRoutes(ctx))
    .use(githubRoutes(ctx))

export type App = ReturnType<typeof createApp>
