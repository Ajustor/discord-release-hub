import { afterEach, beforeEach, expect, test } from 'bun:test'
import { createTestContext } from './helpers.ts'

let ctx: ReturnType<typeof createTestContext>
beforeEach(() => {
  ctx = createTestContext()
})
afterEach(() => ctx.cleanup())

const app = { app_id: 42, slug: 'release-hub-test', client_id: 'Iv1.abc', pem: '-----BEGIN RSA PRIVATE KEY-----\nx\n-----END RSA PRIVATE KEY-----' }
const count = (table: string) => (ctx.repo.db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n

test("l'app GitHub est unique et remplaçable", () => {
  expect(ctx.repo.getGitHubApp()).toBeNull()
  ctx.repo.saveGitHubApp(app)
  expect(ctx.repo.getGitHubApp()).toMatchObject({ app_id: 42, slug: 'release-hub-test' })
  ctx.repo.saveGitHubApp({ ...app, app_id: 43, slug: 'autre' })
  expect(count('github_app')).toBe(1)
  expect(ctx.repo.getGitHubApp()).toMatchObject({ app_id: 43, slug: 'autre' })
})

test('un dépôt branché deux fois ne donne qu’un lien', () => {
  const link = { repo_full_name: 'o/r', installation_id: 7, project_slug: 'r', api_key_id: 'k1', pr_url: null }
  ctx.repo.upsertGitHubLink(link)
  ctx.repo.upsertGitHubLink({ ...link, api_key_id: 'k2', pr_url: 'https://github.com/o/r/pull/1' })
  expect(ctx.repo.listGitHubLinks()).toHaveLength(1)
  expect(ctx.repo.getGitHubLink('o/r')).toMatchObject({ api_key_id: 'k2', pr_url: 'https://github.com/o/r/pull/1' })
  ctx.repo.deleteGitHubLink('o/r')
  expect(ctx.repo.getGitHubLink('o/r')).toBeNull()
})

test("supprimer l'app efface aussi les liens", () => {
  ctx.repo.saveGitHubApp(app)
  ctx.repo.upsertGitHubLink({ repo_full_name: 'o/r', installation_id: 7, project_slug: 'r', api_key_id: 'k', pr_url: null })
  ctx.repo.deleteGitHubApp()
  expect(count('github_app')).toBe(0)
  expect(count('github_links')).toBe(0)
})

test('configuration : lien public et admins', () => {
  expect(ctx.config.webhookPublicUrl).toBe('https://hooks.example.test')
  expect(ctx.config.adminUserIds).toEqual([])
})

test('ordre de branchement : liens et abonnements, inchangé quand on rebranche', () => {
  const lier = (nom: string, api_key_id = 'k') =>
    ctx.repo.upsertGitHubLink({ repo_full_name: `o/${nom}`, installation_id: 7, project_slug: nom, api_key_id, pr_url: null })
  for (const nom of ['zeta', 'alpha', 'milieu']) lier(nom)
  lier('zeta', 'k2')
  expect(ctx.repo.listGitHubLinks().map((l) => l.project_slug)).toEqual(['zeta', 'alpha', 'milieu'])

  ctx.repo.upsertGuild('g', 'G')
  const saved = ctx.repo.replaceSubscriptions(
    'g',
    ['b-libre', 'alpha', 'a-libre', '*', 'milieu', 'zeta'].map((project_slug) => ({
      project_slug,
      channel_id: 'c',
      event_type: 'release' as const,
      enabled: true,
    })),
  )
  expect(saved.map((s) => s.project_slug)).toEqual(['*', 'zeta', 'alpha', 'milieu', 'a-libre', 'b-libre'])
})
