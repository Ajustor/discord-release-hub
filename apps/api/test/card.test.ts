import { expect, test } from 'bun:test'
import { MessageFlags } from 'discord.js'
import type { Artifact, Subscription } from '../src/db/repo.ts'
import { toDiscordPayload } from '../src/discord/payload.ts'
import { buildMessages, type IngestEvent } from '../src/services/dispatcher.ts'
import { BASE, CHANNEL_A, createTestContext, GUILD, ROLE } from './helpers.ts'

const sub: Subscription = {
  id: 's',
  guild_id: GUILD,
  channel_id: CHANNEL_A,
  project_slug: 'mon-mod',
  event_type: 'release',
  ping_role_id: ROLE,
  enabled: true,
  template_json: null,
  format: 'card',
}
const event = (images = 0, extra: Partial<IngestEvent> = {}): IngestEvent => ({
  project_slug: 'mon-mod',
  kind: 'release',
  version: '1.0.0',
  title: 'v1',
  changelog: '- nouveauté',
  images: Array.from({ length: images }, (_, i) => ({ artifact: { id: `a${i}` } as Artifact, absolutePath: `/tmp/a${i}.png` })),
  ...extra,
})
// toJSON valide aussi la structure (longueurs, URL, éléments requis).
const render = (s: Subscription, e: IngestEvent) =>
  buildMessages(s, e, 'https://hub.example.test').map((m) => {
    const payload = toDiscordPayload(m)
    return { payload, components: (payload.components ?? []).map((c) => (c as { toJSON(): any }).toJSON()) }
  })
const texts = (node: any): string[] => [
  ...(typeof node.content === 'string' ? [node.content] : []),
  ...(node.components ?? []).flatMap(texts),
]

test('carte : Components V2, mention hors conteneur, galerie et bouton', () => {
  const [{ payload, components }] = render(sub, event(2)) as [ReturnType<typeof render>[number]]
  expect(payload.flags).toBe(MessageFlags.IsComponentsV2)
  expect(payload).not.toHaveProperty('content')
  expect(payload).not.toHaveProperty('embeds')
  expect(payload.allowedMentions).toEqual({ roles: [ROLE] })
  expect(components[0].content).toBe(`<@&${ROLE}>`)
  const container = components[1]
  expect(container.accent_color).toBe(0x22c55e)
  expect(container.components.map((c: any) => c.type)).toEqual([10, 10, 12, 14, 10, 1])
  expect(container.components[2].items.map((i: any) => i.media.url)).toEqual(['attachment://a0.png', 'attachment://a1.png'])
  expect(container.components[5].components[0].url).toContain('/galerie?project=mon-mod')
})

test('carte : plus de 10 captures → second message sans texte ni mention', () => {
  const messages = render(sub, event(12))
  expect(messages).toHaveLength(2)
  expect(messages[1]!.payload.allowedMentions).toEqual({ roles: [] })
  expect(messages[1]!.components).toHaveLength(1)
  expect(messages[1]!.components[0].components.map((c: any) => c.type)).toEqual([12])
  expect(messages[1]!.components[0].components[0].items).toHaveLength(2)
})

test('carte : texte total ≤ 4000, même avec un modèle verbeux', () => {
  const template_json = JSON.stringify({ title: '{changelog}', content: '{changelog}' })
  for (const s of [sub, { ...sub, template_json }]) {
    const [message] = render(s, event(0, { changelog: 'x'.repeat(20000), commit_sha: 'abcdef1234567' }))
    expect(message!.components.flatMap(texts).join('').length).toBeLessThanOrEqual(4000)
  }
})

test('carte : sans changelog ni capture', () => {
  const [message] = render({ ...sub, ping_role_id: null }, event(0, { changelog: undefined }))
  expect(message!.components).toHaveLength(1)
  expect(message!.components[0].components.map((c: any) => c.type)).toEqual([10, 14, 10])
})

test('embed : rendu classique conservé', () => {
  const [message] = render({ ...sub, format: 'embed' }, event(1))
  expect(message!.payload.flags).toBeUndefined()
  expect(message!.payload.content).toBe(`<@&${ROLE}>`)
  expect(message!.payload.embeds).toHaveLength(1)
})

test('API : format enregistré, « embed » par défaut, valeur inconnue → 422', async () => {
  const ctx = createTestContext()
  try {
    const cookie = await ctx.login()
    const put = (format?: string) =>
      ctx.app.handle(
        new Request(`${BASE}/api/guilds/${GUILD}/subscriptions`, {
          method: 'PUT',
          headers: { cookie, 'content-type': 'application/json' },
          body: JSON.stringify([{ channel_id: CHANNEL_A, project_slug: 'p', event_type: 'release', enabled: true, format }]),
        }),
      )
    expect(((await (await put('card')).json()) as Subscription[])[0]!.format).toBe('card')
    expect(((await (await put()).json()) as Subscription[])[0]!.format).toBe('embed')
    expect((await put('nope')).status).toBe(422)
  } finally {
    ctx.cleanup()
  }
})
