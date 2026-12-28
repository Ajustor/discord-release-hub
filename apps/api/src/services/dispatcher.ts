import type { Artifact, EventType, Repo, Subscription } from '../db/repo.ts'

/** Ce que le dispatcher demande au transport (Discord en prod, un double en test). */
export interface OutgoingFile {
  name: string
  path: string
}

export interface OutgoingEmbed {
  title: string
  description?: string | undefined
  color: number
  url?: string | undefined
  imageAttachment?: string | undefined
  fields: { name: string; value: string; inline?: boolean }[]
  footer?: string | undefined
  timestamp: string
}

/** Carte Discord (Components V2) : un conteneur coloré regroupant texte, captures et bouton. */
export interface OutgoingCard {
  color: number
  /** Blocs de texte Markdown, dans l'ordre d'affichage. */
  texts: string[]
  /** Noms des pièces jointes affichées en galerie. */
  images: string[]
  meta?: string | undefined
  link?: { label: string; url: string } | undefined
}

export interface OutgoingMessage {
  channelId: string
  /** Salon forum : titre du post à créer, et mots-clés pour choisir ses tags. */
  post: { title: string; tags: string[] }
  content?: string | undefined
  allowedRoleIds: string[]
  embeds: OutgoingEmbed[]
  /** Si présente, le message est envoyé en Components V2 et `embeds` est vide. */
  card?: OutgoingCard | undefined
  files: OutgoingFile[]
}

export interface Notifier {
  /**
   * Envoie le message. Dans un salon forum, crée un post et renvoie l'identifiant de son fil,
   * où doivent aller les messages suivants du même événement.
   */
  send(message: OutgoingMessage): Promise<string | undefined>
}

export interface IngestEvent {
  project_slug: string
  kind: EventType
  version: string
  commit_sha?: string | undefined
  title: string
  changelog?: string | undefined
  /** Artefacts image créés par l'ingestion, avec leur chemin absolu. */
  images: { artifact: Artifact; absolutePath: string }[]
}

/**
 * Cache mémoire des abonnements actifs, indexé par `project_slug:event_type`.
 * Invalidé à chaque écriture de configuration : la modification suivante
 * est donc prise en compte dès le webhook suivant, sans redémarrage.
 */
export const createSubscriptionCache = (repo: Repo) => {
  let index: Map<string, Subscription[]> | null = null

  const build = (): Map<string, Subscription[]> => {
    const map = new Map<string, Subscription[]>()
    for (const sub of repo.listActiveSubscriptions()) {
      const key = `${sub.project_slug}:${sub.event_type}`
      map.set(key, [...(map.get(key) ?? []), sub])
    }
    return map
  }

  return {
    match(projectSlug: string, eventType: EventType): Subscription[] {
      index ??= build()
      return [...(index.get(`${projectSlug}:${eventType}`) ?? []), ...(index.get(`*:${eventType}`) ?? [])]
    },
    invalidate(): void {
      index = null
    },
  }
}

export type SubscriptionCache = ReturnType<typeof createSubscriptionCache>

const COLORS: Record<EventType, number> = {
  release: 0x22c55e,
  screenshot: 0x3b82f6,
  alert: 0xef4444,
}

const LABELS: Record<EventType, string> = {
  release: '🚀 Nouvelle version',
  screenshot: '🖼️ Nouvelles captures',
  alert: '⚠️ Alerte',
}

/** Noms de tags de forum reconnus pour chaque type d'événement. */
const TAGS: Record<EventType, string[]> = {
  release: ['release', 'releases', 'version', 'nouvelle version'],
  screenshot: ['screenshot', 'screenshots', 'capture', 'captures'],
  alert: ['alert', 'alerts', 'alerte', 'alertes'],
}

/** Discord : 10 pièces jointes et 10 embeds max par message, description ≤ 4096. */
const MAX_FILES_PER_MESSAGE = 10
const MAX_DESCRIPTION = 4000
const MAX_POST_TITLE = 100
/** Components V2 : 4000 caractères de texte au total par message, URL de bouton ≤ 512. */
const MAX_CARD_TEXT = 4000
const MAX_CARD_CONTENT = 1500
const MAX_BUTTON_URL = 512

export interface Template {
  title?: string
  description?: string
  content?: string
  color?: number
}

const parseTemplate = (json: string | null): Template => {
  if (!json) return {}
  try {
    const value = JSON.parse(json) as unknown
    return typeof value === 'object' && value !== null ? (value as Template) : {}
  } catch {
    return {}
  }
}

const fill = (text: string, event: IngestEvent): string =>
  text.replace(/\{(project|version|title|changelog|commit|kind)\}/g, (_, key: string) => {
    switch (key) {
      case 'project':
        return event.project_slug
      case 'version':
        return event.version
      case 'title':
        return event.title
      case 'changelog':
        return event.changelog ?? ''
      case 'commit':
        return event.commit_sha ?? ''
      default:
        return event.kind
    }
  })

const truncate = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

export const buildMessages = (sub: Subscription, event: IngestEvent, publicUrl: string): OutgoingMessage[] => {
  const template = parseTemplate(sub.template_json)
  const mention = sub.ping_role_id ? `<@&${sub.ping_role_id}>` : ''
  const content = [mention, template.content ? fill(template.content, event) : ''].filter(Boolean).join(' ')

  const description = template.description ? fill(template.description, event) : event.changelog
  const fields: OutgoingEmbed['fields'] = [
    { name: 'Projet', value: `\`${event.project_slug}\``, inline: true },
    { name: 'Version', value: `\`${event.version}\``, inline: true },
  ]
  if (event.commit_sha) fields.push({ name: 'Commit', value: `\`${event.commit_sha.slice(0, 12)}\``, inline: true })

  const galleryUrl = `${publicUrl}/galerie?project=${encodeURIComponent(event.project_slug)}&version=${encodeURIComponent(event.version)}`

  const chunks: OutgoingFile[][] = []
  const files = event.images.map(({ artifact, absolutePath }) => ({
    name: `${artifact.id}.${absolutePath.split('.').pop()}`,
    path: absolutePath,
  }))
  for (let i = 0; i < files.length; i += MAX_FILES_PER_MESSAGE) chunks.push(files.slice(i, i + MAX_FILES_PER_MESSAGE))
  if (chunks.length === 0) chunks.push([])

  const title = truncate(template.title ? fill(template.title, event) : `${LABELS[event.kind]} — ${event.title}`, 256)
  const color = template.color ?? COLORS[event.kind]

  const defaultPostTitle = [`${event.project_slug} ${event.version}`, ...(event.title === event.version ? [] : [event.title])].join(' — ')
  const post = {
    title: truncate(
      ((template.title && fill(template.title, event).trim()) || defaultPostTitle).replace(/\s+/g, ' '),
      MAX_POST_TITLE,
    ),
    tags: [event.project_slug, ...TAGS[event.kind]],
  }

  if (sub.format === 'card') {
    const intro = truncate(content, MAX_CARD_CONTENT)
    const heading = `## ${title.replace(/\s+/g, ' ')}`
    const meta = `-# ${[...fields.map((f) => `${f.name} ${f.value}`), `<t:${Math.floor(Date.now() / 1000)}:f>`].join(' · ')}`
    // La limite porte sur l'ensemble des textes : le changelog prend ce qui reste.
    const body = description?.trim()
      ? truncate(description.trim(), MAX_CARD_TEXT - intro.length - heading.length - meta.length)
      : ''
    return chunks.map((chunk, i) => ({
      channelId: sub.channel_id,
      post,
      content: i === 0 && intro ? intro : undefined,
      allowedRoleIds: i === 0 && sub.ping_role_id ? [sub.ping_role_id] : [],
      files: chunk,
      embeds: [],
      card: {
        color,
        texts: i === 0 ? [heading, body].filter(Boolean) : [],
        images: chunk.map((f) => f.name),
        meta: i === 0 ? meta : undefined,
        link:
          i === 0 && event.images.length > 0 && galleryUrl.length <= MAX_BUTTON_URL
            ? { label: 'Voir la galerie', url: galleryUrl }
            : undefined,
      },
    }))
  }

  return chunks.map((chunk, i) => ({
    channelId: sub.channel_id,
    post,
    content: i === 0 && content ? content : undefined,
    allowedRoleIds: i === 0 && sub.ping_role_id ? [sub.ping_role_id] : [],
    files: chunk,
    embeds:
      i === 0
        ? [
            {
              title,
              description: description ? truncate(description, MAX_DESCRIPTION) : undefined,
              color,
              url: event.images.length > 0 ? galleryUrl : undefined,
              imageAttachment: chunk[0]?.name,
              fields,
              footer: event.images.length > 0 ? `${event.images.length} capture(s)` : undefined,
              timestamp: new Date().toISOString(),
            },
          ]
        : [],
  }))
}

export const createDispatcher = (deps: {
  cache: SubscriptionCache
  notifier: Notifier
  publicUrl: string
  logger?: Pick<Console, 'error'>
}) => ({
  /** Envoie l'événement à tous les abonnements correspondants ; renvoie le nombre de messages réussis. */
  async dispatch(event: IngestEvent): Promise<{ delivered: number; failed: number }> {
    const subs = deps.cache.match(event.project_slug, event.kind)
    let delivered = 0
    let failed = 0
    await Promise.all(
      subs.map(async (sub) => {
        const messages = buildMessages(sub, event, deps.publicUrl)
        let threadId: string | undefined
        for (const [i, message] of messages.entries()) {
          try {
            const created = await deps.notifier.send(threadId ? { ...message, channelId: threadId } : message)
            threadId ??= created
            delivered++
          } catch (error) {
            failed++
            ;(deps.logger ?? console).error(
              `[dispatch] échec guild=${sub.guild_id} channel=${sub.channel_id}:`,
              error instanceof Error ? error.message : error,
            )
            // Sans le message principal, la suite n'a pas de sens (et créerait d'autres posts dans un forum).
            if (i === 0) {
              failed += messages.length - 1
              break
            }
          }
        }
      }),
    )
    return { delivered, failed }
  },
})

export type Dispatcher = ReturnType<typeof createDispatcher>

export type { Artifact }
