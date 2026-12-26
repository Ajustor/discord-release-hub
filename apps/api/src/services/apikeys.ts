import type { Repo } from '../db/repo.ts'

/** `ingest` : tous les projets ; `ingest:<slug>` : un seul projet (clés posées dans un dépôt GitHub). */
export type Scope = 'ingest' | `ingest:${string}`

const hash = (key: string): string => new Bun.CryptoHasher('sha256').update(key).digest('hex')

export const createApiKey = (repo: Repo, name: string, scopes: Scope[] = ['ingest']) => {
  const raw = `drh_${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')}`
  const id = crypto.randomUUID()
  repo.insertApiKey({ id, name, key_hash: hash(raw), scopes_json: JSON.stringify(scopes) })
  return { id, name, key: raw }
}

const scopesOf = (repo: Repo, raw: string | null | undefined): string[] => {
  if (!raw) return []
  const key = repo.findActiveApiKeyByHash(hash(raw))
  if (!key) return []
  try {
    return JSON.parse(key.scopes_json) as string[]
  } catch {
    return []
  }
}

/** Clé active portant ce droit ; pour `ingest`, une clé limitée à un projet compte aussi. */
export const verifyApiKey = (repo: Repo, raw: string | null | undefined, scope: Scope): boolean => {
  const scopes = scopesOf(repo, raw)
  return scopes.includes(scope) || (scope === 'ingest' && scopes.some((s) => s.startsWith('ingest:')))
}

/** La clé peut-elle publier pour ce projet ? */
export const canIngestProject = (repo: Repo, raw: string | null | undefined, projectSlug: string): boolean => {
  const scopes = scopesOf(repo, raw)
  return scopes.includes('ingest') || scopes.includes(`ingest:${projectSlug}`)
}
