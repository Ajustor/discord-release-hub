import { cp, exists, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { i18n, report, routes } from '@ajustor/speedster/build'
import { speedster } from '@ajustor/speedster/plugin'

// Le catalogue et la table des routes avant le bundle : les composants importent
// `$messages`, et le point d’entrée importe la table. Les deux doivent exister et
// refléter les fichiers tels qu’ils sont maintenant.
//
// Ce sont les appels que font `bun run i18n` et `bun run routes` — les commandes
// ne font rien d'autre. Les options sont écrites ici, en clair, parce que c'est
// ici qu'on les change.
const messages = await i18n.compileProject({
  source: 'src/lang',
  out: 'src/lang',
  defaultLocale: 'fr',
  // La façade est la seule dépendance du projet : le catalogue doit importer
  // par elle, et non un paquet qui n'est pas déclaré.
  runtimeModule: '@ajustor/speedster',
})

for (const probleme of messages.diagnostics) {
  console.error(`  ${probleme.severity} ${probleme.locale} ${probleme.key} — ${probleme.message}`)
}
if (messages.hasErrors) throw new Error('catalogue de messages invalide')

const table = await routes.writeRoutes({
  dir: 'src/routes',
  outDir: 'src',
  routerModule: '@ajustor/speedster/router',
})

for (const avertissement of table.warnings) console.warn(`  ${avertissement}`)

const built = await Bun.build({
  entrypoints: ['src/main.ts'],
  outdir: 'dist',
  target: 'browser',
  minify: true,
  // **Un morceau par page.** La table des routes importe chaque page
  // dynamiquement ; sans cette ligne, l'empaqueteur les remettrait toutes dans
  // le même fichier et ouvrir l'accueil téléchargerait tout le site.
  splitting: true,
  naming: {
    entry: '[name].[ext]',
    // Empreinte dans le nom : un morceau peut alors être mis en cache pour
    // toujours, puisque son nom change avec son contenu.
    chunk: 'morceaux/[name]-[hash].[ext]',
    asset: 'actifs/[name]-[hash].[ext]',
  },
  // Retire les vérifications de développement du runtime. Sans cette ligne,
  // elles partent dans le bundle livré.
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [speedster()],
})

if (!built.success) throw new AggregateError(built.logs, 'build impossible')

// La page part avec le bundle : un `dist/` qu'on ne peut pas ouvrir n'est pas
// un build fini. `bun run preview` sert ce dossier tel quel.
//
// Elle annonce au passage les morceaux que l'entrée importe : sans cela, le
// navigateur ne les découvre qu’après avoir analysé `main.js`, ce qui fait un
// niveau de plus dans la cascade de téléchargements. `modulepreload` les met en
// vol tout de suite — et seulement ceux-là, pas les pages chargées à la demande.
const racine = resolve('dist')
const relatif = (chemin: string) => chemin.slice(racine.length + 1).replaceAll('\\', '/')

const sources = new Map<string, string>()
for (const sortie of built.outputs) {
  if (sortie.path.endsWith('.js')) sources.set(relatif(sortie.path), await sortie.text())
}

const entree = built.outputs.find((sortie) => sortie.kind === 'entry-point')
const initiaux = [...report.closure(sources, entree === undefined ? [] : [relatif(entree.path)])]

const page = await Bun.file('index.html').text()
// L’indentation est reprise de la page : un fichier généré qui casse la mise en
// forme du fichier source se remarque, et pour rien.
const fin = /^([ \t]*)<\/head>/m
const trouve = fin.exec(page)
const marge = trouve?.[1] ?? ''

const annonces = initiaux
  .filter((chemin) => entree !== undefined && chemin !== relatif(entree.path))
  .map((chemin) => `${marge}  <link rel="modulepreload" href="/${chemin}">`)
  .join('\n')

// **La feuille des composants, liée ici et non écrite à la main.** Le style
// d'un composant sort du JavaScript : l'empaqueteur en fait un fichier minifié,
// que le navigateur met en cache et peint avant que le premier script ne soit
// évalué. Encore faut-il que la page le déclare — sinon elle est servie sans
// style, et rien ne le signale. Son nom porte une empreinte, d'où le `<link>`
// posé depuis la sortie du build plutôt qu'écrit dans `index.html`.
const feuilles = built.outputs.filter((sortie) => sortie.path.endsWith('.css'))
if (feuilles.length === 0) {
  throw new Error("aucune feuille produite : le style des composants a disparu. Repassez le plugin en css: 'inject'.")
}

// L'empaqueteur écrit une feuille pour l'entrée, et une par morceau — mais il
// replie déjà **toutes** les règles dans celle de l'entrée, y compris celles des
// pages chargées à la demande. Les lier toutes téléchargerait donc deux fois les
// mêmes règles.
//
// Vérifié plutôt que supposé, et sur les classes de portée : `spd-xxxxxxx` est
// posée une fois par bloc de style, c'est donc la marque exacte de ce qu'une
// feuille contient. Comparer les textes échouerait sur un simple changement
// d'ordre. Une feuille qui apporte une portée absente de l'entrée est liée ; les
// autres sont retirées de `dist/`, où elles ne seraient que du poids mort.
const portees = (css: string): Set<string> => new Set(css.match(/spd-[a-z0-9]+/g) ?? [])

const textes = new Map<string, string>()
for (const sortie of feuilles) textes.set(relatif(sortie.path), await sortie.text())

const principale = [...textes.keys()].find((chemin) => !chemin.includes('/'))
const connues = principale === undefined ? new Set<string>() : portees(textes.get(principale)!)

const doublon = (chemin: string): boolean =>
  chemin !== principale && [...portees(textes.get(chemin)!)].every((portee) => connues.has(portee))

for (const chemin of textes.keys()) {
  if (doublon(chemin)) await rm(join('dist', chemin))
}

const styles = [...textes.keys()]
  .filter((chemin) => !doublon(chemin))
  .map((chemin) => `${marge}  <link rel="stylesheet" href="/${chemin}">`)
  .join('\n')

const tete = [annonces, styles].filter((bloc) => bloc !== '').join('\n')

await Bun.write(
  'dist/index.html',
  tete === '' || trouve === null ? page : page.replace(fin, `${tete}\n${marge}</head>`),
)

// Et tout ce que `public/` contient : c'est là que vivent les fichiers servis
// à leur propre adresse — robots.txt, manifeste, icônes. Sans cette copie, une
// page qui les référence reçoit un 404 en production, et la console le dit.
if (await exists('public')) await cp('public', 'dist', { recursive: true })

// Ce qui part au premier chargement, et ce qui attendra qu'on y aille.
const nom = (chemin: string) => chemin.split(/[\\/]/).slice(-2).join('/')

for (const output of built.outputs) {
  const quand = output.kind === 'chunk' ? 'à la demande' : 'au chargement'
  console.log(`  ${nom(output.path)} — ${(output.size / 1024).toFixed(1)} ko (${quand})`)
}

// Le rapport, seulement quand on le demande : `bun run build --report`. Un
// fichier produit à chaque build serait une ligne de plus dans .gitignore et
// un rapport que personne ne lit.
if (process.argv.includes('--report')) {
  // Importé ici, et pas en tête : ce chemin charge TypeScript pour vérifier les
  // sources, ce qu'un build ordinaire n'a pas à payer.
  const { generators } = await import('@ajustor/speedster/build')

  // Ce qui compte dans le premier chargement est déduit de `index.html` : ses
  // scripts, puis leurs imports **statiques**. Un morceau qu’une route ira
  // chercher par `import()` en est exclu — c’est tout l’intérêt du découpage.
  const rapport = await generators.runReport(generators.REPORT_DEFAULTS)

  console.log(`  rapport : ${rapport.written}`)
  for (const ligne of rapport.summary) console.log(`  ${ligne}`)
}
