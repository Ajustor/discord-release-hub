import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { BASE, CHANNEL_A, CHANNEL_B, createTestContext, GUILD, ingestForm, OTHER_GUILD, png, ROLE } from './helpers.ts'

let ctx: ReturnType<typeof createTestContext>
beforeEach(() => {
  ctx = createTestContext()
})
afterEach(() => ctx.cleanup())

const ingest = (form: FormData, apiKey: string | null = ctx.apiKey) =>
  ctx.app.handle(
    new Request(`${BASE}/api/webhooks/ingest`, {
      method: 'POST',
      headers: apiKey ? { 'x-api-key': apiKey } : {},
      body: form,
    }),
  )

const putSubscriptions = async (cookie: string, body: unknown, guild = GUILD) =>
  ctx.app.handle(
    new Request(`${BASE}/api/guilds/${guild}/subscriptions`, {
      method: 'PUT',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

describe('critère 1 — ingestion', () => {
  test('2 images + métadonnées : base, disque et embed dans le bon salon', async () => {
    const cookie = await ctx.login()
    expect(
      (
        await putSubscriptions(cookie, [
          { channel_id: CHANNEL_A, project_slug: 'mon-mod', event_type: 'screenshot', ping_role_id: ROLE, enabled: true },
          { channel_id: CHANNEL_B, project_slug: 'autre-mod', event_type: 'screenshot', enabled: true },
        ])
      ).status,
    ).toBe(200)

    const res = await ingest(
      ingestForm(
        { project_slug: 'mon-mod', kind: 'screenshot', version: '1.2.0', commit_sha: 'abcdef1234567', title: 'Nightly' },
        [
          { name: 'a.png', data: await png() },
          { name: 'b.png', data: await png(16, 16, { r: 0, g: 255, b: 0 }) },
        ],
      ),
    )
    expect(res.status).toBe(201)
    const body = (await res.json()) as { artifacts: { id: string }[]; dispatch: { delivered: number } }
    expect(body.artifacts).toHaveLength(2)
    expect(body.dispatch.delivered).toBe(1)

    // base
    const { items, total } = ctx.repo.listArtifacts({ project_slug: 'mon-mod', limit: 10, offset: 0 })
    expect(total).toBe(2)
    expect(items.every((a) => a.kind === 'screenshot' && a.version === '1.2.0' && a.commit_sha === 'abcdef1234567')).toBe(true)

    // disque
    for (const a of items) expect(await ctx.storage.file(a.file_path).exists()).toBe(true)
    expect(items[0]!.file_path.startsWith('mon-mod/1.2.0/')).toBe(true)

    // Discord : un seul message, dans le salon abonné, avec ping et les 2 fichiers
    expect(ctx.sent).toHaveLength(1)
    const msg = ctx.sent[0]!
    expect(msg.channelId).toBe(CHANNEL_A)
    expect(msg.content).toBe(`<@&${ROLE}>`)
    expect(msg.allowedRoleIds).toEqual([ROLE])
    expect(msg.files).toHaveLength(2)
    expect(msg.embeds[0]!.title).toContain('Nightly')
    expect(msg.embeds[0]!.imageAttachment).toBe(msg.files[0]!.name)
  })

  test('release avec images jointes (workflow du connecteur) : captures publiées avec l’annonce', async () => {
    const cookie = await ctx.login()
    await putSubscriptions(cookie, [{ channel_id: CHANNEL_A, project_slug: 'mon-mod', event_type: 'release', enabled: true }])
    const res = await ingest(
      ingestForm({ project_slug: 'mon-mod', kind: 'release', version: '3.0.0', title: 'v3', changelog: '- tout' }, [
        { name: 'menu.png', data: await png() },
        { name: 'jeu.png', data: await png(16, 16) },
      ]),
    )
    expect(res.status).toBe(201)
    expect(ctx.repo.listArtifacts({ kind: 'screenshot', limit: 10, offset: 0 }).total).toBe(2)
    expect(ctx.sent).toHaveLength(1)
    expect(ctx.sent[0]!.channelId).toBe(CHANNEL_A)
    expect(ctx.sent[0]!.files).toHaveLength(2)
  })

  test('release avec changelog : note de version stockée', async () => {
    const res = await ingest(
      ingestForm({ project_slug: 'mon-mod', kind: 'release', version: '2.0.0', title: 'v2', changelog: '- nouveauté' }),
    )
    expect(res.status).toBe(201)
    const [note] = ctx.repo.listArtifacts({ kind: 'release_note', limit: 10, offset: 0 }).items
    expect(await ctx.storage.file(note!.file_path).text()).toContain('- nouveauté')
  })

  test('sans clé API → 401, rien n’est écrit', async () => {
    const res = await ingest(ingestForm({ project_slug: 'x', kind: 'release', version: '1', title: 't' }), null)
    expect(res.status).toBe(401)
    expect(ctx.repo.listArtifacts({ limit: 1, offset: 0 }).total).toBe(0)
  })

  test('clé révoquée → 401', async () => {
    const [key] = ctx.repo.listApiKeys()
    ctx.repo.revokeApiKey(key!.id)
    const res = await ingest(ingestForm({ project_slug: 'x', kind: 'release', version: '1', title: 't' }))
    expect(res.status).toBe(401)
  })

  test('payload invalide → 422', async () => {
    const res = await ingest(ingestForm({ project_slug: '../etc', kind: 'nope', version: '1', title: 't' }))
    expect(res.status).toBe(422)
  })

  test('image au-delà du seuil → convertie en webp', async () => {
    const small = createTestContext({ compressThresholdBytes: 1024 })
    try {
      const big = await png(512, 512, { r: 10, g: 20, b: 30 })
      // Bruit pour que le PNG dépasse 1 Kio.
      const noisy = new Uint8Array(
        await (await import('sharp')).default(Buffer.from(crypto.getRandomValues(new Uint8Array(256 * 256 * 3))), {
          raw: { width: 256, height: 256, channels: 3 },
        })
          .png()
          .toBuffer(),
      )
      expect(noisy.byteLength).toBeGreaterThan(1024)
      const res = await small.app.handle(
        new Request(`${BASE}/api/webhooks/ingest`, {
          method: 'POST',
          headers: { 'x-api-key': small.apiKey },
          body: ingestForm({ project_slug: 'p', kind: 'screenshot', version: '1', title: 't' }, [
            { name: 'n.png', data: noisy },
            { name: 'b.png', data: big },
          ]),
        }),
      )
      expect(res.status).toBe(201)
      const { items } = small.repo.listArtifacts({ limit: 10, offset: 0 })
      expect(items.some((a) => a.mime_type === 'image/webp' && a.file_path.endsWith('.webp'))).toBe(true)
    } finally {
      small.cleanup()
    }
  })
})

describe('critère 2 — configuration à la volée', () => {
  test('changer channel_id / ping_role_id s’applique au webhook suivant', async () => {
    const cookie = await ctx.login()
    const send = () => ingest(ingestForm({ project_slug: 'mon-mod', kind: 'release', version: '1', title: 't' }))

    await putSubscriptions(cookie, [{ channel_id: CHANNEL_A, project_slug: 'mon-mod', event_type: 'release', enabled: true }])
    await send()
    expect(ctx.sent.at(-1)!.channelId).toBe(CHANNEL_A)
    expect(ctx.sent.at(-1)!.content).toBeUndefined()

    await putSubscriptions(cookie, [
      { channel_id: CHANNEL_B, project_slug: 'mon-mod', event_type: 'release', ping_role_id: ROLE, enabled: true },
    ])
    await send()
    expect(ctx.sent.at(-1)!.channelId).toBe(CHANNEL_B)
    expect(ctx.sent.at(-1)!.content).toBe(`<@&${ROLE}>`)

    // désactivation
    await putSubscriptions(cookie, [{ channel_id: CHANNEL_B, project_slug: 'mon-mod', event_type: 'release', enabled: false }])
    const before = ctx.sent.length
    await send()
    expect(ctx.sent.length).toBe(before)
  })

  test('abonnement joker * reçoit tous les projets', async () => {
    const cookie = await ctx.login()
    await putSubscriptions(cookie, [{ channel_id: CHANNEL_A, project_slug: '*', event_type: 'alert', enabled: true }])
    await ingest(ingestForm({ project_slug: 'nimporte', kind: 'alert', version: '1', title: 'panne' }))
    expect(ctx.sent).toHaveLength(1)
  })

  test('sans session → 401 ; sans MANAGE_GUILD → 403', async () => {
    const anon = await ctx.app.handle(new Request(`${BASE}/api/guilds/${GUILD}/subscriptions`))
    expect(anon.status).toBe(401)
    const cookie = await ctx.login()
    const res = await putSubscriptions(cookie, [], OTHER_GUILD)
    expect(res.status).toBe(403)
  })

  test('salon inconnu → 422', async () => {
    const cookie = await ctx.login()
    const res = await putSubscriptions(cookie, [
      { channel_id: '777777777777777777', project_slug: 'p', event_type: 'release', enabled: true },
    ])
    expect(res.status).toBe(422)
  })

  test('GET /api/guilds ne liste que les serveurs administrables', async () => {
    const cookie = await ctx.login()
    const res = await ctx.app.handle(new Request(`${BASE}/api/guilds`, { headers: { cookie } }))
    const body = (await res.json()) as { guilds: { id: string }[] }
    expect(body.guilds.map((g) => g.id)).toEqual([GUILD])
  })
})

describe('critère 3 — galerie et téléchargement', () => {
  test('download renvoie l’image avec le bon Content-Type', async () => {
    const data = await png()
    const res = await ingest(
      ingestForm({ project_slug: 'mon-mod', kind: 'screenshot', version: '1', title: 't' }, [{ name: 'a.png', data }]),
    )
    const { artifacts } = (await res.json()) as { artifacts: { id: string; download_url: string }[] }
    const dl = await ctx.app.handle(new Request(`${BASE}${artifacts[0]!.download_url}`))
    expect(dl.status).toBe(200)
    expect(dl.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(await dl.arrayBuffer()).equals(Buffer.from(data))).toBe(true)
  })

  test('liste filtrée et paginée', async () => {
    for (const version of ['1', '2', '3']) {
      await ingest(
        ingestForm({ project_slug: 'mon-mod', kind: 'screenshot', version, title: 't' }, [{ name: 'a.png', data: await png() }]),
      )
    }
    const res = await ctx.app.handle(new Request(`${BASE}/api/artifacts?project_slug=mon-mod&page_size=2&page=2`))
    const body = (await res.json()) as { items: { version: string }[]; total: number }
    expect(body.total).toBe(3)
    expect(body.items.map((i) => i.version)).toEqual(['1'])

    const byVersion = await ctx.app.handle(new Request(`${BASE}/api/artifacts?version=2`))
    expect(((await byVersion.json()) as { total: number }).total).toBe(1)
  })

  test('artefact inconnu → 404', async () => {
    const res = await ctx.app.handle(new Request(`${BASE}/api/artifacts/nope/download`))
    expect(res.status).toBe(404)
  })
})

test('/health → 200', async () => {
  const res = await ctx.app.handle(new Request(`${BASE}/health`))
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject({ status: 'ok', db: true })
})
