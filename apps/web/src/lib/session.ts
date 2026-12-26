import { signal } from '@ajustor/speedster'
import { api, ErreurApi, type Utilisateur } from './api.ts'

/** `undefined` : pas encore su ; `null` : non connecté. */
export const utilisateur = signal<Utilisateur | null | undefined>(undefined)

let enCours: Promise<void> | null = null

export const chargerSession = (): Promise<void> => {
  enCours ??= api
    .moi()
    .then((u) => utilisateur.set(u))
    .catch((erreur: unknown) => {
      utilisateur.set(null)
      if (!(erreur instanceof ErreurApi && erreur.status === 401)) console.error(erreur)
    })
  return enCours
}

export const deconnecter = async (): Promise<void> => {
  await api.deconnexion().catch(() => {})
  utilisateur.set(null)
  enCours = null
}
