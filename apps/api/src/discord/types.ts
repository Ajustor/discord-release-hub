/** Ce que l'API a besoin de savoir du bot — implémenté par le client Discord, simulé en test. */
export interface GuildDirectory {
  isReady(): boolean
  hasGuild(guildId: string): boolean
  channels(guildId: string): { id: string; name: string; type: 'text' | 'announcement' | 'forum' }[]
  roles(guildId: string): { id: string; name: string; color: number }[]
  inviteUrl(): string | null
  /** Propriétaire de l'application Discord (ou membres de son équipe) ; vide tant que le bot n'est pas prêt. */
  ownerIds(): string[]
}

export const nullDirectory: GuildDirectory = {
  isReady: () => false,
  hasGuild: () => false,
  channels: () => [],
  roles: () => [],
  inviteUrl: () => null,
  ownerIds: () => [],
}
