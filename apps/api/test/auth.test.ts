import { afterEach, beforeEach, expect, test } from 'bun:test'
import { buildMessages } from '../src/services/dispatcher.ts'
import { BASE, CHANNEL_A, createTestContext } from './helpers.ts'

let ctx: ReturnType<typeof createTestContext>
beforeEach(() => {
  ctx = createTestContext()
})
afterEach(() => ctx.cleanup())

const cookiesOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0]!)
    .join('; ')

test("retour d'invitation du bot sans state → page du serveur", async () => {
  const res = await ctx.app.handle(
    new Request(`${BASE}/api/auth/callback?code=abc&iss=https%3A%2F%2Fdiscord.com&guild_id=686288801790034048&permissions=149504`),
  )
  expect(res.status).toBe(302)
  expect(res.headers.get('location')).toBe('https://hub.example.test/serveurs/686288801790034048')
  expect(res.headers.getSetCookie().join()).not.toContain('drh_session=')

  const refus = await ctx.app.handle(new Request(`${BASE}/api/auth/callback?error=access_denied`))
  expect(refus.status).toBe(302)
  expect(refus.headers.get('location')).toBe('https://hub.example.test/')
})

test('login → callback → me → logout', async () => {
  const login = await ctx.app.handle(new Request(`${BASE}/api/auth/login?next=/serveurs`))
  expect(login.status).toBe(302)
  const state = new URL(login.headers.get('location')!).searchParams.get('state')!

  const bad = await ctx.app.handle(
    new Request(`${BASE}/api/auth/callback?code=x&state=wrong`, { headers: { cookie: cookiesOf(login) } }),
  )
  expect(bad.status).toBe(400)

  const cb = await ctx.app.handle(
    new Request(`${BASE}/api/auth/callback?code=x&state=${state}`, { headers: { cookie: cookiesOf(login) } }),
  )
  expect(cb.status).toBe(302)
  expect(cb.headers.get('location')).toBe('https://hub.example.test/serveurs')
  const session = cookiesOf(cb)
    .split('; ')
    .find((c) => c.startsWith('drh_session='))!
  expect(cb.headers.getSetCookie().join()).toContain('HttpOnly')

  const me = await ctx.app.handle(new Request(`${BASE}/api/auth/me`, { headers: { cookie: session } }))
  expect(me.status).toBe(200)
  expect(await me.json()).toMatchObject({ username: 'alice' })

  await ctx.app.handle(new Request(`${BASE}/api/auth/logout`, { method: 'POST', headers: { cookie: session } }))
  const after = await ctx.app.handle(new Request(`${BASE}/api/auth/me`, { headers: { cookie: session } }))
  expect(after.status).toBe(401)
})

test('redirection ouverte refusée', async () => {
  const login = await ctx.app.handle(new Request(`${BASE}/api/auth/login?next=//evil.test`))
  const state = new URL(login.headers.get('location')!).searchParams.get('state')!
  const cb = await ctx.app.handle(
    new Request(`${BASE}/api/auth/callback?code=x&state=${state}`, { headers: { cookie: cookiesOf(login) } }),
  )
  expect(cb.headers.get('location')).toBe('https://hub.example.test/')
})

test('plus de 10 captures → messages découpés, ping une seule fois', () => {
  const images = Array.from({ length: 13 }, (_, i) => ({
    artifact: { id: `a${i}` } as never,
    absolutePath: `/x/a${i}.png`,
  }))
  const messages = buildMessages(
    {
      id: '1',
      guild_id: 'g',
      channel_id: CHANNEL_A,
      project_slug: 'p',
      event_type: 'screenshot',
      ping_role_id: '42',
      enabled: true,
      template_json: '{"title":"{project} {version}"}',
      format: 'embed',
    },
    { project_slug: 'p', kind: 'screenshot', version: '3', title: 't', images },
    'https://hub',
  )
  expect(messages.map((m) => m.files.length)).toEqual([10, 3])
  expect(messages[0]!.content).toBe('<@&42>')
  expect(messages[1]!.content).toBeUndefined()
  expect(messages[0]!.embeds[0]!.title).toBe('p 3')
})

test('connexion depuis une adresse du réseau local (EXTRA_URLS)', async () => {
  const LAN = 'http://192.168.1.50:8080'
  const login = await ctx.app.handle(new Request(`${LAN}/api/auth/login?next=/galerie`))
  expect(login.status).toBe(302)
  const authorize = new URL(login.headers.get('location')!)
  expect(authorize.searchParams.get('redirect_uri')).toBe(`${LAN}/api/auth/callback`)
  // HTTP sur le réseau local : un cookie Secure serait ignoré par le navigateur.
  expect(login.headers.getSetCookie().join()).not.toContain('Secure')

  const cb = await ctx.app.handle(
    new Request(`${LAN}/api/auth/callback?code=x&state=${authorize.searchParams.get('state')}`, {
      headers: { cookie: cookiesOf(login) },
    }),
  )
  expect(cb.status).toBe(302)
  expect(cb.headers.get('location')).toBe(`${LAN}/galerie`)
  expect(ctx.exchanges.at(-1)).toBe(`${LAN}/api/auth/callback`)
})

test('adresse non déclarée → PUBLIC_URL', async () => {
  const login = await ctx.app.handle(new Request('http://intrus.example:8080/api/auth/login'))
  const authorize = new URL(login.headers.get('location')!)
  expect(authorize.searchParams.get('redirect_uri')).toBe('https://hub.example.test/api/auth/callback')
})

test('session ouverte en HTTP sur le réseau local : 12 h au plus', async () => {
  const LAN = 'http://192.168.1.50:8080'
  const login = await ctx.app.handle(new Request(`${LAN}/api/auth/login`))
  const state = new URL(login.headers.get('location')!).searchParams.get('state')
  const cb = await ctx.app.handle(
    new Request(`${LAN}/api/auth/callback?code=x&state=${state}`, { headers: { cookie: cookiesOf(login) } }),
  )
  const cookie = cb.headers.getSetCookie().find((c) => c.startsWith('drh_session='))!
  const expires = new Date(/Expires=([^;]+)/i.exec(cookie)![1]!).getTime()
  expect(expires - Date.now()).toBeLessThanOrEqual(12 * 3600 * 1000 + 5000)
})
