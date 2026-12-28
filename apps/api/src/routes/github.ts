import { Elysia, t } from 'elysia'
import type { AppContext } from '../context.ts'
import { createApiKey } from '../services/apikeys.ts'
import { GitHubError } from '../services/github.ts'
import { renderWorkflow, WORKFLOW_PATH } from '../services/workflow-template.ts'
import { adminGuard } from './admin.ts'

const STATE_COOKIE = 'drh_gh_state'
const BRANCH = 'release-hub/annonce'
const PR_TITLE = 'Annonces Discord via Release Hub'

const prBody = (slug: string) => `Ajoute le workflow qui annonce chaque release publiée sur Discord via Release Hub.

- Secret \`RELEASE_HUB_KEY\` et variables \`RELEASE_HUB_URL\`, \`RELEASE_HUB_PROJECT\` (= \`${slug}\`) déjà posés dans ce dépôt.
- Pour choisir le salon Discord : dans Release Hub, page du serveur, ajouter un abonnement au projet \`${slug}\`.`

export const githubRoutes = (ctx: AppContext) => {
  const secure = ctx.config.publicUrl.startsWith('https://')
  const appName = `Release Hub (${new URL(ctx.config.publicUrl).hostname.split('.')[0]})`.slice(0, 34)

  const STATE_PATH = '/api/github'

  const revokeLink = (repo: string) => {
    const link = ctx.repo.getGitHubLink(repo)
    if (!link) return false
    ctx.repo.revokeApiKey(link.api_key_id)
    ctx.repo.deleteGitHubLink(repo)
    return true
  }

  return new Elysia({ prefix: '/api/github' })
    .use(adminGuard(ctx))
    .get('/', () => {
      const app = ctx.repo.getGitHubApp()
      return {
        configured: app !== null,
        ...(app
          ? {
              app: {
                slug: app.slug,
                install_url: `https://github.com/apps/${app.slug}/installations/new`,
                settings_url: `https://github.com/settings/apps/${app.slug}`,
              },
            }
          : {}),
        webhook_url: ctx.config.webhookPublicUrl || null,
        // GitHub renvoie vers cette adresse après la création de l'app : l'UI doit y être ouverte.
        public_url: ctx.config.publicUrl,
        links: ctx.repo.listGitHubLinks(),
      }
    })
    .post('/manifest', ({ cookie }) => {
      const state = crypto.randomUUID()
      cookie[STATE_COOKIE]!.set({ value: state, httpOnly: true, secure, sameSite: 'lax', path: STATE_PATH, maxAge: 600 })
      const manifest = {
        name: appName,
        url: ctx.config.publicUrl,
        redirect_url: `${ctx.config.publicUrl}/api/github/manifest/callback`,
        setup_url: `${ctx.config.publicUrl}/github`,
        setup_on_update: true,
        public: false,
        // Webhook inactif (aucun événement reçu), mais GitHub exige quand même son url.
        hook_attributes: { url: `${ctx.config.publicUrl}/api/github/webhook`, active: false },
        default_permissions: {
          contents: 'write',
          pull_requests: 'write',
          workflows: 'write',
          secrets: 'write',
          actions_variables: 'write',
          metadata: 'read',
        },
      }
      return { action: `https://github.com/settings/apps/new?state=${state}`, manifest: JSON.stringify(manifest) }
    })
    .get(
      '/manifest/callback',
      async ({ query, cookie, set, redirect }) => {
        const expected = cookie[STATE_COOKIE]?.value
        // Effacé sur le même chemin que celui de sa pose (remove() viserait Path=/).
        cookie[STATE_COOKIE]!.set({ value: '', maxAge: 0, path: STATE_PATH, httpOnly: true, secure, sameSite: 'lax' })
        if (!query.code || !expected || query.state !== expected) {
          set.status = 400
          return { error: 'invalid_state', message: 'Création expirée ou invalide, recommencez depuis la page GitHub.' }
        }
        const app = await ctx.github.convertManifest(query.code)
        ctx.repo.saveGitHubApp({ app_id: app.id, slug: app.slug, client_id: app.client_id, pem: app.pem })
        return redirect(`${ctx.config.publicUrl}/github`)
      },
      { query: t.Object({ code: t.Optional(t.String()), state: t.Optional(t.String()) }) },
    )
    .get('/repos', async ({ set }) => {
      const app = ctx.repo.getGitHubApp()
      if (!app) {
        set.status = 409
        return { error: 'not_configured' }
      }
      const links = new Map(ctx.repo.listGitHubLinks().map((l, rank) => [l.repo_full_name, { ...l, rank }]))
      const rank = (r: { full_name: string }) => links.get(r.full_name)?.rank ?? links.size
      // Dépôts branchés d'abord, dans l'ordre de branchement, puis les autres par nom.
      const repos = (await ctx.github.listRepositories(app)).sort(
        (a, b) => rank(a) - rank(b) || a.full_name.localeCompare(b.full_name),
      )
      return repos.map((r) => {
        const link = links.get(r.full_name)
        return { ...r, linked: Boolean(link), pr_url: link?.pr_url ?? null, project_slug: link?.project_slug ?? null }
      })
    })
    .post(
      '/connect',
      async ({ body, set }) => {
        if (!ctx.config.webhookPublicUrl) {
          set.status = 409
          return {
            error: 'no_webhook_url',
            message: 'Lien public non configuré : relancer bootstrap-pi.sh --public-webhook.',
          }
        }
        const app = ctx.repo.getGitHubApp()
        if (!app) {
          set.status = 409
          return { error: 'not_configured' }
        }
        const repo = (await ctx.github.listRepositories(app)).find((r) => r.full_name === body.repo)
        if (!repo) {
          set.status = 404
          return { error: 'unknown_repo', message: 'Dépôt introuvable : installez l’app GitHub sur ce dépôt.' }
        }

        const previous = ctx.repo.getGitHubLink(repo.full_name)
        // Clé limitée au projet : fuitée depuis ce dépôt, elle ne permet pas de publier pour un autre.
        const key = createApiKey(ctx.repo, `github:${repo.full_name}`, [`ingest:${body.project_slug}`])
        // Tant que le secret n'est pas posé, l'ancien branchement reste intact (on ne révoque que la
        // nouvelle clé en cas d'échec). Une fois posé, la nouvelle clé est celle du dépôt : on la garde.
        let secretSet = false
        let prUrl: string | null = previous?.pr_url ?? null
        const commit = () => {
          if (previous) ctx.repo.revokeApiKey(previous.api_key_id)
          ctx.repo.upsertGitHubLink({
            repo_full_name: repo.full_name,
            installation_id: repo.installation_id,
            project_slug: body.project_slug,
            api_key_id: key.id,
            pr_url: prUrl,
          })
        }
        try {
          const gh = await ctx.github.installationClient(app, repo.installation_id)
          const workflow = renderWorkflow()
          // Workflow déjà fusionné à l'identique : pas de branche ni de PR vide.
          if ((await gh.getFile(repo.full_name, WORKFLOW_PATH, repo.default_branch)) === workflow) {
            prUrl = null
          } else {
            await gh.ensureBranch(repo.full_name, BRANCH, repo.default_branch)
            await gh.putFile(repo.full_name, BRANCH, WORKFLOW_PATH, workflow, 'ci: annonces Discord via Release Hub')
            prUrl = await gh.ensurePullRequest(repo.full_name, BRANCH, repo.default_branch, PR_TITLE, prBody(body.project_slug))
          }
          await gh.setVariable(repo.full_name, 'RELEASE_HUB_URL', ctx.config.webhookPublicUrl)
          await gh.setSecret(repo.full_name, 'RELEASE_HUB_KEY', key.key)
          secretSet = true
          await gh.setVariable(repo.full_name, 'RELEASE_HUB_PROJECT', body.project_slug)
          commit()
          return { pr_url: prUrl, project_slug: body.project_slug }
        } catch (error) {
          if (secretSet) commit()
          else ctx.repo.revokeApiKey(key.id)
          if (!(error instanceof GitHubError)) throw error
          set.status = 502
          return {
            error: 'github',
            message: secretSet ? `${error.message} — branchement partiel, relancez « Rebrancher ».` : error.message,
          }
        }
      },
      {
        body: t.Object({
          repo: t.String({ pattern: '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$', maxLength: 200 }),
          project_slug: t.String({ pattern: '^[a-z0-9][a-z0-9._-]{0,63}$' }),
        }),
      },
    )
    .delete('/links/:owner/:repo', ({ params, set }) => {
      if (!revokeLink(`${params.owner}/${params.repo}`)) {
        set.status = 404
        return { error: 'not_found' }
      }
      return { ok: true }
    })
    .delete('/', () => {
      for (const link of ctx.repo.listGitHubLinks()) ctx.repo.revokeApiKey(link.api_key_id)
      ctx.repo.deleteGitHubApp()
      return { ok: true }
    })
}
