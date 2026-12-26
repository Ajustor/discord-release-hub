import { expect, test } from 'bun:test'
import { generateKeyPairSync } from 'node:crypto'
import sodium from 'libsodium-wrappers'
import type { GitHubAppRow } from '../src/db/repo.ts'
import { appJwt, createGitHubApi, sealSecret } from '../src/services/github.ts'

// GitHub fournit une clé PKCS#1 (« BEGIN RSA PRIVATE KEY »).
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const app: GitHubAppRow = {
  app_id: 42,
  slug: 'hub',
  client_id: 'Iv1.x',
  pem: privateKey.export({ type: 'pkcs1', format: 'pem' }).toString(),
  created_at: '',
}

const b64url = (s: string) => Buffer.from(s, 'base64url')

test('appJwt : RS256 signé par la clé de l’app, iss = app_id, 10 min de validité', async () => {
  const jwt = await appJwt(app, 1_700_000_000)
  const [h, p, sig] = jwt.split('.')
  expect(JSON.parse(b64url(h!).toString())).toEqual({ alg: 'RS256', typ: 'JWT' })
  const payload = JSON.parse(b64url(p!).toString())
  expect(payload.iss).toBe('42')
  expect(payload.exp - payload.iat).toBe(600)
  const key = await crypto.subtle.importKey(
    'spki',
    publicKey.export({ type: 'spki', format: 'der' }),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify'],
  )
  expect(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64url(sig!), new TextEncoder().encode(`${h}.${p}`))).toBe(true)
})

test('sealSecret : déchiffrable avec la clé privée du dépôt', async () => {
  await sodium.ready
  const kp = sodium.crypto_box_keypair()
  const sealed = await sealSecret(Buffer.from(kp.publicKey).toString('base64'), 'drh_x')
  const opened = sodium.crypto_box_seal_open(Buffer.from(sealed, 'base64'), kp.publicKey, kp.privateKey)
  expect(new TextDecoder().decode(opened)).toBe('drh_x')
})

/** Faux GitHub : répond selon « MÉTHODE chemin », enregistre les appels. */
const fakeFetch = (routes: Record<string, unknown>) => {
  const calls: { method: string; path: string; body: unknown }[] = []
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    const path = url.pathname + url.search
    calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    const key = `${method} ${path}`
    if (key.startsWith('POST /app/installations/')) return Response.json({ token: 'ghs_x' })
    if (!(key in routes)) return Response.json({ message: 'Not Found' }, { status: 404 })
    return Response.json(routes[key])
  }) as typeof fetch
  return { impl, calls }
}

test('ensurePullRequest : réutilise la PR ouverte existante', async () => {
  const f = fakeFetch({
    'GET /repos/o/r/pulls?head=o%3Arelease-hub%2Fannonce&state=open': [{ html_url: 'u' }],
  })
  const client = await createGitHubApi(f.impl).installationClient(app, 7)
  expect(await client.ensurePullRequest('o/r', 'release-hub/annonce', 'main', 'T', 'B')).toBe('u')
  expect(f.calls.some((c) => c.method === 'POST' && c.path === '/repos/o/r/pulls')).toBe(false)
})

test('putFile : réutilise le sha du fichier existant', async () => {
  const f = fakeFetch({
    'GET /repos/o/r/contents/.github/workflows/release-hub.yml?ref=release-hub%2Fannonce': { sha: 's1' },
    'PUT /repos/o/r/contents/.github/workflows/release-hub.yml': { content: {} },
  })
  const client = await createGitHubApi(f.impl).installationClient(app, 7)
  await client.putFile('o/r', 'release-hub/annonce', '.github/workflows/release-hub.yml', 'x', 'm')
  const put = f.calls.find((c) => c.method === 'PUT')!
  expect(put.body).toMatchObject({ sha: 's1', branch: 'release-hub/annonce', content: Buffer.from('x').toString('base64') })
})

test('setVariable : PATCH puis POST si la variable n’existe pas', async () => {
  const f = fakeFetch({ 'POST /repos/o/r/actions/variables': {} })
  const client = await createGitHubApi(f.impl).installationClient(app, 7)
  await client.setVariable('o/r', 'RELEASE_HUB_URL', 'https://h')
  expect(f.calls.filter((c) => c.path.startsWith('/repos/o/r/actions/variables')).map((c) => c.method)).toEqual(['PATCH', 'POST'])
})

test('ensureBranch : branche déjà présente (PR fermée, branche restée) → aucune création', async () => {
  const f = fakeFetch({ 'GET /repos/o/r/git/ref/heads/release-hub/annonce': { object: { sha: 'a' } } })
  const client = await createGitHubApi(f.impl).installationClient(app, 7)
  await client.ensureBranch('o/r', 'release-hub/annonce', 'main')
  expect(f.calls.some((c) => c.method === 'POST' && c.path === '/repos/o/r/git/refs')).toBe(false)
})

test('ensureBranch : branche absente → créée depuis la branche par défaut', async () => {
  const f = fakeFetch({
    'GET /repos/o/r/git/ref/heads/main': { object: { sha: 'base' } },
    'POST /repos/o/r/git/refs': {},
  })
  const client = await createGitHubApi(f.impl).installationClient(app, 7)
  await client.ensureBranch('o/r', 'release-hub/annonce', 'main')
  expect(f.calls.find((c) => c.path === '/repos/o/r/git/refs')?.body).toEqual({ ref: 'refs/heads/release-hub/annonce', sha: 'base' })
})
