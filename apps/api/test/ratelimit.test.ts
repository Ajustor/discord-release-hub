import { afterEach, beforeEach, expect, test } from 'bun:test'
import { createFailureLimiter } from '../src/services/ratelimit.ts'
import { BASE, createTestContext } from './helpers.ts'

let ctx: ReturnType<typeof createTestContext>
beforeEach(() => {
  ctx = createTestContext()
})
afterEach(() => ctx.cleanup())

const ingest = (ip: string, key: string) => {
  const form = new FormData()
  form.append('project_slug', 'p')
  form.append('kind', 'alert')
  form.append('version', '1')
  form.append('title', 't')
  return ctx.app.handle(
    new Request(`${BASE}/api/webhooks/ingest`, {
      method: 'POST',
      headers: { 'x-api-key': key, 'x-forwarded-for': `${ip}, 10.0.0.1` },
      body: form,
    }),
  )
}

test('20 échecs depuis une IP → 429 ; une clé valide passe quand même ; les autres IP ne sont pas touchées', async () => {
  for (let i = 0; i < 20; i++) expect((await ingest('203.0.113.9', 'drh_mauvaise')).status).toBe(401)
  const bloque = await ingest('203.0.113.9', 'drh_encore')
  expect(bloque.status).toBe(429)
  expect((await ingest('203.0.113.9', ctx.apiKey)).status).toBe(201)
  expect(await bloque.json()).toMatchObject({ error: 'too_many_attempts' })
  expect((await ingest('198.51.100.7', 'drh_mauvaise')).status).toBe(401)
  expect((await ingest('198.51.100.7', ctx.apiKey)).status).toBe(201)
})

test('le blocage expire après la fenêtre', () => {
  let t = 0
  const limiter = createFailureLimiter({ max: 20, windowMs: 10 * 60_000, now: () => t })
  for (let i = 0; i < 20; i++) limiter.fail('ip')
  expect(limiter.blocked('ip')).toBe(true)
  expect(limiter.blocked('autre')).toBe(false)
  t = 10 * 60_000 + 1
  expect(limiter.blocked('ip')).toBe(false)
})

test('un X-Forwarded-For forgé par le client ne contourne pas le blocage', async () => {
  const forge = (i: number) => {
    const form = new FormData()
    for (const [k, v] of Object.entries({ project_slug: 'p', kind: 'alert', version: '1', title: 't' })) form.append(k, v)
    return ctx.app.handle(
      new Request(`${BASE}/api/webhooks/ingest`, {
        method: 'POST',
        // valeur forgée (variable), puis client réel ajouté par Funnel, puis le saut ajouté par nginx
        headers: { 'x-api-key': 'drh_mauvaise', 'x-forwarded-for': `10.9.9.${i}, 203.0.113.50, 172.18.0.1` },
        body: form,
      }),
    )
  }
  for (let i = 0; i < 20; i++) await forge(i)
  expect((await forge(99)).status).toBe(429)
})

test('le nombre d’adresses suivies est plafonné', () => {
  const limiter = createFailureLimiter({ max: 20, windowMs: 60_000, maxKeys: 100 })
  for (let i = 0; i < 1000; i++) limiter.fail(`ip-${i}`)
  expect(limiter.size()).toBeLessThanOrEqual(100)
  expect(limiter.blocked('ip-999')).toBe(false)
})
