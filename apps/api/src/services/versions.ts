export interface VersionGroup {
  project_slug: string
  version: string
  count: number
  /** Date du dernier artefact de la version. */
  last_at: string
}

/** « v1.2.0-rc.1+build » → nombres [1, 2, 0] et préversion « rc.1 » ; `null` si ce n'est pas un numéro. */
const parse = (version: string): { numbers: number[]; pre: string } | null => {
  const match = /^v?(\d+(?:\.\d+)*)(?:[-_.]([^+]*))?(?:\+.*)?$/i.exec(version.trim())
  return match ? { numbers: match[1]!.split('.').map(Number), pre: match[2] ?? '' } : null
}

const compareText = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true })

/** Versions récentes d'abord : numéros décroissants, puis versions sans numéro (hash, « nightly »…) par date. */
const compareVersions = (a: VersionGroup, b: VersionGroup): number => {
  const [x, y] = [parse(a.version), parse(b.version)]
  if (x && y) {
    for (let i = 0; i < Math.max(x.numbers.length, y.numbers.length); i++) {
      const diff = (y.numbers[i] ?? 0) - (x.numbers[i] ?? 0)
      if (diff !== 0) return diff
    }
    // Une version finale passe avant ses préversions.
    if (Boolean(x.pre) !== Boolean(y.pre)) return x.pre ? 1 : -1
    const pre = compareText(y.pre, x.pre)
    if (pre !== 0) return pre
  } else if (x || y) {
    return x ? -1 : 1
  }
  return b.last_at.localeCompare(a.last_at) || compareText(a.version, b.version)
}

/** Projets par ordre alphabétique, puis versions de la plus récente à la plus ancienne. */
export const compareGroups = (a: VersionGroup, b: VersionGroup): number =>
  compareText(a.project_slug, b.project_slug) || compareVersions(a, b)
