/**
 * Gestion des clés API d'ingestion.
 *   bun run apikey create <nom>
 *   bun run apikey list
 *   bun run apikey revoke <id>
 */
import { loadConfig } from '../config.ts'
import { openDatabase } from '../db/index.ts'
import { createRepo } from '../db/repo.ts'
import { createApiKey } from '../services/apikeys.ts'

const repo = createRepo(openDatabase(loadConfig().sqlitePath))
const [command, arg] = process.argv.slice(2)

switch (command) {
  case 'create': {
    if (!arg) throw new Error('usage : apikey create <nom>')
    const { id, key } = createApiKey(repo, arg)
    console.log(`Clé créée (id ${id}). Elle ne sera plus jamais affichée :\n\n  ${key}\n`)
    break
  }
  case 'list':
    console.table(repo.listApiKeys())
    break
  case 'revoke':
    if (!arg) throw new Error('usage : apikey revoke <id>')
    console.log(repo.revokeApiKey(arg) ? 'Clé révoquée.' : 'Aucune clé active avec cet id.')
    break
  default:
    console.log('usage : apikey create <nom> | list | revoke <id>')
}
