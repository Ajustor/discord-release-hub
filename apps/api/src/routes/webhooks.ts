import { Elysia, t } from 'elysia'
import type { AppContext } from '../context.ts'
import type { Artifact } from '../db/repo.ts'
import { canIngestProject, verifyApiKey } from '../services/apikeys.ts'
import { compressIfNeeded, isSupportedImage } from '../services/images.ts'
import { clientIp, createFailureLimiter } from '../services/ratelimit.ts'

const ImageFiles = t.Files({ type: ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'] })

export const IngestBody = t.Object({
  project_slug: t.String({ pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' }),
  kind: t.Union([t.Literal('release'), t.Literal('screenshot'), t.Literal('alert')]),
  version: t.String({ minLength: 1, maxLength: 64 }),
  commit_sha: t.Optional(t.String({ pattern: '^[0-9a-fA-F]{7,40}$' })),
  title: t.String({ minLength: 1, maxLength: 200 }),
  changelog: t.Optional(t.String({ maxLength: 20_000 })),
  // `files[]` (convention du brief) et `files` sont acceptés tous les deux.
  files: t.Optional(ImageFiles),
  'files[]': t.Optional(ImageFiles),
})

const publicArtifact = ({ file_path: _, ...artifact }: Artifact) => ({
  ...artifact,
  download_url: `/api/artifacts/${artifact.id}/download`,
})

export { publicArtifact }

export const webhookRoutes = (ctx: AppContext) => {
  // Point d'ingestion public (Funnel) : on freine les essais de clés.
  const limiter = createFailureLimiter({ max: 20, windowMs: 10 * 60_000 })
  return new Elysia({ prefix: '/api/webhooks' })
    // Authentification **avant** le parsing du multipart : une requête sans clé
    // valide ne fait ni lire ni valider son corps.
    .onRequest(({ request, set }) => {
      if (!new URL(request.url).pathname.startsWith('/api/webhooks/')) return
      // Une clé valide passe toujours : un X-Forwarded-For forgé ne peut pas bloquer la CI d'autrui.
      if (verifyApiKey(ctx.repo, request.headers.get('x-api-key'), 'ingest')) return
      const ip = clientIp(request)
      if (limiter.blocked(ip)) {
        set.status = 429
        return { error: 'too_many_attempts', message: 'Trop d’échecs d’authentification, réessayez plus tard.' }
      }
      limiter.fail(ip)
      set.status = 401
      return { error: 'unauthorized', message: 'Clé API absente, invalide ou révoquée (header x-api-key).' }
    })
    .post(
      '/ingest',
      async ({ body, set, request }) => {
        if (!canIngestProject(ctx.repo, request.headers.get('x-api-key'), body.project_slug)) {
          set.status = 403
          return { error: 'forbidden_project', message: `Cette clé ne peut pas publier pour le projet « ${body.project_slug} ».` }
        }
        const files = [...(body.files ?? []), ...(body['files[]'] ?? [])]
        const created: Artifact[] = []
        const images: { artifact: Artifact; absolutePath: string }[] = []

        for (const file of files) {
          if (!isSupportedImage(file.type)) {
            set.status = 422
            return { error: 'unsupported_media', message: `Type non supporté : ${file.type}` }
          }
        }

        for (const file of files) {
          const processed = await compressIfNeeded(
            new Uint8Array(await file.arrayBuffer()),
            file.type,
            ctx.config.compressThresholdBytes,
          )
          const id = crypto.randomUUID()
          const relPath = await ctx.storage.save(body.project_slug, body.version, `${id}.${processed.extension}`, processed.data)
          const artifact = ctx.repo.insertArtifact({
            id,
            project_slug: body.project_slug,
            kind: 'screenshot',
            version: body.version,
            commit_sha: body.commit_sha ?? null,
            title: body.title,
            file_path: relPath,
            mime_type: processed.mimeType,
            size_bytes: processed.data.byteLength,
          })
          created.push(artifact)
          images.push({ artifact, absolutePath: ctx.storage.absolute(relPath) })
        }

        if (body.kind === 'release' && body.changelog) {
          const id = crypto.randomUUID()
          const markdown = `# ${body.title}\n\n${body.changelog}\n`
          const relPath = await ctx.storage.save(body.project_slug, body.version, `${id}.md`, markdown)
          created.push(
            ctx.repo.insertArtifact({
              id,
              project_slug: body.project_slug,
              kind: 'release_note',
              version: body.version,
              commit_sha: body.commit_sha ?? null,
              title: body.title,
              file_path: relPath,
              mime_type: 'text/markdown; charset=utf-8',
              size_bytes: new TextEncoder().encode(markdown).byteLength,
            }),
          )
        }

        const dispatch = await ctx.dispatcher.dispatch({
          project_slug: body.project_slug,
          kind: body.kind,
          version: body.version,
          commit_sha: body.commit_sha,
          title: body.title,
          changelog: body.changelog,
          images,
        })

        set.status = 201
        return { artifacts: created.map(publicArtifact), dispatch }
      },
      { body: IngestBody, type: 'multipart/form-data' },
    )
}
