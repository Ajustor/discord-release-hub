export type EventType = 'release' | 'screenshot' | 'alert'

export interface Utilisateur {
  id: string
  username: string
  avatar: string | null
}

export interface ServeurResume {
  id: string
  name: string
  icon: string | null
  bot_present: boolean
}

export interface Salon {
  id: string
  name: string
  type: 'text' | 'announcement'
}

export interface Role {
  id: string
  name: string
  color: number
}

export interface ServeurDetail {
  id: string
  name: string
  channels: Salon[]
  roles: Role[]
}

export interface Abonnement {
  id?: string
  channel_id: string
  project_slug: string
  event_type: EventType
  ping_role_id: string | null
  enabled: boolean
  template_json: string | null
}

export interface Artefact {
  id: string
  project_slug: string
  kind: 'screenshot' | 'release_note'
  version: string
  commit_sha: string | null
  title: string | null
  mime_type: string
  size_bytes: number
  created_at: string
  download_url: string
}

export interface PageArtefacts {
  items: Artefact[]
  total: number
  page: number
  page_size: number
}

export class ErreurApi extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

const appel = async <T>(chemin: string, init: RequestInit = {}): Promise<T> => {
  const reponse = await fetch(chemin, {
    credentials: 'same-origin',
    ...init,
    headers: { accept: 'application/json', ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers },
  })
  if (!reponse.ok) {
    let message = reponse.statusText
    try {
      const corps = (await reponse.json()) as { message?: string; error?: string }
      message = corps.message ?? corps.error ?? message
    } catch {
      // corps non JSON : on garde le statut
    }
    throw new ErreurApi(reponse.status, message)
  }
  return (await reponse.json()) as T
}

export const api = {
  moi: () => appel<Utilisateur>('/api/auth/me'),
  deconnexion: () => appel<{ ok: true }>('/api/auth/logout', { method: 'POST' }),
  serveurs: () => appel<{ invite_url: string | null; guilds: ServeurResume[] }>('/api/guilds'),
  serveur: (id: string) => appel<ServeurDetail>(`/api/guilds/${id}`),
  abonnements: (id: string) => appel<Abonnement[]>(`/api/guilds/${id}/subscriptions`),
  enregistrerAbonnements: (id: string, abonnements: Abonnement[]) =>
    appel<Abonnement[]>(`/api/guilds/${id}/subscriptions`, { method: 'PUT', body: JSON.stringify(abonnements) }),
  projets: () => appel<string[]>('/api/projects'),
  artefacts: (filtres: URLSearchParams, signal?: AbortSignal) =>
    appel<PageArtefacts>(`/api/artifacts?${filtres}`, signal ? { signal } : {}),
}

/** URL de connexion Discord, avec retour sur la page courante. */
export const urlConnexion = (retour: string): string => `/api/auth/login?next=${encodeURIComponent(retour)}`
