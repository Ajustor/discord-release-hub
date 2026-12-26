const env = (name: string, fallback?: string): string => {
  const value = process.env[name] ?? fallback
  if (value === undefined) throw new Error(`Variable d'environnement manquante : ${name}`)
  return value
}

const int = (name: string, fallback: number): number => {
  const raw = process.env[name]
  if (raw === undefined || raw === '') return fallback
  const value = Number.parseInt(raw, 10)
  if (Number.isNaN(value)) throw new Error(`${name} doit être un entier`)
  return value
}

export interface Config {
  port: number
  /** URL publique de l'UI (utilisée pour /config et la redirection OAuth2). */
  publicUrl: string
  /** Autres adresses de l'UI (ex. accès réseau local), acceptées pour la connexion Discord. */
  extraUrls: string[]
  /** URL publique (Tailscale Funnel) du seul point d'ingestion, posée dans les dépôts GitHub branchés. */
  webhookPublicUrl: string
  /** Administrateurs de l'instance (en plus du propriétaire de l'application Discord). */
  adminUserIds: string[]
  dataDir: string
  sqlitePath: string
  artifactsDir: string
  /** Au-delà de cette taille, une image est convertie en .webp avant stockage/envoi. */
  compressThresholdBytes: number
  /** Rétention des artefacts en jours (0 = illimitée). */
  retentionDays: number
  discord: {
    token: string | undefined
    clientId: string | undefined
    clientSecret: string | undefined
    /** Si défini, les commandes slash sont enregistrées sur ce serveur uniquement (instantané). */
    devGuildId: string | undefined
  }
  sessionTtlHours: number
  /** Si vrai, la galerie et le téléchargement sont accessibles sans connexion. */
  galleryPublic: boolean
  /** Taille max d'une requête (octets). */
  maxBodyBytes: number
}

export const loadConfig = (): Config => {
  const dataDir = env('DATA_DIR', './data')
  return {
    port: int('PORT', 3001),
    publicUrl: env('PUBLIC_URL', 'http://localhost:3000').replace(/\/$/, ''),
    extraUrls: env('EXTRA_URLS', '')
      .split(',')
      .map((u) => u.trim().replace(/\/$/, ''))
      .filter(Boolean),
    webhookPublicUrl: env('WEBHOOK_PUBLIC_URL', '').replace(/\/$/, ''),
    adminUserIds: env('ADMIN_USER_IDS', '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean),
    dataDir,
    sqlitePath: env('SQLITE_PATH', `${dataDir}/sqlite/hub.db`),
    artifactsDir: env('ARTIFACTS_DIR', `${dataDir}/artifacts`),
    compressThresholdBytes: int('COMPRESS_THRESHOLD_BYTES', 8 * 1024 * 1024),
    retentionDays: int('RETENTION_DAYS', 0),
    discord: {
      token: process.env.DISCORD_TOKEN || undefined,
      clientId: process.env.DISCORD_CLIENT_ID || undefined,
      clientSecret: process.env.DISCORD_CLIENT_SECRET || undefined,
      devGuildId: process.env.DISCORD_DEV_GUILD_ID || undefined,
    },
    sessionTtlHours: int('SESSION_TTL_HOURS', 24 * 7),
    galleryPublic: env('GALLERY_PUBLIC', 'true') === 'true',
    maxBodyBytes: int('MAX_BODY_BYTES', 100 * 1024 * 1024),
  }
}
