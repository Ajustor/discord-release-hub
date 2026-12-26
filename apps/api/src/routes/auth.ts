import { Elysia, t } from 'elysia'
import type { AppContext } from '../context.ts'
import { SESSION_COOKIE, STATE_COOKIE } from '../services/auth.ts'
import { sessionPlugin } from './session.ts'

export const authRoutes = (ctx: AppContext) => {
  const secure = ctx.config.publicUrl.startsWith('https://')
  const cookieBase = { httpOnly: true, secure, sameSite: 'lax' as const, path: '/' }

  return new Elysia({ prefix: '/api/auth' })
    .use(sessionPlugin(ctx))
    .get('/login', ({ cookie, redirect, set, query }) => {
      if (!ctx.auth.oauth) {
        set.status = 503
        return { error: 'oauth_disabled', message: 'DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET non configurés.' }
      }
      const state = crypto.randomUUID()
      // On mémorise aussi la page de retour (chemin interne uniquement).
      const next = query.next?.startsWith('/') && !query.next.startsWith('//') ? query.next : '/'
      cookie[STATE_COOKIE]!.set({ ...cookieBase, value: `${state}|${next}`, maxAge: 600 })
      return redirect(ctx.auth.oauth.authorizeUrl(state))
    }, { query: t.Object({ next: t.Optional(t.String({ maxLength: 512 })) }) })
    .get(
      '/callback',
      async ({ query, cookie, redirect, set }) => {
        // Retour d'une invitation du bot : Discord renvoie vers la première URL de
        // redirection avec guild_id mais sans state. Le code n'est pas échangé (pas de
        // protection CSRF possible) : on renvoie simplement vers la page du serveur.
        if (query.error || (!query.state && query.guild_id)) {
          cookie[STATE_COOKIE]!.remove()
          const guild = query.guild_id && /^\d{17,20}$/.test(query.guild_id) ? `/serveurs/${query.guild_id}` : '/'
          return redirect(`${ctx.config.publicUrl}${guild}`)
        }
        const [expected, next = '/'] = String(cookie[STATE_COOKIE]?.value ?? '').split('|')
        cookie[STATE_COOKIE]!.remove()
        if (!query.code || !expected || query.state !== expected) {
          set.status = 400
          return { error: 'invalid_state', message: 'Connexion expirée ou invalide, recommencez.' }
        }
        const session = await ctx.auth.login(query.code)
        cookie[SESSION_COOKIE]!.set({
          ...cookieBase,
          value: session.id,
          expires: new Date(session.expires_at.replace(' ', 'T') + 'Z'),
        })
        return redirect(`${ctx.config.publicUrl}${next}`)
      },
      {
        query: t.Object({
          code: t.Optional(t.String()),
          state: t.Optional(t.String()),
          error: t.Optional(t.String()),
          guild_id: t.Optional(t.String()),
          iss: t.Optional(t.String()),
          permissions: t.Optional(t.String()),
        }),
      },
    )
    .get('/me', ({ session, set }) => {
      if (!session) {
        set.status = 401
        return { error: 'unauthenticated' }
      }
      return {
        id: session.user_id,
        username: session.username,
        avatar: session.avatar ? `https://cdn.discordapp.com/avatars/${session.user_id}/${session.avatar}.png?size=64` : null,
      }
    })
    .post('/logout', ({ session, cookie }) => {
      if (session) ctx.auth.logout(session.id)
      cookie[SESSION_COOKIE]!.remove()
      return { ok: true }
    })
}
