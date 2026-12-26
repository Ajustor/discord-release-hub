import type { Repo } from '../db/repo.ts'
import type { Storage } from './storage.ts'

/** Purge les artefacts expirés (base + disque) et les sessions périmées. */
export const runRetention = async (repo: Repo, storage: Storage, retentionDays: number): Promise<number> => {
  repo.purgeExpiredSessions()
  if (retentionDays <= 0) return 0
  const paths = repo.purgeArtifactsOlderThan(retentionDays)
  await Promise.all(paths.map((p) => storage.remove(p).catch(() => {})))
  return paths.length
}
