import type { Config } from './config.ts'
import type { Repo } from './db/repo.ts'
import type { GuildDirectory } from './discord/types.ts'
import type { Auth } from './services/auth.ts'
import type { Dispatcher, SubscriptionCache } from './services/dispatcher.ts'
import type { GitHubApi } from './services/github.ts'
import type { Storage } from './services/storage.ts'

export interface AppContext {
  config: Config
  repo: Repo
  storage: Storage
  cache: SubscriptionCache
  dispatcher: Dispatcher
  auth: Auth
  directory: GuildDirectory
  github: GitHubApi
}
