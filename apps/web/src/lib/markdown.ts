import DOMPurify from 'dompurify'
import { Marked } from 'marked'

const marked = new Marked({
  gfm: true,
  // Comme GitHub dans les notes de release : un retour à la ligne simple compte.
  breaks: true,
  renderer: {
    // Les champs de formulaire sont interdits plus bas : la case devient un caractère.
    checkbox: ({ checked }) => (checked ? '☑ ' : '☐ '),
  },
  walkTokens(token) {
    // La note s'affiche sous le titre de version (h3) : ses titres commencent en dessous.
    if (token.type === 'heading') token.depth = Math.min(6, token.depth + 3)
  },
})

const purificateur = DOMPurify(window)
purificateur.addHook('afterSanitizeAttributes', (noeud) => {
  if (noeud.tagName === 'A' && noeud.hasAttribute('href')) {
    noeud.setAttribute('target', '_blank')
    noeud.setAttribute('rel', 'noopener noreferrer')
  }
  if (noeud.tagName === 'IMG') noeud.setAttribute('loading', 'lazy')
})

/**
 * Markdown → HTML sûr. Le texte vient de la CI de projets tiers : tout script, style ou formulaire
 * est retiré, ainsi que les attributs qui pourraient imiter ou casser la page.
 */
export const rendreMarkdown = (texte: string): string =>
  purificateur.sanitize(marked.parse(texte, { async: false }), {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'option', 'dialog', 'audio', 'video'],
    FORBID_ATTR: ['style', 'class', 'id', 'name'],
  })
