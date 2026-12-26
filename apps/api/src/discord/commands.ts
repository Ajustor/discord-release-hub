import {
  AttachmentBuilder,
  type Client,
  EmbedBuilder,
  type Interaction,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js'
import type { Repo } from '../db/repo.ts'
import type { Storage } from '../services/storage.ts'

export const COMMANDS = [
  new SlashCommandBuilder()
    .setName('latest')
    .setDescription("Affiche la dernière release ou capture d'écran d'un projet")
    .addStringOption((o) =>
      o.setName('project').setDescription('Slug du projet').setRequired(true).setAutocomplete(true).setMaxLength(64),
    ),
  new SlashCommandBuilder()
    .setName('config')
    .setDescription('Lien vers la configuration de ce serveur')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false),
].map((c) => c.toJSON())

export const registerCommands = async (client: Client<true>, devGuildId: string | undefined): Promise<void> => {
  if (devGuildId) {
    await client.application.commands.set(COMMANDS, devGuildId)
    console.log(`[discord] commandes enregistrées sur le serveur ${devGuildId}`)
  } else {
    await client.application.commands.set(COMMANDS)
    console.log('[discord] commandes enregistrées globalement')
  }
}

const MAX_ATTACHMENTS = 10

export const handleInteraction = async (
  interaction: Interaction,
  deps: { repo: Repo; storage: Storage; publicUrl: string },
): Promise<void> => {
  if (interaction.isAutocomplete() && interaction.commandName === 'latest') {
    const typed = interaction.options.getFocused().toLowerCase()
    const choices = deps.repo
      .listProjects()
      .filter((p) => p.toLowerCase().includes(typed))
      .slice(0, 25)
      .map((p) => ({ name: p, value: p }))
    await interaction.respond(choices)
    return
  }

  if (!interaction.isChatInputCommand()) return

  if (interaction.commandName === 'config') {
    if (!interaction.guildId) {
      await interaction.reply({ content: 'Cette commande s’utilise sur un serveur.', flags: MessageFlags.Ephemeral })
      return
    }
    await interaction.reply({
      content: `⚙️ Configuration de ce serveur : ${deps.publicUrl}/serveurs/${interaction.guildId}`,
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  if (interaction.commandName === 'latest') {
    const project = interaction.options.getString('project', true)
    const artifacts = deps.repo.latestArtifacts(project)
    if (artifacts.length === 0) {
      await interaction.reply({ content: `Aucun artefact pour \`${project}\`.`, flags: MessageFlags.Ephemeral })
      return
    }
    await interaction.deferReply()

    const first = artifacts[0]!
    const screenshots = artifacts.filter((a) => a.kind === 'screenshot').slice(0, MAX_ATTACHMENTS)
    const note = artifacts.find((a) => a.kind === 'release_note')
    const noteText = note ? await deps.storage.file(note.file_path).text().catch(() => '') : ''

    const files = screenshots.map(
      (a) => new AttachmentBuilder(deps.storage.absolute(a.file_path), { name: `${a.id}.${a.file_path.split('.').pop()}` }),
    )
    const embed = new EmbedBuilder()
      .setTitle(`${first.title ?? project} — ${first.version}`)
      .setColor(note ? 0x22c55e : 0x3b82f6)
      .setURL(`${deps.publicUrl}/galerie?project=${encodeURIComponent(project)}&version=${encodeURIComponent(first.version)}`)
      .addFields(
        { name: 'Projet', value: `\`${project}\``, inline: true },
        { name: 'Version', value: `\`${first.version}\``, inline: true },
      )
      .setTimestamp(new Date(first.created_at.replace(' ', 'T') + 'Z'))
    if (first.commit_sha) embed.addFields({ name: 'Commit', value: `\`${first.commit_sha.slice(0, 12)}\``, inline: true })
    if (noteText) embed.setDescription(noteText.replace(/^# .*\n+/, '').slice(0, 4000))
    if (files[0]) embed.setImage(`attachment://${files[0].name}`)

    await interaction.editReply({ embeds: [embed], files })
  }
}
