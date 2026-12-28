import { Elysia, t } from 'elysia'
import type { AppContext } from '../context.ts'
import { publicArtifact } from './webhooks.ts'
import { sessionPlugin } from './session.ts'

export const artifactRoutes = (ctx: AppContext) =>
  new Elysia({ prefix: '/api' })
    .use(sessionPlugin(ctx))
    .onBeforeHandle({ as: 'local' }, ({ session, set }) => {
      if (!ctx.config.galleryPublic && !session) {
        set.status = 401
        return { error: 'unauthenticated' }
      }
    })
    .get('/projects', () => ctx.repo.listProjects())
    .get(
      '/artifacts',
      ({ query }) => {
        const page = query.page ?? 1
        const pageSize = query.page_size ?? 24
        const { items, total } = ctx.repo.listArtifacts({
          project_slug: query.project_slug,
          kind: query.kind,
          version: query.version,
          sort: query.sort,
          limit: pageSize,
          offset: (page - 1) * pageSize,
        })
        return { items: items.map(publicArtifact), total, page, page_size: pageSize }
      },
      {
        query: t.Object({
          project_slug: t.Optional(t.String({ maxLength: 64 })),
          kind: t.Optional(t.Union([t.Literal('screenshot'), t.Literal('release_note')])),
          version: t.Optional(t.String({ maxLength: 64 })),
          sort: t.Optional(t.Union([t.Literal('recent'), t.Literal('project')])),
          page: t.Optional(t.Numeric({ minimum: 1 })),
          page_size: t.Optional(t.Numeric({ minimum: 1, maximum: 100 })),
        }),
      },
    )
    .get(
      '/artifacts/:id',
      ({ params, set }) => {
        const artifact = ctx.repo.getArtifact(params.id)
        if (!artifact) {
          set.status = 404
          return { error: 'not_found' }
        }
        return publicArtifact(artifact)
      },
      { params: t.Object({ id: t.String({ maxLength: 64 }) }) },
    )
    .get(
      '/artifacts/:id/download',
      async ({ params, query, set }) => {
        const artifact = ctx.repo.getArtifact(params.id)
        const file = artifact ? ctx.storage.file(artifact.file_path) : null
        if (!artifact || !file || !(await file.exists())) {
          set.status = 404
          return { error: 'not_found' }
        }
        const ext = artifact.file_path.split('.').pop()
        const name = `${artifact.project_slug}-${artifact.version}-${artifact.id.slice(0, 8)}.${ext}`
        return new Response(file, {
          headers: {
            'content-type': artifact.mime_type,
            'content-length': String(file.size),
            'content-disposition': `${query.download ? 'attachment' : 'inline'}; filename="${name.replace(/"/g, '')}"`,
            // Un artefact ne change jamais de contenu : cache indéfini.
            'cache-control': 'public, max-age=31536000, immutable',
            'x-content-type-options': 'nosniff',
          },
        })
      },
      {
        params: t.Object({ id: t.String({ maxLength: 64 }) }),
        query: t.Object({ download: t.Optional(t.BooleanString()) }),
      },
    )
