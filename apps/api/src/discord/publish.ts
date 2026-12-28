import { type Channel, ChannelFlags, ChannelType, type ForumChannel } from 'discord.js'
import type { OutgoingMessage } from '../services/dispatcher.ts'
import { toDiscordPayload } from './payload.ts'

/** Discord : 5 tags au plus par post. */
const MAX_TAGS = 5

/**
 * Tags du forum dont le nom correspond à l'événement. Si le forum exige un tag et qu'aucun ne
 * correspond, on prend le premier. Les tags modérés demandent une permission que le bot n'a pas.
 */
const pickTags = (channel: ForumChannel, wanted: string[]): string[] => {
  const available = channel.availableTags.filter((tag) => !tag.moderated)
  const names = new Set(wanted.map((w) => w.toLowerCase()))
  const matching = available.filter((tag) => names.has(tag.name.trim().toLowerCase()))
  const tags = matching.length === 0 && channel.flags.has(ChannelFlags.RequireTag) ? available.slice(0, 1) : matching
  return tags.slice(0, MAX_TAGS).map((tag) => tag.id)
}

/** Envoie dans un salon ou un fil ; dans un forum, crée un post et renvoie l'identifiant de son fil. */
export const publish = async (channel: Channel | null, message: OutgoingMessage): Promise<string | undefined> => {
  if (channel?.type === ChannelType.GuildForum) {
    const thread = await channel.threads.create({
      name: message.post.title,
      message: toDiscordPayload(message),
      appliedTags: pickTags(channel, message.post.tags),
    })
    return thread.id
  }
  if (!channel?.isSendable()) throw new Error(`Salon ${message.channelId} introuvable ou non textuel`)
  await channel.send(toDiscordPayload(message))
  return undefined
}
