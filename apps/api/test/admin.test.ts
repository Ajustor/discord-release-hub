import { afterEach, expect, test } from 'bun:test'
import { Elysia } from 'elysia'
import { adminGuard } from '../src/routes/admin.ts'
import { BASE, createTestContext } from './helpers.ts'

let ctx: ReturnType<typeof createTestContext>
afterEach(() => ctx.cleanup())

const ALICE = '555555555555555555'
const routeProtegee = (c: typeof ctx) =>
  new Elysia().use(adminGuard(c.context)).get('/admin-test', () => ({ ok: true }))

test('le propriétaire de l’application Discord est admin', async () => {
  ctx = createTestContext()
  const me = await ctx.app.handle(new Request(`${BASE}/api/auth/me`, { headers: { cookie: await ctx.login() } }))
  expect(await me.json()).toMatchObject({ is_admin: true })
})

test('un utilisateur qui n’est ni propriétaire ni listé → 403 ; sans session → 401', async () => {
  ctx = createTestContext({}, { ownerIds: () => [] })
  const app = routeProtegee(ctx)
  expect((await app.handle(new Request(`${BASE}/admin-test`, { headers: { cookie: await ctx.login() } }))).status).toBe(403)
  expect((await app.handle(new Request(`${BASE}/admin-test`))).status).toBe(401)
  const me = await ctx.app.handle(new Request(`${BASE}/api/auth/me`, { headers: { cookie: await ctx.login() } }))
  expect(await me.json()).toMatchObject({ is_admin: false })
})

test('ADMIN_USER_IDS donne les droits', async () => {
  ctx = createTestContext({ adminUserIds: [ALICE] }, { ownerIds: () => [] })
  const res = await routeProtegee(ctx).handle(new Request(`${BASE}/admin-test`, { headers: { cookie: await ctx.login() } }))
  expect(res.status).toBe(200)
})
