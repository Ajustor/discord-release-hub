import type { DepotGitHub } from './api.ts'

export interface ChoixDepot {
  slug: string
  /** « dépôt — propriétaire » : le nom d'abord, pour le retrouver en tapant ses premières lettres. */
  libelle: string
  depot: DepotGitHub
}

const normaliser = (texte: string) =>
  texte
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .slice(0, 64)

export const slugParDefaut = (depot: DepotGitHub): string =>
  depot.project_slug ?? normaliser(depot.full_name.split('/')[1] ?? '')

/**
 * Dépôts proposés comme projets, chacun avec un slug distinct : les dépôts branchés gardent le leur,
 * un homonyme d'un autre propriétaire reçoit « propriétaire-dépôt ».
 */
export const choixDepots = (depots: DepotGitHub[]): ChoixDepot[] => {
  const pris = new Set<string>()
  const choix: ChoixDepot[] = []
  for (const depot of [...depots].sort((a, b) => Number(b.linked) - Number(a.linked))) {
    let slug = slugParDefaut(depot)
    if (pris.has(slug)) slug = depot.linked ? '' : normaliser(depot.full_name.replace('/', '-'))
    if (!slug || pris.has(slug)) continue
    pris.add(slug)
    const [proprietaire = '', nom = ''] = depot.full_name.split('/')
    choix.push({ slug, libelle: `${nom} — ${proprietaire}`, depot })
  }
  return choix.sort((a, b) => a.libelle.localeCompare(b.libelle))
}
