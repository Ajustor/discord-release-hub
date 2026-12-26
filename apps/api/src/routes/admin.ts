import { Elysia } from 'elysia'
import type { AppContext } from '../context.ts'
import { SESSION_COOKIE } from '../services/auth.ts'

/** Administrateur de l'instance : propriétaire de l'application Discord (ou son équipe), ou listé dans ADMIN_USER_IDS. */
export const isAdmin = (ctx: AppContext, userId: string): boolean =>
  ctx.config.adminUserIds.includes(userId) || ctx.directory.ownerIds().includes(userId)

/**
 * Réserve les routes de l'instance qui l'utilise aux administrateurs (401 sans session, 403 sinon)
 * et expose `admin` (la session) à ces routes.
 */
export const adminGuard = (ctx: AppContext) =>
  new Elysia({ name: 'admin-guard' })
    .derive({ as: 'scoped' }, ({ cookie }) => {
      const value = cookie[SESSION_COOKIE]?.value
      return { admin: ctx.auth.session(typeof value === 'string' ? value : undefined) }
    })
    .onBeforeHandle({ as: 'scoped' }, ({ admin, set }) => {
      if (!admin) {
        set.status = 401
        return { error: 'unauthenticated' }
      }
      if (!isAdmin(ctx, admin.user_id)) {
        set.status = 403
        return { error: 'forbidden', message: 'Réservé à l’administrateur de l’instance.' }
      }
    })
