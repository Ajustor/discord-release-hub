import { expect, test } from 'bun:test'
import { renderWorkflow } from '../src/services/workflow-template.ts'

const wf = renderWorkflow()

test('le workflow télécharge les images jointes à la release', () => {
  expect(wf).toContain('gh release download "$TAG" --repo "$GITHUB_REPOSITORY" --dir captures')
  for (const ext of ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif']) expect(wf).toContain(`--pattern '*.${ext}'`)
  expect(wf).toContain('GH_TOKEN: ${{ github.token }}')
})

test('le workflow joint chaque capture à l’envoi', () => {
  expect(wf).toContain(`for f in captures/*; do [ -f "$f" ] && set -- "$@" -F "files[]=@$f"; done`)
  expect(wf).toMatch(/curl -fsS --retry 3 "\$HUB_URL\/api\/webhooks\/ingest" "\$@"/)
})

test('aucune expression GitHub dans les scripts shell (pas d’injection)', () => {
  const scripts = wf.split('\n').filter((l) => !/^\s+[A-Z_]+: \$\{\{/.test(l))
  expect(scripts.join('\n')).not.toMatch(/\$\{\{/)
})
