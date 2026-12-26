import { Elysia, t } from 'elysia'
import type { AppContext } from '../context.ts'
import { SESSION_COOKIE, STATE_COOKIE } from '../services/auth.ts'
import { isAdmin } from './admin.ts'
import { sessionPlugin } from './session.ts'

export const authRoutes = (ctx: AppContext) => {
  // L'UI peut être servie à plusieurs adresses (tailnet en HTTPS, réseau local en HTTP) :
  // la connexion se fait sur celle de la requête si elle est déclarée, sinon sur PUBLIC_URL.
  const origins = new Map<string, string>()
  for (const url of [ctx.config.publicUrl, ...ctx.config.extraUrls]) {
    try {
      const u = new URL(url)
      origins.set(u.host, u.origin)
    } catch {
      console.warn(`[auth] adresse ignorée (invalide) : ${url}`)
    }
  }
  const originOf = (request: Request) => origins.get(new URL(request.url).host) ?? ctx.config.publicUrl
  const cookieBase = (origin: string) => ({
    httpOnly: true,
    secure: origin.startsWith('https://'),
    sameSite: 'lax' as const,
    path: '/',
  })
  const callbackOf = (origin: string) => `${origin}/api/auth/callback`

  return new Elysia({ prefix: '/api/auth' })
    .use(sessionPlugin(ctx))
    .get('/login', ({ cookie, redirect, set, query, request }) => {
      if (!ctx.auth.oauth) {
        set.status = 503
        return { error: 'oauth_disabled', message: 'DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET non configurés.' }
      }
      const state = crypto.randomUUID()
      // On mémorise aussi la page de retour (chemin interne uniquement).
      const next = query.next?.startsWith('/') && !query.next.startsWith('//') ? query.next : '/'
      const origin = originOf(request)
      cookie[STATE_COOKIE]!.set({ ...cookieBase(origin), value: `${state}|${next}`, maxAge: 600 })
      return redirect(ctx.auth.oauth.authorizeUrl(state, callbackOf(origin)))
    }, { query: t.Object({ next: t.Optional(t.String({ maxLength: 512 })) }) })
    .get(
      '/callback',
      async ({ query, cookie, redirect, set, request }) => {
        const origin = originOf(request)
        // Retour d'une invitation du bot : Discord renvoie vers la première URL de
        // redirection avec guild_id mais sans state. Le code n'est pas échangé (pas de
        // protection CSRF possible) : on renvoie simplement vers la page du serveur.
        if (query.error || (!query.state && query.guild_id)) {
          cookie[STATE_COOKIE]!.remove()
          const guild = query.guild_id && /^\d{17,20}$/.test(query.guild_id) ? `/serveurs/${query.guild_id}` : '/'
          return redirect(`${origin}${guild}`)
        }
        const [expected, next = '/'] = String(cookie[STATE_COOKIE]?.value ?? '').split('|')
        cookie[STATE_COOKIE]!.remove()
        if (!query.code || !expected || query.state !== expected) {
          set.status = 400
          return { error: 'invalid_state', message: 'Connexion expirée ou invalide, recommencez.' }
        }
        // En HTTP (réseau local), le cookie circule en clair : session courte.
        const session = await ctx.auth.login(query.code, callbackOf(origin), origin.startsWith('https://') ? Infinity : 12)
        cookie[SESSION_COOKIE]!.set({
          ...cookieBase(origin),
          value: session.id,
          expires: new Date(session.expires_at.replace(' ', 'T') + 'Z'),
        })
        return redirect(`${origin}${next}`)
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
        is_admin: isAdmin(ctx, session.user_id),
        avatar: session.avatar ? `https://cdn.discordapp.com/avatars/${session.user_id}/${session.avatar}.png?size=64` : null,
      }
    })
    .post('/logout', ({ session, cookie }) => {
      if (session) ctx.auth.logout(session.id)
      cookie[SESSION_COOKIE]!.remove()
      return { ok: true }
    })
}
