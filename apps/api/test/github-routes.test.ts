import { afterEach, expect, test } from 'bun:test'
import { verifyApiKey } from '../src/services/apikeys.ts'
import { renderWorkflow } from '../src/services/workflow-template.ts'
import { BASE, createTestContext } from './helpers.ts'

let ctx: ReturnType<typeof createTestContext>
afterEach(() => ctx.cleanup())

const cookiesOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0]!)
    .join('; ')

const call = async (method: string, path: string, opts: { cookie?: string; body?: unknown } = {}) =>
  ctx.app.handle(
    new Request(`${BASE}${path}`, {
      method,
      headers: {
        cookie: opts.cookie ?? (await ctx.login()),
        ...(opts.body ? { 'content-type': 'application/json' } : {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    }),
  )

const configurer = () =>
  ctx.repo.saveGitHubApp({ app_id: 42, slug: 'release-hub-test', client_id: 'Iv1.test', pem: 'PEM' })

test('non admin → 403 sur /api/github', async () => {
  ctx = createTestContext({}, { ownerIds: () => [] })
  expect((await call('GET', '/api/github')).status).toBe(403)
  expect((await call('POST', '/api/github/connect', { body: { repo: 'o/r', project_slug: 'r' } })).status).toBe(403)
})

test('état : non configuré, puis configuré avec liens d’installation', async () => {
  ctx = createTestContext()
  expect(await (await call('GET', '/api/github')).json()).toMatchObject({
    configured: false,
    webhook_url: 'https://hooks.example.test',
    links: [],
  })
  configurer()
  expect(await (await call('GET', '/api/github')).json()).toMatchObject({
    configured: true,
    app: {
      slug: 'release-hub-test',
      install_url: 'https://github.com/apps/release-hub-test/installations/new',
      settings_url: 'https://github.com/settings/apps/release-hub-test',
    },
  })
})

test('manifest : permissions exactes, aucun webhook, cookie de state', async () => {
  ctx = createTestContext()
  const res = await call('POST', '/api/github/manifest')
  expect(res.status).toBe(200)
  const { action, manifest } = (await res.json()) as { action: string; manifest: string }
  const state = new URL(action).searchParams.get('state')
  expect(action).toStartWith('https://github.com/settings/apps/new?state=')
  expect(cookiesOf(res)).toContain(`drh_gh_state=${state}`)
  const m = JSON.parse(manifest)
  expect(m.default_permissions).toEqual({
    contents: 'write',
    pull_requests: 'write',
    workflows: 'write',
    secrets: 'write',
    actions_variables: 'write',
    metadata: 'read',
  })
  expect(m.public).toBe(false)
  // GitHub exige hook_attributes.url même pour un webhook inactif (« "url" wasn't supplied »).
  expect(m.hook_attributes).toEqual({ url: 'https://hub.example.test/api/github/webhook', active: false })
  expect(m.redirect_url).toBe('https://hub.example.test/api/github/manifest/callback')
  expect(m.setup_url).toBe('https://hub.example.test/github')
  expect(m.setup_on_update).toBe(true)
  expect(m.name.length).toBeLessThanOrEqual(34)
})

test('callback du manifest : state absent ou différent → 400 sans rien écrire ; bon state → app enregistrée', async () => {
  ctx = createTestContext()
  const session = await ctx.login()
  const manifest = await call('POST', '/api/github/manifest', { cookie: session })
  const state = new URL(((await manifest.json()) as { action: string }).action).searchParams.get('state')
  const avecState = `${session}; ${cookiesOf(manifest)}`

  expect((await call('GET', `/api/github/manifest/callback?code=c&state=${state}`, { cookie: session })).status).toBe(400)
  expect((await call('GET', '/api/github/manifest/callback?code=c&state=autre', { cookie: avecState })).status).toBe(400)
  expect(ctx.repo.getGitHubApp()).toBeNull()

  const ok = await call('GET', `/api/github/manifest/callback?code=c&state=${state}`, { cookie: avecState })
  expect(ok.status).toBe(302)
  expect(ok.headers.get('location')).toBe('https://hub.example.test/github')
  expect(ctx.repo.getGitHubApp()).toMatchObject({ app_id: 42, slug: 'release-hub-test' })
  expect(ctx.github.calls).toContain('convertManifest c')
})

test('brancher sans lien public → 409, aucune clé créée', async () => {
  ctx = createTestContext({ webhookPublicUrl: '' })
  configurer()
  const res = await call('POST', '/api/github/connect', { body: { repo: 'o/r', project_slug: 'r' } })
  expect(res.status).toBe(409)
  expect(await res.json()).toMatchObject({ error: 'no_webhook_url' })
  expect(ctx.repo.listApiKeys().filter((k) => k.name.startsWith('github:'))).toHaveLength(0)
})

test('brancher : branche, workflow, PR, puis variables et secret — dans cet ordre', async () => {
  ctx = createTestContext()
  configurer()
  const res = await call('POST', '/api/github/connect', { body: { repo: 'o/r', project_slug: 'mon-projet' } })
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ pr_url: 'https://github.com/o/r/pull/1', project_slug: 'mon-projet' })
  expect(ctx.github.calls).toEqual([
    'installation 7',
    'ensureBranch release-hub/annonce main',
    'putFile .github/workflows/release-hub.yml',
    'ensurePullRequest',
    'setVariable RELEASE_HUB_URL=https://hooks.example.test',
    'setSecret RELEASE_HUB_KEY',
    'setVariable RELEASE_HUB_PROJECT=mon-projet',
  ])
  expect(verifyApiKey(ctx.repo, ctx.github.secrets.RELEASE_HUB_KEY, 'ingest')).toBe(true)
  expect(ctx.github.files['.github/workflows/release-hub.yml']).toContain('${{ vars.RELEASE_HUB_URL }}')
  expect(ctx.repo.getGitHubLink('o/r')).toMatchObject({ project_slug: 'mon-projet', pr_url: 'https://github.com/o/r/pull/1' })
})

test('rebrancher : l’ancienne clé est révoquée, un seul lien', async () => {
  ctx = createTestContext()
  configurer()
  await call('POST', '/api/github/connect', { body: { repo: 'o/r', project_slug: 'r' } })
  const ancienne = ctx.github.secrets.RELEASE_HUB_KEY
  await call('POST', '/api/github/connect', { body: { repo: 'o/r', project_slug: 'r' } })
  expect(verifyApiKey(ctx.repo, ancienne, 'ingest')).toBe(false)
  expect(verifyApiKey(ctx.repo, ctx.github.secrets.RELEASE_HUB_KEY, 'ingest')).toBe(true)
  expect(ctx.repo.listGitHubLinks()).toHaveLength(1)
})

test('échec GitHub en cours de route → 502 et la nouvelle clé est révoquée', async () => {
  ctx = createTestContext()
  configurer()
  ctx.github.fail = 'setVariable RELEASE_HUB_URL'
  const res = await call('POST', '/api/github/connect', { body: { repo: 'o/r', project_slug: 'r' } })
  expect(res.status).toBe(502)
  expect(await res.json()).toMatchObject({ error: 'github' })
  expect(ctx.repo.listApiKeys().filter((k) => k.name.startsWith('github:') && !k.revoked_at)).toHaveLength(0)
  expect(ctx.repo.getGitHubLink('o/r')).toBeNull()
})

test('dépôt inconnu de l’app → 404 ; slug invalide → 422', async () => {
  ctx = createTestContext()
  configurer()
  expect((await call('POST', '/api/github/connect', { body: { repo: 'x/y', project_slug: 'r' } })).status).toBe(404)
  expect((await call('POST', '/api/github/connect', { body: { repo: 'o/r', project_slug: 'Pas Bon!' } })).status).toBe(422)
})

test('débrancher : clé révoquée, lien supprimé ; supprimer la liaison révoque tout', async () => {
  ctx = createTestContext()
  configurer()
  await call('POST', '/api/github/connect', { body: { repo: 'o/r', project_slug: 'r' } })
  const cle = ctx.github.secrets.RELEASE_HUB_KEY
  expect((await call('DELETE', '/api/github/links/o/r')).status).toBe(200)
  expect(verifyApiKey(ctx.repo, cle, 'ingest')).toBe(false)
  expect(ctx.repo.getGitHubLink('o/r')).toBeNull()

  await call('POST', '/api/github/connect', { body: { repo: 'o/r', project_slug: 'r' } })
  const cle2 = ctx.github.secrets.RELEASE_HUB_KEY
  expect((await call('DELETE', '/api/github')).status).toBe(200)
  expect(verifyApiKey(ctx.repo, cle2, 'ingest')).toBe(false)
  expect(ctx.repo.getGitHubApp()).toBeNull()
})

test('liste des dépôts avec leur état', async () => {
  ctx = createTestContext()
  configurer()
  await call('POST', '/api/github/connect', { body: { repo: 'o/r', project_slug: 'r' } })
  expect(await (await call('GET', '/api/github/repos')).json()).toEqual([
    { full_name: 'o/r', installation_id: 7, default_branch: 'main', private: false, linked: true, pr_url: 'https://github.com/o/r/pull/1', project_slug: 'r' },
  ])
})

test('la clé posée dans un dépôt ne publie que pour son projet', async () => {
  ctx = createTestContext()
  configurer()
  await call('POST', '/api/github/connect', { body: { repo: 'o/r', project_slug: 'mon-projet' } })
  const cle = ctx.github.secrets.RELEASE_HUB_KEY!
  const envoyer = (projet: string) => {
    const form = new FormData()
    for (const [k, v] of Object.entries({ project_slug: projet, kind: 'alert', version: '1', title: 't' })) form.append(k, v)
    return ctx.app.handle(new Request(`${BASE}/api/webhooks/ingest`, { method: 'POST', headers: { 'x-api-key': cle }, body: form }))
  }
  expect((await envoyer('mon-projet')).status).toBe(201)
  const autre = await envoyer('autre-projet')
  expect(autre.status).toBe(403)
  expect(await autre.json()).toMatchObject({ error: 'forbidden_project' })
})

const activeKeys = () => ctx.repo.listApiKeys().filter((k) => k.name.startsWith('github:') && !k.revoked_at)

test('rebrancher qui échoue avant la pose du secret : le dépôt garde sa clé et son lien', async () => {
  ctx = createTestContext()
  configurer()
  await call('POST', '/api/github/connect', { body: { repo: 'o/r', project_slug: 'r' } })
  const ancienne = ctx.github.secrets.RELEASE_HUB_KEY
  ctx.github.fail = 'ensurePullRequest'
  expect((await call('POST', '/api/github/connect', { body: { repo: 'o/r', project_slug: 'r' } })).status).toBe(502)
  expect(ctx.github.secrets.RELEASE_HUB_KEY).toBe(ancienne)
  expect(verifyApiKey(ctx.repo, ancienne, 'ingest')).toBe(true)
  expect(ctx.repo.getGitHubLink('o/r')).not.toBeNull()
  expect(activeKeys()).toHaveLength(1)
})

test('échec après la pose du secret : la nouvelle clé reste valide et le lien est à jour', async () => {
  ctx = createTestContext()
  configurer()
  await call('POST', '/api/github/connect', { body: { repo: 'o/r', project_slug: 'r' } })
  const ancienne = ctx.github.secrets.RELEASE_HUB_KEY
  ctx.github.fail = 'setVariable RELEASE_HUB_PROJECT'
  expect((await call('POST', '/api/github/connect', { body: { repo: 'o/r', project_slug: 'r' } })).status).toBe(502)
  const nouvelle = ctx.github.secrets.RELEASE_HUB_KEY
  expect(nouvelle).not.toBe(ancienne)
  expect(verifyApiKey(ctx.repo, nouvelle, 'ingest')).toBe(true)
  expect(verifyApiKey(ctx.repo, ancienne, 'ingest')).toBe(false)
  expect(activeKeys()).toHaveLength(1)
})

test('workflow déjà fusionné à l’identique : ni branche, ni fichier, ni PR', async () => {
  ctx = createTestContext()
  configurer()
  ctx.github.defaultBranchWorkflow = renderWorkflow()
  const res = await call('POST', '/api/github/connect', { body: { repo: 'o/r', project_slug: 'r' } })
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ pr_url: null, project_slug: 'r' })
  expect(ctx.github.calls.some((c) => /^(ensureBranch|putFile|ensurePullRequest)/.test(c))).toBe(false)
  expect(verifyApiKey(ctx.repo, ctx.github.secrets.RELEASE_HUB_KEY, 'ingest')).toBe(true)
})

test('le callback efface le cookie de state sur son propre chemin', async () => {
  ctx = createTestContext()
  const session = await ctx.login()
  const manifest = await call('POST', '/api/github/manifest', { cookie: session })
  const state = new URL(((await manifest.json()) as { action: string }).action).searchParams.get('state')
  const ok = await call('GET', `/api/github/manifest/callback?code=c&state=${state}`, { cookie: `${session}; ${cookiesOf(manifest)}` })
  const efface = ok.headers.getSetCookie().find((c) => c.startsWith('drh_gh_state='))!
  expect(efface).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/i)
  expect(efface).toContain('Path=/api/github')
})

test('l’état expose PUBLIC_URL (la création de l’app doit partir de cette adresse)', async () => {
  ctx = createTestContext()
  expect(await (await call('GET', '/api/github')).json()).toMatchObject({ public_url: 'https://hub.example.test' })
})

test('dépôts : branchés d’abord, dans l’ordre de branchement, puis les autres par nom', async () => {
  ctx = createTestContext()
  configurer()
  ctx.context.github.listRepositories = async () =>
    ['o/d', 'o/b', 'o/a', 'o/c'].map((full_name) => ({ full_name, installation_id: 7, default_branch: 'main', private: false }))
  for (const nom of ['c', 'b']) await call('POST', '/api/github/connect', { body: { repo: `o/${nom}`, project_slug: nom } })
  const depots = (await (await call('GET', '/api/github/repos')).json()) as { full_name: string }[]
  expect(depots.map((d) => d.full_name)).toEqual(['o/c', 'o/b', 'o/a', 'o/d'])
})
