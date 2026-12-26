import { watch } from 'node:fs'
import { i18n, routes } from '@ajustor/speedster/build'
import { speedster } from '@ajustor/speedster/plugin'
import type { ServerWebSocket } from 'bun'

// Les mêmes options que `build.ts` : un catalogue régénéré à la sauvegarde doit
// être exactement celui du build.
const LANGUES = {
  source: 'src/lang',
  out: 'src/lang',
  defaultLocale: 'fr',
  runtimeModule: '@ajustor/speedster',
}

const ROUTES = { dir: 'src/routes', outDir: 'src', routerModule: '@ajustor/speedster/router' }

/**
 * Régénère le catalogue, ou la table.
 *
 * L'erreur est dite puis avalée, et c'est la différence avec le build : un JSON
 * à moitié tapé ne doit pas arrêter le serveur, alors qu’il doit arrêter un build.
 */
const regenerer = async (quoi: 'langues' | 'routes'): Promise<void> => {
  try {
    if (quoi === 'langues') {
      const resultat = await i18n.compileProject(LANGUES)
      for (const probleme of resultat.diagnostics) {
        console.error(`  ${probleme.severity} ${probleme.locale} ${probleme.key} — ${probleme.message}`)
      }
      return
    }

    const resultat = await routes.writeRoutes(ROUTES)
    for (const avertissement of resultat.warnings) console.warn(`  ${avertissement}`)
  } catch (erreur) {
    console.error(`  ${erreur instanceof Error ? erreur.message : String(erreur)}`)
  }
}

// Au démarrage : un catalogue ou une table absents feraient échouer le premier
// build.
await regenerer('langues')
await regenerer('routes')

const clients = new Set<ServerWebSocket<unknown>>()

/** Injecté dans la page servie en développement, jamais dans `index.html`. */
const RECHARGEMENT = `<script>
  new WebSocket('ws://' + location.host + '/__rechargement').onmessage = () =>
    location.reload()
</script>`

const server = Bun.serve({
  port: 3000,
  development: true,

  async fetch(request, server) {
    const url = new URL(request.url)

    // L'API tourne à côté (apps/api, port 3001) : même origine en dev comme en prod,
    // donc cookies de session et liens /api/... fonctionnent sans CORS.
    if (url.pathname.startsWith('/api/') || url.pathname === '/health') {
      const cible = new URL(url.pathname + url.search, process.env.API_URL ?? 'http://localhost:3001')
      return fetch(new Request(cible, request), { redirect: 'manual' })
    }

    if (url.pathname === '/__rechargement') {
      return server.upgrade(request) ? undefined : new Response(null, { status: 400 })
    }

    // Le script, et la feuille des composants : deux adresses, un seul build.
    // Le style est servi en fichier ici comme en production — un serveur de
    // développement qui chargerait le style autrement ferait apparaître les
    // défauts de cascade au déploiement, jamais avant.
    if (url.pathname === '/main.js' || url.pathname === '/main.css') {
      const feuille = url.pathname.endsWith('.css')

      const built = await Bun.build({
        entrypoints: ['src/main.ts'],
        target: 'browser',
        plugins: [speedster()],
      })

      if (!built.success) {
        // Le terminal garde le détail ; le navigateur reçoit de quoi ne pas
        // rester sur un écran blanc sans explication.
        console.error(built.logs.join('\n'))
        if (feuille) return new Response(null, { status: 500 })
        return new Response(`console.error(${JSON.stringify(String(built.logs))})`, {
          headers: { 'content-type': 'text/javascript' },
        })
      }

      // Le point d’entrée, nommément : un build produit aussi une feuille de
      // style, et servir la première sortie venue enverrait du CSS à la place du
      // script. En développement il n’y a qu’un fichier de chaque — `splitting`
      // est laissé au build —, et les imports dynamiques y sont mis en ligne.
      const sortie = feuille
        ? built.outputs.find((candidate) => candidate.path.endsWith('.css'))
        : built.outputs.find((candidate) => candidate.kind === 'entry-point')

      // Une feuille absente est légitime : un projet dont aucun composant n’a de
      // style n’en produit pas. Une feuille vide, plutôt qu’un 404 qui salirait
      // la console pour rien.
      if (sortie === undefined) return new Response(feuille ? '' : null, {
        status: feuille ? 200 : 500,
        headers: feuille ? { 'content-type': 'text/css' } : {},
      })

      // Le contenu est lu, et non diffusé par `sortie.stream()` : sur Bun 1.3,
      // ce flux rend le genre de la sortie — la chaîne « entry-point » — au lieu
      // du code, et la page reste blanche sans la moindre erreur. Un bundle de
      // développement tient en mémoire, la lecture ne coûte rien.
      return new Response(await sortie.text(), {
        headers: {
          'content-type': feuille ? 'text/css' : 'text/javascript',
          'cache-control': 'no-store',
        },
      })
    }

    // Ce que `public/` contient est servi à la racine, exactement comme en
    // production où `build.ts` le copie dans `dist/`. Sans cette réponse, la
    // requête tomberait sur le repli ci-dessous et le navigateur recevrait la
    // page HTML à la place de la feuille de style — qu'il refuserait, sans que
    // rien ne le dise autrement que par une application soudain sans style.
    const actif = Bun.file(`public${url.pathname}`)
    if (url.pathname !== '/' && (await actif.exists())) return new Response(actif)

    // Le client de rechargement est injecté ici, et non écrit dans
    // `index.html` : celui-ci part tel quel dans `dist/`, où une websocket de
    // développement échouerait et remplirait la console du site livré.
    //
    // La feuille des composants l'est aussi : son nom porte une empreinte dans
    // `dist/`, c'est donc le build qui pose ce `<link>` là-bas, et le serveur qui
    // le pose ici. Écrit dans `index.html`, il vaudrait pour un seul des deux.
    const page = (await Bun.file('index.html').text()).replace(
      '</head>',
      '  <link rel="stylesheet" href="/main.css" />\n  </head>',
    )

    return new Response(page.replace('</body>', `${RECHARGEMENT}</body>`), {
      headers: { 'content-type': 'text/html; charset=utf-8' },
    })
  },

  websocket: {
    open: (ws) => void clients.add(ws),
    close: (ws) => void clients.delete(ws),
    message: () => {},
  },
})

watch('src', { recursive: true }, (_evenement, nom) => {
  const fichier = String(nom ?? '').replace(/\\/g, '/')

  // Les fichiers du catalogue sont écrits par la compilation ci-dessous : les
  // reprendre déclencherait un second rechargement pour rien.
  if (fichier.startsWith('lang/') && fichier.endsWith('.ts')) return

  // La table est écrite par la compilation ci-dessous : même raison.
  if (fichier === 'routes.generated.ts') return

  // Une traduction modifiée est recompilée **avant** que le navigateur recharge,
  // sinon il reconstruirait sur le catalogue précédent. Une route ajoutée ou
  // retirée demande de même une table à jour.
  const traduction = fichier.startsWith('lang/') && fichier.endsWith('.json')
  const route = fichier.startsWith('routes/')

  const pret = traduction
    ? regenerer('langues')
    : route
      ? regenerer('routes')
      : Promise.resolve()

  void pret.then(() => {
    for (const client of clients) client.send('recharger')
  })
})

// `public/` aussi : la feuille de style globale y vit, et une couleur changée
// doit se voir sans redémarrer le serveur. Rien à régénérer ici — ces fichiers
// sont servis tels quels.
watch('public', { recursive: true }, () => {
  for (const client of clients) client.send('recharger')
})

console.log(`http://localhost:${server.port}`)
