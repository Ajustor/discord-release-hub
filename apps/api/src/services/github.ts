import { createPrivateKey } from 'node:crypto'
import sodium from 'libsodium-wrappers'
import type { GitHubAppRow } from '../db/repo.ts'

const API = 'https://api.github.com'

export class GitHubError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export interface GitHubRepository {
  full_name: string
  installation_id: number
  default_branch: string
  private: boolean
}

/** Opérations sur un dépôt, avec le jeton d'une installation. */
export interface RepoClient {
  getRepo(full: string): Promise<{ default_branch: string }>
  /** Contenu texte d'un fichier sur une branche, ou null s'il n'existe pas. */
  getFile(full: string, path: string, ref: string): Promise<string | null>
  setSecret(full: string, name: string, value: string): Promise<void>
  setVariable(full: string, name: string, value: string): Promise<void>
  ensureBranch(full: string, branch: string, from: string): Promise<void>
  putFile(full: string, branch: string, path: string, content: string, message: string): Promise<void>
  ensurePullRequest(full: string, head: string, base: string, title: string, body: string): Promise<string>
}

/** Ce dont les routes ont besoin de GitHub — remplaçable en test. */
export interface GitHubApi {
  convertManifest(code: string): Promise<{ id: number; slug: string; client_id: string; pem: string }>
  listRepositories(app: GitHubAppRow): Promise<GitHubRepository[]>
  installationClient(app: GitHubAppRow, installationId: number): Promise<RepoClient>
}

const b64url = (data: string | Uint8Array | ArrayBuffer) =>
  Buffer.from(typeof data === 'string' ? data : new Uint8Array(data)).toString('base64url')

/** JWT d'application (RS256), valable 10 minutes avec une marge d'horloge d'une minute. */
export const appJwt = async (app: GitHubAppRow, now = Math.floor(Date.now() / 1000)): Promise<string> => {
  // GitHub fournit du PKCS#1 ; WebCrypto n'importe que du PKCS#8.
  const pkcs8 = createPrivateKey(app.pem).export({ type: 'pkcs8', format: 'der' })
  const key = await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, [
    'sign',
  ])
  const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(
    JSON.stringify({ iat: now - 60, exp: now + 540, iss: String(app.app_id) }),
  )}`
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned))
  return `${unsigned}.${b64url(signature)}`
}

/** Chiffre un secret Actions (sealed box libsodium) avec la clé publique du dépôt. */
export const sealSecret = async (publicKeyB64: string, value: string): Promise<string> => {
  await sodium.ready
  const sealed = sodium.crypto_box_seal(sodium.from_string(value), Buffer.from(publicKeyB64, 'base64'))
  return Buffer.from(sealed).toString('base64')
}

export const createGitHubApi = (fetchImpl: typeof fetch = fetch): GitHubApi => {
  const call = async <T>(token: string | null, method: string, path: string, body?: unknown): Promise<T> => {
    const res = await fetchImpl(`${API}${path}`, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'release-hub',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    if (!res.ok) {
      // Seul le message d'erreur de GitHub est repris, jamais le corps envoyé (secrets).
      const message = ((await res.json().catch(() => ({}))) as { message?: string }).message ?? res.statusText
      throw new GitHubError(res.status, `GitHub ${method} ${path.split('?')[0]} → ${res.status} : ${message}`)
    }
    return (res.status === 204 ? undefined : await res.json().catch(() => undefined)) as T
  }

  const notFound = (e: unknown) => e instanceof GitHubError && e.status === 404

  const installationToken = async (app: GitHubAppRow, installationId: number) =>
    (await call<{ token: string }>(await appJwt(app), 'POST', `/app/installations/${installationId}/access_tokens`)).token

  const repoClient = (token: string): RepoClient => ({
    getRepo: (full) => call(token, 'GET', `/repos/${full}`),

    async getFile(full, path, ref) {
      try {
        const file = await call<{ content?: string }>(token, 'GET', `/repos/${full}/contents/${path}?ref=${encodeURIComponent(ref)}`)
        return file.content === undefined ? null : Buffer.from(file.content, 'base64').toString('utf8')
      } catch (e) {
        if (notFound(e)) return null
        throw e
      }
    },

    async setSecret(full, name, value) {
      const key = await call<{ key: string; key_id: string }>(token, 'GET', `/repos/${full}/actions/secrets/public-key`)
      await call(token, 'PUT', `/repos/${full}/actions/secrets/${name}`, {
        encrypted_value: await sealSecret(key.key, value),
        key_id: key.key_id,
      })
    },

    async setVariable(full, name, value) {
      try {
        await call(token, 'PATCH', `/repos/${full}/actions/variables/${name}`, { name, value })
      } catch (e) {
        if (!notFound(e)) throw e
        await call(token, 'POST', `/repos/${full}/actions/variables`, { name, value })
      }
    },

    async ensureBranch(full, branch, from) {
      try {
        await call(token, 'GET', `/repos/${full}/git/ref/heads/${branch}`)
        return
      } catch (e) {
        if (!notFound(e)) throw e
      }
      const base = await call<{ object: { sha: string } }>(token, 'GET', `/repos/${full}/git/ref/heads/${from}`)
      await call(token, 'POST', `/repos/${full}/git/refs`, { ref: `refs/heads/${branch}`, sha: base.object.sha })
    },

    async putFile(full, branch, path, content, message) {
      let sha: string | undefined
      try {
        sha = (
          await call<{ sha: string }>(token, 'GET', `/repos/${full}/contents/${path}?ref=${encodeURIComponent(branch)}`)
        ).sha
      } catch (e) {
        if (!notFound(e)) throw e
      }
      await call(token, 'PUT', `/repos/${full}/contents/${path}`, {
        message,
        branch,
        content: Buffer.from(content).toString('base64'),
        ...(sha ? { sha } : {}),
      })
    },

    async ensurePullRequest(full, head, base, title, body) {
      const owner = full.split('/')[0]
      const open = await call<{ html_url: string }[]>(
        token,
        'GET',
        `/repos/${full}/pulls?head=${encodeURIComponent(`${owner}:${head}`)}&state=open`,
      )
      if (open[0]) return open[0].html_url
      return (await call<{ html_url: string }>(token, 'POST', `/repos/${full}/pulls`, { title, body, head, base })).html_url
    },
  })

  return {
    async convertManifest(code) {
      const app = await call<{ id: number; slug: string; client_id: string; pem: string }>(
        null,
        'POST',
        `/app-manifests/${encodeURIComponent(code)}/conversions`,
      )
      // On ne garde que le nécessaire : client_secret et webhook_secret sont ignorés.
      return { id: app.id, slug: app.slug, client_id: app.client_id, pem: app.pem }
    },

    async listRepositories(app) {
      const installations = await call<{ id: number }[]>(await appJwt(app), 'GET', '/app/installations?per_page=100')
      const repos: GitHubRepository[] = []
      for (const installation of installations) {
        const token = await installationToken(app, installation.id)
        for (let page = 1; ; page++) {
          const res = await call<{
            repositories: { full_name: string; default_branch: string; private: boolean }[]
          }>(token, 'GET', `/installation/repositories?per_page=100&page=${page}`)
          for (const r of res.repositories)
            repos.push({ full_name: r.full_name, installation_id: installation.id, default_branch: r.default_branch, private: r.private })
          if (res.repositories.length < 100) break
        }
      }
      return repos.sort((a, b) => a.full_name.localeCompare(b.full_name))
    },

    async installationClient(app, installationId) {
      return repoClient(await installationToken(app, installationId))
    },
  }
}
