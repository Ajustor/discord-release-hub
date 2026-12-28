import { afterEach, beforeEach, expect, test } from 'bun:test'
import { BASE, createTestContext } from './helpers.ts'

let ctx: ReturnType<typeof createTestContext>
beforeEach(() => {
  ctx = createTestContext()
  let n = 0
  const add = (project_slug: string, version: string, kind: 'screenshot' | 'release_note' = 'screenshot') =>
    ctx.repo.insertArtifact({
      id: `${n++}`, project_slug, version, kind, commit_sha: null, title: null, file_path: 'x', mime_type: 'image/png', size_bytes: 1,
    })
  // Ordre d'arrivée volontairement mélangé.
  add('zeta', '1.0')
  add('alpha', '1.9.0')
  add('alpha', 'nightly')
  add('alpha', 'v1.10.0')
  add('alpha', '1.10.0-rc.2')
  add('alpha', '1.10.0-rc.10')
  add('zeta', '1.0', 'release_note')
  add('alpha', '1.9.0')
})
afterEach(() => ctx.cleanup())

const list = async (query: string) => {
  const res = await ctx.app.handle(new Request(`${BASE}/api/artifacts?${query}`))
  expect(res.status).toBe(200)
  return (await res.json()) as { items: { id: string; project_slug: string; version: string; kind: string }[]; total: number }
}

const EXPECTED = [
  'alpha v1.10.0',
  'alpha 1.10.0-rc.10',
  'alpha 1.10.0-rc.2',
  'alpha 1.9.0',
  'alpha 1.9.0',
  'alpha nightly',
  'zeta 1.0',
  'zeta 1.0',
]

test('sort=project : projet, puis version décroissante, note de version en tête', async () => {
  const { items } = await list('sort=project')
  expect(items.map((i) => `${i.project_slug} ${i.version}`)).toEqual(EXPECTED)
  expect(items.at(-2)!.kind).toBe('release_note')
})

test('sort=project : les pages se suivent sans trou ni doublon, quelle que soit leur taille', async () => {
  const all = (await list('sort=project')).items.map((i) => i.id)
  for (const size of [1, 2, 3, 5]) {
    const ids: string[] = []
    for (let page = 1; page <= Math.ceil(all.length / size) + 1; page++) {
      const { items, total } = await list(`sort=project&page_size=${size}&page=${page}`)
      expect(total).toBe(all.length)
      ids.push(...items.map((i) => i.id))
    }
    expect(ids).toEqual(all)
  }
})

test('sort=project : filtres respectés', async () => {
  expect((await list('sort=project&kind=release_note')).items).toHaveLength(1)
  expect((await list('sort=project&project_slug=alpha&version=1.9.0')).items).toHaveLength(2)
})

test('sans sort : du plus récent au plus ancien', async () => {
  expect((await list('')).items[0]!.id).toBe('7')
})
