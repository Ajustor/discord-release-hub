import { expect, test } from 'bun:test'
import { type Channel, ChannelFlags, ChannelType } from 'discord.js'
import type { Artifact, Subscription } from '../src/db/repo.ts'
import { publish } from '../src/discord/publish.ts'
import { buildMessages, createDispatcher, type IngestEvent, type OutgoingMessage } from '../src/services/dispatcher.ts'
import { CHANNEL_A, GUILD } from './helpers.ts'

const sub: Subscription = {
  id: 's',
  guild_id: GUILD,
  channel_id: CHANNEL_A,
  project_slug: 'mon-mod',
  event_type: 'release',
  ping_role_id: null,
  enabled: true,
  template_json: null,
  format: 'card',
}
const event = (images = 0, extra: Partial<IngestEvent> = {}): IngestEvent => ({
  project_slug: 'mon-mod',
  kind: 'release',
  version: '1.0.0',
  title: 'Grosse mise à jour',
  images: Array.from({ length: images }, (_, i) => ({ artifact: { id: `a${i}` } as Artifact, absolutePath: `/tmp/a${i}.png` })),
  ...extra,
})
const first = (s: Subscription, e: IngestEvent): OutgoingMessage => buildMessages(s, e, 'https://hub')[0]!

const forum = (tags: { id: string; name: string; moderated?: boolean }[], requireTag = false) => {
  const created: any[] = []
  const channel = {
    type: ChannelType.GuildForum,
    availableTags: tags.map((t) => ({ moderated: false, ...t })),
    flags: { has: (f: ChannelFlags) => requireTag && f === ChannelFlags.RequireTag },
    threads: { create: async (options: unknown) => (created.push(options), { id: 'fil' }) },
  } as unknown as Channel
  return { channel, created }
}

test('forum : crée un post avec titre et tag correspondant', async () => {
  const { channel, created } = forum([{ id: '1', name: 'Discussion' }, { id: '2', name: 'Release' }])
  expect(await publish(channel, first(sub, event()))).toBe('fil')
  expect(created[0].name).toBe('mon-mod 1.0.0 — Grosse mise à jour')
  expect(created[0].appliedTags).toEqual(['2'])
  expect(created[0].message.components).toHaveLength(1)
})

test('forum : tag obligatoire sans correspondance → premier tag non modéré, sinon aucun', async () => {
  const tags = [{ id: '1', name: 'Staff', moderated: true }, { id: '2', name: 'Divers' }]
  const strict = forum(tags, true)
  await publish(strict.channel, first(sub, event()))
  expect(strict.created[0].appliedTags).toEqual(['2'])
  const libre = forum(tags)
  await publish(libre.channel, first(sub, event()))
  expect(libre.created[0].appliedTags).toEqual([])
})

test('titre du post : modèle, 100 caractères au plus, pas de doublon avec la version', () => {
  expect(first({ ...sub, template_json: '{"title":"Sortie {version}"}' }, event()).post.title).toBe('Sortie 1.0.0')
  expect(first(sub, event(0, { title: 'x'.repeat(200) })).post.title).toHaveLength(100)
  expect(first(sub, event(0, { title: '1.0.0' })).post.title).toBe('mon-mod 1.0.0')
})

test('salon texte : envoi direct ; salon introuvable : erreur', async () => {
  const sent: unknown[] = []
  const channel = { type: ChannelType.GuildText, isSendable: () => true, send: async (m: unknown) => sent.push(m) } as unknown as Channel
  expect(await publish(channel, first(sub, event()))).toBeUndefined()
  expect(sent).toHaveLength(1)
  expect(publish(null, first(sub, event()))).rejects.toThrow('introuvable')
})

const dispatcherWith = (send: (m: OutgoingMessage) => Promise<string | undefined>) =>
  createDispatcher({
    cache: { match: () => [sub], invalidate: () => {} },
    notifier: { send },
    publicUrl: 'https://hub',
    logger: { error: () => {} },
  })

test('plus de 10 captures : la suite va dans le post créé', async () => {
  const targets: string[] = []
  const result = await dispatcherWith(async (m) => {
    targets.push(m.channelId)
    return m.channelId === CHANNEL_A ? 'fil' : undefined
  }).dispatch(event(25))
  expect(targets).toEqual([CHANNEL_A, 'fil', 'fil'])
  expect(result).toEqual({ delivered: 3, failed: 0 })
})

test('échec du post : la suite n’est pas envoyée', async () => {
  let calls = 0
  const result = await dispatcherWith(async () => {
    calls++
    throw new Error('refusé')
  }).dispatch(event(12))
  expect(calls).toBe(1)
  expect(result).toEqual({ delivered: 0, failed: 2 })
})
