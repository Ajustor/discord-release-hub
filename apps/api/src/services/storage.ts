import { mkdir, rm } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'

/** Rend un segment sûr pour un chemin de fichier. */
export const safeSegment = (value: string): string => value.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '_')

export const createStorage = (rootDir: string) => {
  const root = resolve(rootDir)

  const absolute = (relativePath: string): string => {
    const full = resolve(root, relativePath)
    if (full !== root && !full.startsWith(root + sep)) throw new Error('Chemin hors du répertoire des artefacts')
    return full
  }

  return {
    root,
    absolute,

    /** Écrit le fichier et renvoie son chemin relatif à la racine des artefacts. */
    async save(projectSlug: string, version: string, fileName: string, data: Uint8Array | string): Promise<string> {
      const dir = join(root, safeSegment(projectSlug), safeSegment(version))
      await mkdir(dir, { recursive: true })
      const full = join(dir, safeSegment(fileName))
      await Bun.write(full, data)
      return relative(root, full)
    },

    async remove(relativePath: string): Promise<void> {
      await rm(absolute(relativePath), { force: true })
    },

    file(relativePath: string) {
      return Bun.file(absolute(relativePath))
    },
  }
}

export type Storage = ReturnType<typeof createStorage>
