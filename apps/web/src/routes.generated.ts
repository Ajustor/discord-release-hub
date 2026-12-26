/**
 * Table des routes, générée depuis l’arborescence des fichiers.
 *
 * Fichier généré — ne pas modifier à la main. Ajoutez un `+page.spd` dans un
 * dossier pour créer une route, un `+layout.spd` pour englober ce qui est en
 * dessous, et nommez un dossier `[id]` pour capturer un segment.
 *
 * Chaque page est importée dynamiquement : elle forme son propre morceau, et
 * n’est téléchargée qu’au moment d’y aller — au survol du lien, en pratique.
 */
import { defineRoutes, lazy } from '@ajustor/speedster/router'
import Gabarit_layout from './routes/+layout.spd'

export const routes = defineRoutes([
  { pattern: '/serveurs/[id]', layouts: [Gabarit_layout], page: lazy(() => import('./routes/serveurs/[id]/+page.spd')) },
  { pattern: '/github', layouts: [Gabarit_layout], page: lazy(() => import('./routes/github/+page.spd')) },
  { pattern: '/galerie', layouts: [Gabarit_layout], page: lazy(() => import('./routes/galerie/+page.spd')) },
  { pattern: '/', layouts: [Gabarit_layout], page: lazy(() => import('./routes/+page.spd')) },
])
