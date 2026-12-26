import type { Repo } from '../db/repo.ts'

export type Scope = 'ingest'

const hash = (key: string): string => new Bun.CryptoHasher('sha256').update(key).digest('hex')

export const createApiKey = (repo: Repo, name: string, scopes: Scope[] = ['ingest']) => {
  const raw = `drh_${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')}`
  const id = crypto.randomUUID()
  repo.insertApiKey({ id, name, key_hash: hash(raw), scopes_json: JSON.stringify(scopes) })
  return { id, name, key: raw }
}

export const verifyApiKey = (repo: Repo, raw: string | null | undefined, scope: Scope): boolean => {
  if (!raw) return false
  const key = repo.findActiveApiKeyByHash(hash(raw))
  if (!key) return false
  try {
    return (JSON.parse(key.scopes_json) as string[]).includes(scope)
  } catch {
    return false
  }
}
