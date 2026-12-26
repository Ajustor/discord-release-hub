// Sert `dist/` tel qu'un hébergeur statique le ferait : c'est ce qui permet de
// vérifier le bundle livré, minifié et sans rechargement, avant de le déployer.
const server = Bun.serve({
  port: 4173,

  async fetch(request) {
    const path = new URL(request.url).pathname
    const file = Bun.file(`dist${path === '/' ? '/index.html' : path}`)

    if (await file.exists()) return new Response(file)

    // **Une adresse de route n'est pas un fichier.** Le routeur vit dans le
    // navigateur : `/taches` doit donc rendre la page, qui lira l’URL et montera
    // la bonne route. Sans ce repli, un lien partagé ou un simple F5 tombe sur
    // un 404 — et un hébergeur statique demande le même réglage.
    if (!path.includes('.')) return new Response(Bun.file('dist/index.html'))

    // **404, pas 500, et pas la page.** C'est ce que répond un hébergeur
    // statique, et la différence n'est pas cosmétique : le navigateur demande
    // `/favicon.ico` de lui-même, et recevoir du HTML là où il attendait une
    // image remplit la console — ce que Lighthouse compte comme un défaut de
    // bonnes pratiques.
    return new Response(null, { status: 404 })
  },
})

console.log(`http://localhost:${server.port}`)
