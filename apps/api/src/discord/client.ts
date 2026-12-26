import {
  AttachmentBuilder,
  ChannelType,
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  OAuth2Scopes,
  PermissionFlagsBits,
  Team,
  TeamMemberMembershipState,
  TeamMemberRole,
  type GuildBasedChannel,
} from 'discord.js'
import type { Repo } from '../db/repo.ts'
import type { Notifier, OutgoingMessage } from '../services/dispatcher.ts'
import type { Storage } from '../services/storage.ts'
import { registerCommands, handleInteraction } from './commands.ts'
import type { GuildDirectory } from './types.ts'

const SENDABLE = new Set([ChannelType.GuildText, ChannelType.GuildAnnouncement])

export interface DiscordBot extends Notifier, GuildDirectory {
  start(): Promise<void>
  stop(): Promise<void>
}

export const createDiscordBot = (deps: {
  token: string
  devGuildId: string | undefined
  repo: Repo
  storage: Storage
  publicUrl: string
}): DiscordBot => {
  const client = new Client({ intents: [GatewayIntentBits.Guilds] })

  const canSend = (channel: GuildBasedChannel): boolean => {
    const me = channel.guild.members.me
    if (!me) return false
    const perms = channel.permissionsFor(me)
    return (
      perms?.has([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.AttachFiles,
      ]) ?? false
    )
  }

  // Administrateurs : propriétaire de l'application, ou membres actifs (non lecture seule) de son équipe.
  // Relu toutes les 10 min ; au-delà de 30 min sans lecture réussie, plus personne (ADMIN_USER_IDS reste).
  let owners: string[] = []
  let ownersReadAt = 0
  const refreshOwners = async () => {
    try {
      const owner = (await client.application!.fetch()).owner
      owners =
        owner instanceof Team
          ? [
              ...new Set([
                ...(owner.ownerId ? [owner.ownerId] : []),
                ...[...owner.members.values()]
                  .filter((m) => m.membershipState === TeamMemberMembershipState.Accepted && m.role !== TeamMemberRole.ReadOnly)
                  .map((m) => m.id),
              ]),
            ]
          : owner
            ? [owner.id]
            : []
      ownersReadAt = Date.now()
    } catch (error) {
      console.error('[discord] lecture du propriétaire de l’application échouée :', error)
    }
  }
  setInterval(() => client.isReady() && void refreshOwners(), 10 * 60_000).unref()

  client.once(Events.ClientReady, async (ready) => {
    console.log(`[discord] connecté en tant que ${ready.user.tag} sur ${ready.guilds.cache.size} serveur(s)`)
    await refreshOwners()
    for (const guild of ready.guilds.cache.values()) deps.repo.upsertGuild(guild.id, guild.name)
    try {
      await registerCommands(ready, deps.devGuildId)
    } catch (error) {
      console.error('[discord] enregistrement des commandes échoué :', error)
    }
  })
  client.on(Events.GuildCreate, (guild) => deps.repo.upsertGuild(guild.id, guild.name))
  client.on(Events.GuildUpdate, (_, guild) => deps.repo.upsertGuild(guild.id, guild.name))
  client.on(Events.InteractionCreate, (interaction) =>
    handleInteraction(interaction, { repo: deps.repo, storage: deps.storage, publicUrl: deps.publicUrl }).catch((error) =>
      console.error('[discord] interaction :', error),
    ),
  )
  client.on(Events.Error, (error) => console.error('[discord]', error))

  return {
    async start() {
      await client.login(deps.token)
    },
    async stop() {
      await client.destroy()
    },

    // ── Notifier ────────────────────────────────────────────────────────────
    async send(message: OutgoingMessage) {
      const channel = await client.channels.fetch(message.channelId)
      if (!channel || !channel.isSendable()) throw new Error(`Salon ${message.channelId} introuvable ou non textuel`)
      await channel.send({
        content: message.content,
        allowedMentions: { roles: message.allowedRoleIds },
        files: message.files.map((f) => new AttachmentBuilder(f.path, { name: f.name })),
        embeds: message.embeds.map((e) => {
          const embed = new EmbedBuilder()
            .setTitle(e.title)
            .setColor(e.color)
            .setTimestamp(new Date(e.timestamp))
            .addFields(e.fields)
          if (e.description) embed.setDescription(e.description)
          if (e.url) embed.setURL(e.url)
          if (e.imageAttachment) embed.setImage(`attachment://${e.imageAttachment}`)
          if (e.footer) embed.setFooter({ text: e.footer })
          return embed
        }),
      })
    },

    // ── GuildDirectory ──────────────────────────────────────────────────────
    isReady: () => client.isReady(),
    ownerIds: () => (client.isReady() && Date.now() - ownersReadAt < 30 * 60_000 ? owners : []),
    hasGuild: (guildId) => client.guilds.cache.has(guildId),
    channels(guildId) {
      const guild = client.guilds.cache.get(guildId)
      if (!guild) return []
      return [...guild.channels.cache.values()]
        .filter((c) => SENDABLE.has(c.type) && canSend(c))
        .sort((a, b) => ('rawPosition' in a && 'rawPosition' in b ? a.rawPosition - b.rawPosition : 0))
        .map((c) => ({ id: c.id, name: c.name, type: c.type === ChannelType.GuildAnnouncement ? 'announcement' : 'text' }))
    },
    roles(guildId) {
      const guild = client.guilds.cache.get(guildId)
      if (!guild) return []
      return [...guild.roles.cache.values()]
        .filter((r) => r.id !== guild.id && !r.managed)
        .sort((a, b) => b.position - a.position)
        .map((r) => ({ id: r.id, name: r.name, color: r.color }))
    },
    inviteUrl() {
      if (!client.isReady()) return null
      return client.generateInvite({
        scopes: [OAuth2Scopes.Bot, OAuth2Scopes.ApplicationsCommands],
        permissions: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.EmbedLinks,
          PermissionFlagsBits.AttachFiles,
          PermissionFlagsBits.MentionEveryone,
        ],
      })
    },
  }
}
