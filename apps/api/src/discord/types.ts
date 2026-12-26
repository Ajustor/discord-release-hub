/** Ce que l'API a besoin de savoir du bot — implémenté par le client Discord, simulé en test. */
export interface GuildDirectory {
  isReady(): boolean
  hasGuild(guildId: string): boolean
  channels(guildId: string): { id: string; name: string; type: 'text' | 'announcement' }[]
  roles(guildId: string): { id: string; name: string; color: number }[]
  inviteUrl(): string | null
}

export const nullDirectory: GuildDirectory = {
  isReady: () => false,
  hasGuild: () => false,
  channels: () => [],
  roles: () => [],
  inviteUrl: () => null,
}
