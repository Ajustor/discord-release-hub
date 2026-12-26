import { Elysia } from 'elysia'
import type { AppContext } from '../context.ts'
import { SESSION_COOKIE } from '../services/auth.ts'

/** Ajoute `session` (ou null) au contexte des routes qui l'utilisent. */
export const sessionPlugin = (ctx: AppContext) =>
  new Elysia({ name: 'session' }).derive({ as: 'scoped' }, ({ cookie }) => {
    const value = cookie[SESSION_COOKIE]?.value
    return { session: ctx.auth.session(typeof value === 'string' ? value : undefined) }
  })
