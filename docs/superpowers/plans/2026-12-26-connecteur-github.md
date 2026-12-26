# Connecteur GitHub — plan de mise en œuvre

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal :** brancher un dépôt GitHub sur le Hub en un clic depuis l'UI (GitHub App créée par manifest, secret + variables posés, PR du workflow ouverte), avec un point d'ingestion public via Tailscale Funnel.

**Architecture :** un service `github.ts` (JWT d'app, jetons d'installation, REST, chiffrement des secrets) derrière une interface injectable `GitHubApi`, comme `DiscordOAuth`. Les routes `/api/github/*` sont réservées à l'administrateur de l'instance. Une page SpeedsterJS `/github` les pilote. Funnel publie uniquement `/api/webhooks`.

**Tech Stack :** Bun 1.3, Elysia 1.4, bun:sqlite, discord.js 14, `libsodium-wrappers` (nouvelle dépendance), SpeedsterJS (`.spd`), bash.

**Spec :** `docs/superpowers/specs/2026-12-26-connecteur-github-design.md`

## Global Constraints

- Une seule GitHub App par instance (table `github_app`, une ligne `id = 1`).
- Permissions du manifest, exactement : `contents: write`, `pull_requests: write`, `workflows: write`, `secrets: write`, `actions_variables: write`, `metadata: read` ; `public: false` ; `hook_attributes: { active: false }`.
- `redirect_url = ${PUBLIC_URL}/api/github/manifest/callback`, `setup_url = ${PUBLIC_URL}/github`, `setup_on_update: true`.
- Noms posés dans les dépôts : secret `RELEASE_HUB_KEY`, variables `RELEASE_HUB_URL`, `RELEASE_HUB_PROJECT`, branche `release-hub/annonce`, fichier `.github/workflows/release-hub.yml`, titre de PR « Annonces Discord via Release Hub ».
- Nom de clé d'API : `github:<owner>/<repo>`.
- Funnel : port 10000, chemin `/api/webhooks` uniquement ; variable `WEBHOOK_PUBLIC_URL`.
- Limitation de débit : 20 échecs d'authentification par IP en 10 min → 429.
- Admin = propriétaire de l'application Discord (ou membres de son équipe), plus `ADMIN_USER_IDS` (séparés par des virgules).
- Aucune sortie sensible dans les logs. Ne jamais conserver `client_secret` ni `webhook_secret` du manifest. Ne jamais fusionner la PR.
- Textes d'UI et messages en français. Pas de mention d'IA dans le code, les commits ou les PR.

## Review Focus

1. **Re-branchement d'un dépôt déjà branché** : l'ancienne clé est révoquée, la PR existante est mise à jour, pas de doublon dans `github_links`. Test dans la tâche 5.
2. **Dépôt dont la branche `release-hub/annonce` existe déjà** (PR fermée ou branche restée en place) : le fichier est mis à jour sur cette branche, avec le `sha` existant, au lieu d'un échec 422. Test dans la tâche 5.
3. **`WEBHOOK_PUBLIC_URL` vide** : `POST /connect` renvoie 409 avec un message clair, sans créer de clé. Test dans la tâche 5.
4. **Utilisateur connecté mais non admin**, par exemple un gestionnaire de serveur : 403 sur toutes les routes `/api/github/*`. La page n'apparaît pas dans la navigation. Test dans la tâche 4.
5. **Callback du manifest rejoué ou `state` absent** : 400, et rien n'est écrit dans `github_app`. Test dans la tâche 5.

---

### Tâche 1 : configuration, migration et dépôt de données

**Files :**
- Modify : `apps/api/src/config.ts`, `apps/api/src/db/index.ts`, `apps/api/src/db/repo.ts`, `apps/api/test/helpers.ts`
- Test : `apps/api/test/github-repo.test.ts`

**Interfaces :**
- Produces :
  - `Config.webhookPublicUrl: string` (env `WEBHOOK_PUBLIC_URL`, défaut `''`, sans `/` final)
  - `Config.adminUserIds: string[]` (env `ADMIN_USER_IDS`)
  - `GitHubAppRow = { app_id: number; slug: string; client_id: string; pem: string; created_at: string }`
  - `GitHubLink = { repo_full_name: string; installation_id: number; project_slug: string; api_key_id: string; pr_url: string | null; created_at: string }`
  - méthodes du dépôt : `getGitHubApp(): GitHubAppRow | null`, `saveGitHubApp(row: Omit<GitHubAppRow,'created_at'>): void` (upsert `id = 1`), `deleteGitHubApp(): void` (supprime aussi les liens), `listGitHubLinks(): GitHubLink[]`, `getGitHubLink(repo: string): GitHubLink | null`, `upsertGitHubLink(l: Omit<GitHubLink,'created_at'>): void`, `deleteGitHubLink(repo: string): void`

- [ ] **Étape 1 : écrire le test qui échoue.** Dans `github-repo.test.ts` : `saveGitHubApp` puis `getGitHubApp` renvoie `app_id` et `slug`. Un deuxième `saveGitHubApp` remplace la ligne (`SELECT COUNT(*) FROM github_app` = 1). `upsertGitHubLink` deux fois sur le même dépôt donne une seule ligne avec le dernier `api_key_id`. `deleteGitHubApp` vide les deux tables.
- [ ] **Étape 2 :** `cd apps/api && bun test test/github-repo.test.ts`. Attendu : échec, la méthode n'existe pas.
- [ ] **Étape 3 :** écrire la migration 2, à ajouter à la suite de `MIGRATIONS` sans modifier la migration 1. Table `github_app` (`id INTEGER PRIMARY KEY CHECK (id = 1)`, colonnes ci-dessus, `created_at TEXT DEFAULT (datetime('now'))`). Table `github_links` (`repo_full_name TEXT PRIMARY KEY`, colonnes ci-dessus). Ajouter ensuite les méthodes, les champs de `Config`, et les valeurs par défaut des tests dans `helpers.ts` (`webhookPublicUrl: 'https://hooks.example.test'`, `adminUserIds: []`).
- [ ] **Étape 4 :** lancer `bun test` et `bunx tsc --noEmit`. Attendu : tout passe.
- [ ] **Étape 5 :** commit `feat(github): tables et configuration du connecteur`.

### Tâche 2 : limitation de débit sur l'ingestion publique

**Files :**
- Create : `apps/api/src/services/ratelimit.ts`
- Modify : `apps/api/src/routes/webhooks.ts:32-38`, `apps/web/nginx.conf` (aucun changement attendu : `X-Forwarded-For` est déjà transmis, à vérifier seulement)
- Test : `apps/api/test/ratelimit.test.ts`

**Interfaces :**
- Produces : `createFailureLimiter(opts: { max: number; windowMs: number; now?: () => number }) => { blocked(key: string): boolean; fail(key: string): void }`

- [ ] **Étape 1 : écrire le test qui échoue.** Envoyer 20 requêtes avec une mauvaise clé depuis `x-forwarded-for: 203.0.113.9` : 401 à chaque fois. La 21e renvoie 429 `{ error: 'too_many_attempts' }`, **même avec une clé valide**. Une autre IP reçoit toujours 401 ou 201. Après 10 min simulées via `now`, l'IP est débloquée.
- [ ] **Étape 2 :** lancer le test. Attendu : échec.
- [ ] **Étape 3 :** implémenter le limiteur : une `Map` d'horodatages par clé, purgée de façon paresseuse. L'IP est le premier élément de `x-forwarded-for`, ou `'local'` sinon. Le contrôle `blocked` se fait avant `verifyApiKey`, et `fail` est appelé quand la clé est refusée.
- [ ] **Étape 4 :** lancer `bun test`. Attendu : tout passe.
- [ ] **Étape 5 :** commit `feat(webhooks): limiter les échecs d'authentification par IP`.

### Tâche 3 : service GitHub (JWT, jeton d'installation, REST, sealed box)

**Files :**
- Create : `apps/api/src/services/github.ts`
- Modify : `apps/api/package.json` (`libsodium-wrappers` et `@types/libsodium-wrappers`)
- Test : `apps/api/test/github-service.test.ts`

**Interfaces :**
- Produces :
  - `interface GitHubApi`, qui regroupe tout ce dont les routes ont besoin et qui est simulé en test :
    - `convertManifest(code: string): Promise<{ id: number; slug: string; client_id: string; pem: string }>` (`POST /app-manifests/{code}/conversions`, sans authentification)
    - `listRepositories(app: GitHubAppRow): Promise<{ full_name: string; installation_id: number; default_branch: string; private: boolean }[]>` (toutes les installations, paginé par 100)
    - `installationClient(app: GitHubAppRow, installationId: number): Promise<RepoClient>`
  - `interface RepoClient` :
    - `getRepo(full: string): Promise<{ default_branch: string }>`
    - `setSecret(full: string, name: string, value: string): Promise<void>` : chiffre avec `GET .../actions/secrets/public-key`, puis `PUT`.
    - `setVariable(full: string, name: string, value: string): Promise<void>` : `PATCH`, puis `POST` si 404.
    - `ensureBranch(full: string, branch: string, from: string): Promise<void>` : sans effet si la branche existe.
    - `putFile(full: string, branch: string, path: string, content: string, message: string): Promise<void>` : réutilise le `sha` existant.
    - `ensurePullRequest(full: string, head: string, base: string, title: string, body: string): Promise<string>` : renvoie `html_url`, réutilise la PR ouverte si elle existe.
  - `createGitHubApi(fetchImpl?: typeof fetch): GitHubApi`
  - `appJwt(app: GitHubAppRow, now?: number): Promise<string>` : RS256, `iat = now-60`, `exp = now+540`, `iss = String(app_id)`.
  - `sealSecret(publicKeyB64: string, value: string): Promise<string>` : `crypto_box_seal`, en base64.

- [ ] **Étape 1 : écrire les tests qui échouent.**
  - (a) `appJwt` avec une paire RSA générée dans le test (`crypto.subtle.generateKey`, exportée en PKCS#8 PEM) : la signature se vérifie avec la clé publique, et le payload contient `iss = '42'` et `exp - iat = 600`.
  - (b) `sealSecret` : déchiffrer avec `crypto_box_seal_open` et une paire libsodium du test redonne `'drh_x'`.
  - (c) `createGitHubApi(fakeFetch)`, `ensurePullRequest` : si `GET /repos/o/r/pulls?head=o:release-hub/annonce&state=open` renvoie `[{ html_url: 'u' }]`, aucun `POST` n'est fait et `'u'` est renvoyé.
  - (d) `putFile` : quand `GET contents` renvoie `{ sha: 's1' }`, le `PUT` contient `sha: 's1'`.
- [ ] **Étape 2 :** lancer `bun test test/github-service.test.ts`. Attendu : échec.
- [ ] **Étape 3 :** implémenter. Importer la PEM avec `crypto.subtle.importKey('pkcs8', …, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' })`. GitHub fournit une PEM PKCS#1 (`BEGIN RSA PRIVATE KEY`) : la convertir avec `crypto.createPrivateKey(pem).export({ type: 'pkcs8', format: 'pem' })` de `node:crypto`. Jeton d'installation : `POST /app/installations/{id}/access_tokens`. En-têtes : `accept: application/vnd.github+json`, `x-github-api-version: 2022-11-28`. En cas d'erreur HTTP, lever `GitHubError(status, message)` sans inclure le corps de la requête.
- [ ] **Étape 4 :** lancer `bun test` et `bunx tsc --noEmit`. Attendu : tout passe.
- [ ] **Étape 5 :** commit `feat(github): client d'app GitHub et chiffrement des secrets`.

### Tâche 4 : administrateur de l'instance

**Files :**
- Modify : `apps/api/src/discord/types.ts`, `apps/api/src/discord/client.ts`, `apps/api/src/routes/auth.ts` (`/me`), `apps/api/test/helpers.ts`
- Create : `apps/api/src/routes/admin.ts`
- Test : `apps/api/test/admin.test.ts`

**Interfaces :**
- Produces :
  - `GuildDirectory.ownerIds(): string[]` : renvoie `[]` si le bot n'est pas prêt. Implémentation : `client.application.fetch()` au `ready`, propriétaire `User`, ou membres de `Team`. `nullDirectory` renvoie `[]`.
  - `isAdmin(ctx: AppContext, userId: string): boolean` : `config.adminUserIds` ∪ `directory.ownerIds()`.
  - `adminGuard(ctx)` : plugin Elysia (scoped) qui renvoie 401 sans session et 403 `{ error: 'forbidden' }` si l'utilisateur n'est pas admin.
  - `/api/auth/me` renvoie en plus `is_admin: boolean`.

- [ ] **Étape 1 : écrire le test qui échoue.** Dans `helpers.ts`, le faux `directory.ownerIds` renvoie `['555555555555555555']` (alice). `/api/auth/me` renvoie `is_admin: true`. Avec `ownerIds: () => []` et `adminUserIds: []`, une route protégée de test renvoie 403. Avec `adminUserIds: ['555555555555555555']`, elle renvoie 200.
- [ ] **Étape 2 :** lancer le test. Attendu : échec.
- [ ] **Étape 3 :** implémenter.
- [ ] **Étape 4 :** lancer `bun test`. Attendu : tout passe.
- [ ] **Étape 5 :** commit `feat(auth): administrateur de l'instance`.

### Tâche 5 : routes `/api/github` et modèle de workflow

**Files :**
- Create : `apps/api/src/routes/github.ts`, `apps/api/src/services/workflow-template.ts`
- Modify : `apps/api/src/context.ts` (`github: GitHubApi`), `apps/api/src/app.ts`, `apps/api/src/index.ts`, `apps/api/test/helpers.ts` (faux `GitHubApi` qui enregistre les appels)
- Test : `apps/api/test/github-routes.test.ts`

**Interfaces :**
- Consumes : tâches 1, 3 et 4, plus `createApiKey(repo, name)` et `repo.revokeApiKey(id): boolean` (existants).
- Produces : les routes suivantes, toutes derrière `adminGuard` sauf le callback, qui exige une session admin **et** le cookie `drh_gh_state`.
  - `GET /api/github` → `{ configured: boolean; app?: { slug: string; install_url: string; settings_url: string }; webhook_url: string | null; links: GitHubLink[] }`
  - `POST /api/github/manifest` → `{ action: 'https://github.com/settings/apps/new?state=<s>'; manifest: string }`. Pose le cookie `drh_gh_state` (10 min, httpOnly). Le nom de l'app est `Release Hub (<host de PUBLIC_URL>)`, tronqué à 34 caractères.
  - `GET /api/github/manifest/callback?code&state` → appelle `convertManifest`, puis `saveGitHubApp`, puis redirige (302) vers `${PUBLIC_URL}/github`.
  - `GET /api/github/repos` → dépôts accessibles, chacun avec `linked: boolean` et `pr_url`.
  - `POST /api/github/connect` body `{ repo: string; project_slug: string }`, où `project_slug` suit `^[a-z0-9][a-z0-9._-]{0,63}$` → `{ pr_url: string; project_slug: string }`.
  - `DELETE /api/github/links/:owner/:repo` → révoque la clé et supprime le lien.
  - `DELETE /api/github` → `deleteGitHubApp()` et révocation des clés de tous les liens.
  - `renderWorkflow(): string` dans `workflow-template.ts`.

Séquence de `connect`, dans cet ordre :
1. 409 `{ error: 'no_webhook_url' }` si `webhookPublicUrl` est vide.
2. 404 si le dépôt n'est pas dans `listRepositories`.
3. Révoquer la clé du lien existant.
4. `createApiKey(repo, 'github:' + full)`.
5. `setSecret RELEASE_HUB_KEY`.
6. `setVariable RELEASE_HUB_URL = webhookPublicUrl`.
7. `setVariable RELEASE_HUB_PROJECT`.
8. `ensureBranch('release-hub/annonce', default_branch)`.
9. `putFile('.github/workflows/release-hub.yml', renderWorkflow())`.
10. `ensurePullRequest`.
11. `upsertGitHubLink`.

Si un appel GitHub échoue, révoquer la clé tout juste créée et renvoyer 502 `{ error: 'github', message }`.

Modèle du workflow (texte fixe ; les valeurs viennent des secrets et variables, rien n'est interpolé côté serveur) :
```yaml
name: Annonce Discord (Release Hub)
on:
  release:
    types: [published]
permissions:
  contents: read
jobs:
  annonce:
    runs-on: ubuntu-latest
    steps:
      - name: Envoi au Release Hub
        env:
          HUB_URL: ${{ vars.RELEASE_HUB_URL }}
          HUB_KEY: ${{ secrets.RELEASE_HUB_KEY }}
          PROJECT: ${{ vars.RELEASE_HUB_PROJECT }}
          VERSION: ${{ github.event.release.tag_name }}
          TITLE: ${{ github.event.release.name }}
          NOTES: ${{ github.event.release.body }}
        run: |
          curl -fsS --retry 3 "$HUB_URL/api/webhooks/ingest" \
            -H "x-api-key: $HUB_KEY" \
            --form-string "project_slug=$PROJECT" \
            --form-string kind=release \
            --form-string "version=$VERSION" \
            --form-string "commit_sha=$GITHUB_SHA" \
            --form-string "title=${TITLE:-$VERSION}" \
            --form-string "changelog=$(printf '%s' "$NOTES" | head -c 20000)"
          # Captures : ajouter une ligne par image, après un actions/checkout :
          #   -F 'files[]=@chemin/capture.png'
```

- [ ] **Étape 1 : écrire les tests qui échouent.**
  - (a) Non admin : 403 sur `GET /api/github`.
  - (b) `POST /manifest` : le JSON du manifest contient exactement les permissions des Global Constraints et `hook_attributes.active === false`. Le cookie `drh_gh_state` est posé.
  - (c) Callback sans cookie ou avec un `state` différent : 400, et `getGitHubApp()` reste `null`. Avec le bon `state` : 302 vers `https://hub.example.test/github`, et l'app est enregistrée.
  - (d) `connect` alors que `webhookPublicUrl: ''` : 409, aucune clé créée.
  - (e) `connect` nominal : l'ordre des appels du faux client correspond à la séquence. Le secret passé à `setSecret` est une clé `drh_` acceptée par `verifyApiKey`. Le fichier contient `vars.RELEASE_HUB_URL`. La réponse contient `pr_url`.
  - (f) `connect` deux fois : l'ancienne clé est refusée par `verifyApiKey`, et `listGitHubLinks().length === 1`.
  - (g) `setVariable` qui lève `GitHubError(403)` : 502, et la nouvelle clé est révoquée.
  - (h) `DELETE /links/o/r` : la clé est révoquée et le lien supprimé.
- [ ] **Étape 2 :** lancer les tests. Attendu : échec.
- [ ] **Étape 3 :** implémenter. Le `GitHubApi` réel est créé dans `index.ts` avec `createGitHubApi()`.
- [ ] **Étape 4 :** lancer `bun test` et `bunx tsc --noEmit`. Attendu : tout passe.
- [ ] **Étape 5 :** commit `feat(github): création de l'app, branchement des dépôts par PR`.

### Tâche 6 : page UI `/github`

**Files :**
- Create : `apps/web/src/routes/github/+page.spd`
- Modify : `apps/web/src/lib/api.ts` (types et appels de la tâche 5, `Utilisateur.is_admin`), `apps/web/src/routes/+layout.spd` (lien « GitHub » si `is_admin`), `apps/web/src/lang/fr.json`, `apps/web/src/routes.generated.ts` (régénéré avec `bunx speedster routes`)

**Interfaces :**
- Consumes : les routes de la tâche 5.

Comportement :
- **Non configuré :** texte explicatif et bouton **Créer l'app GitHub**. Le bouton appelle `POST /api/github/manifest`, puis construit et soumet un `<form method="post" action=…>` avec un champ caché `manifest`.
- **Configuré :** lien **Installer sur des dépôts** (`data-externe`) et tableau des dépôts. Chaque ligne affiche le nom et l'état (branché, avec lien vers la PR, ou non). Un champ slug pré-rempli avec le nom du dépôt en minuscules, et les boutons **Brancher** ou **Débrancher**.
- **Après un branchement :** message « PR ouverte : <lien>. Créez l'abonnement pour le projet `<slug>` dans la page de votre serveur. »
- **Si `webhook_url` est `null` :** bandeau « Lien public non configuré : relancer bootstrap-pi.sh --public-webhook », et les boutons **Brancher** désactivés.
- **En bas de page :** **Supprimer la liaison** (avec confirmation) et lien vers les réglages de l'app sur GitHub.

- [ ] **Étape 1 :** écrire la page et les clés i18n. Rappels : réactivité par affectation, sans `.push` ; accolades ICU échappées avec `'{…}'`.
- [ ] **Étape 2 :** dans `apps/web`, lancer `bunx speedster routes && bunx speedster check src && bunx tsc --noEmit && bun run build`. Attendu : aucun problème signalé, build OK.
- [ ] **Étape 3 :** vérification manuelle avec `bun run dev:api` et `bun run dev:web`, sans GitHub réel. La page affiche l'état non configuré pour un admin. Le lien « GitHub » est absent pour un non-admin.
- [ ] **Étape 4 :** commit `feat(web): page de connexion GitHub`.

### Tâche 7 : Funnel, script de bootstrap, documentation

**Files :**
- Modify : `deploy/bootstrap-pi.sh`, `deploy/.env.example`, `README.md`

- [ ] **Étape 1 :** dans `bootstrap-pi.sh`, ajouter l'option `--public-webhook`. Avec `PI_DNS` présent, elle lance :
  `timeout 30 sudo tailscale funnel --bg --https=10000 --set-path=/api/webhooks "http://127.0.0.1:$WEB_PORT/api/webhooks"`
  Puis `set_env WEBHOOK_PUBLIC_URL "https://$PI_DNS:10000"`. En cas d'échec, afficher le bloc `nodeAttrs` à ajouter dans la console :
  `{ "target": ["<ip-tailscale-du-pi>"], "attr": ["funnel"] }`
  Sans l'option, rien n'est fait. Un Funnel existant n'est pas retiré, mais le script avertit et indique la commande `sudo tailscale funnel --https=10000 off`. Mettre à jour la plage `sed -n` de `--help`.
- [ ] **Étape 2 :** dans `.env.example`, ajouter `WEBHOOK_PUBLIC_URL=` et `ADMIN_USER_IDS=`, avec leurs commentaires.
- [ ] **Étape 3 :** dans le README, ajouter une section « Connecteur GitHub » : prérequis Funnel, création de l'app, installation, Brancher, création de l'abonnement, Débrancher. Indiquer ce que Funnel expose et ce qu'il n'expose pas.
- [ ] **Étape 4 :** lancer `bash -n deploy/bootstrap-pi.sh` et `bash deploy/bootstrap-pi.sh --help`. Attendu : la nouvelle option apparaît dans l'aide.
- [ ] **Étape 5 :** commit `deploy: lien public d'ingestion via Tailscale Funnel`.

### Tâche 8 : vérification de bout en bout

- [ ] **Étape 1 :** lancer `bun test` dans `apps/api`, puis `speedster check` et le build dans `apps/web`. Attendu : tout passe.
- [ ] **Étape 2 :** construire les images Docker localement (`docker build --target runtime`) pour l'API et le web. Attendu : build OK, `libsodium-wrappers` présent dans l'image.
- [ ] **Étape 3 :** pousser la branche, ouvrir la PR et attendre que la CI « Tests » passe.
