import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  EmbedBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SeparatorBuilder,
  TextDisplayBuilder,
  type MessageCreateOptions,
} from 'discord.js'
import type { OutgoingCard, OutgoingEmbed, OutgoingMessage } from '../services/dispatcher.ts'

const text = (content: string) => new TextDisplayBuilder().setContent(content)

const toEmbed = (e: OutgoingEmbed): EmbedBuilder => {
  const embed = new EmbedBuilder().setTitle(e.title).setColor(e.color).setTimestamp(new Date(e.timestamp)).addFields(e.fields)
  if (e.description) embed.setDescription(e.description)
  if (e.url) embed.setURL(e.url)
  if (e.imageAttachment) embed.setImage(`attachment://${e.imageAttachment}`)
  if (e.footer) embed.setFooter({ text: e.footer })
  return embed
}

const toContainer = (card: OutgoingCard): ContainerBuilder => {
  const container = new ContainerBuilder().setAccentColor(card.color)
  if (card.texts.length > 0) container.addTextDisplayComponents(card.texts.map(text))
  if (card.images.length > 0) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(card.images.map((name) => new MediaGalleryItemBuilder().setURL(`attachment://${name}`))),
    )
  }
  if (card.meta) container.addSeparatorComponents(new SeparatorBuilder()).addTextDisplayComponents(text(card.meta))
  if (card.link) {
    container.addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(card.link.label).setURL(card.link.url),
      ),
    )
  }
  return container
}

export const toDiscordPayload = (message: OutgoingMessage): MessageCreateOptions => {
  const base = {
    allowedMentions: { roles: message.allowedRoleIds },
    files: message.files.map((f) => new AttachmentBuilder(f.path, { name: f.name })),
  }
  if (message.card) {
    // Discord refuse `content` et `embeds` avec Components V2 : la mention devient un bloc de texte.
    return {
      ...base,
      flags: MessageFlags.IsComponentsV2,
      components: [...(message.content ? [text(message.content)] : []), toContainer(message.card)],
    }
  }
  return { ...base, ...(message.content ? { content: message.content } : {}), embeds: message.embeds.map(toEmbed) }
}
