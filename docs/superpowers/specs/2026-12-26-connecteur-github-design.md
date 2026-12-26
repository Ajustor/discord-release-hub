# Connecteur GitHub — conception

## Intention

Brancher un projet GitHub sur le Hub doit tenir en un clic depuis l'UI, sans manipuler de secrets à la main ni faire rejoindre le tailnet à chaque job. Aujourd'hui il faut : créer une clé d'API sur le Pi, poser 3 secrets + 1 variable dans le dépôt, copier un workflow, ouvrir un port dans l'ACL Tailscale.

## Objectifs

1. **Lien public d'ingestion** : `POST /api/webhooks/ingest` joignable depuis Internet (runners GitHub hébergés), le reste du Hub restant réservé au tailnet.
2. **GitHub App propre au Hub**, créée en un clic depuis l'UI (flux *manifest* de GitHub), installée par l'utilisateur sur les dépôts de son choix.
3. **Bouton « Brancher »** par dépôt : génère une clé d'API dédiée, pose le secret et les variables Actions dans le dépôt, ouvre une PR ajoutant le workflow d'annonce.

## Non-objectifs

- Recevoir les webhooks natifs GitHub (`release`, `push`…) : le workflow reste l'émetteur (il peut joindre des captures, ce que le webhook natif ne fait pas).
- Créer automatiquement les abonnements Discord : ils restent configurés par serveur dans l'UI existante (l'écran « Brancher » rappelle le slug à utiliser).
- Multi-comptes / multi-apps : une seule GitHub App par instance.

## Anti-objectifs

- Exposer l'UI, l'API d'administration ou la galerie sur Internet.
- Stocker un token GitHub longue durée (PAT) : uniquement la clé privée de l'app, et des jetons d'installation d'une heure générés à la demande.
- Fusionner la PR à la place de l'utilisateur.

## Contraintes

- Pi en tailnet uniquement ; le port 443 du Pi est occupé par Pi-hole ; l'UI est servie en `tailscale serve` sur 8443.
- Tailscale Funnel n'accepte que les ports 443, 8443 et 10000.
- Écrire dans `.github/workflows/` exige la permission GitHub App `workflows: write`.
- Les secrets Actions doivent être chiffrés (*sealed box* libsodium) avec la clé publique du dépôt.
- Dépôt public : aucune donnée sensible dans les logs CI.

## Approches envisagées

| | Approche | Pour | Contre |
|---|---|---|---|
| **A (retenue)** | GitHub App dédiée, créée via manifest | jetons courts, périmètre = dépôts installés, rien n'expire, tout depuis l'UI | le plus de code (JWT, manifest, chiffrement des secrets) |
| B | Token personnel (PAT) dans `.env` | simple | expire, à renouveler à la main ; souvent trop large |
| C | Action réutilisable + commande `gh` sur le PC | très rapide | hors UI, manipulations manuelles |

Lien public : **Tailscale Funnel** (déjà installé) plutôt que Cloudflare Tunnel (domaine + compte supplémentaires). Choix validés par l'utilisateur.

## Conception

### 1. Lien public (Funnel)

- Nouvelle option explicite `bootstrap-pi.sh --public-webhook` (rien n’est publié sans elle) :
  `tailscale funnel --bg --https=10000 --set-path=/api/webhooks http://127.0.0.1:${WEB_PORT}/api/webhooks`
  Seul le préfixe `/api/webhooks` est publié ; `/`, `/api/guilds`, `/api/auth`, la galerie restent inaccessibles depuis Internet.
- Nouvelle variable `WEBHOOK_PUBLIC_URL=https://<pi>.<tailnet>.ts.net:10000` remplie par le script ; c'est elle que le Hub met dans les dépôts.
- Prérequis console Tailscale (documenté, affiché par le script) : attribut `funnel` pour le nœud du Pi dans `nodeAttrs`.
- Protection existante : clé d'API vérifiée avant lecture du corps (401 immédiat), taille max 100 Mio. Ajout : limitation de débit simple en mémoire sur les échecs d'authentification (par IP `X-Forwarded-For`, 20 échecs / 10 min → 429).

### 2. GitHub App (création en un clic)

- Page UI **/github** (nouvel onglet « GitHub »), réservée à l'**administrateur de l'instance** = propriétaire de l'application Discord (lu via le bot : `client.application.owner`, membres de l'équipe si l'app appartient à une équipe), surchargeable par `ADMIN_USER_IDS` dans `.env`. *Choix de conception : évite une configuration supplémentaire.*
- État « non configuré » → bouton **Créer l'app GitHub** : formulaire POST vers `https://github.com/settings/apps/new?state=…` avec le manifest :
  - `name` : « Release Hub (<hôte>) », `url` : `PUBLIC_URL`, `public: false`
  - `redirect_url` : `${PUBLIC_URL}/api/github/manifest/callback`
  - `setup_url` : `${PUBLIC_URL}/github` (`setup_on_update: true`)
  - `hook_attributes: { active: false }` (aucun webhook)
  - `default_permissions` : `contents: write`, `pull_requests: write`, `workflows: write`, `secrets: write`, `actions_variables: write`, `metadata: read`
- Callback : vérifie `state` (cookie), échange `code` via `POST /app-manifests/{code}/conversions` → stocke `app_id`, `slug`, `client_id`, `pem` dans une table `github_app` (une ligne). Les secrets client/webhook renvoyés ne sont pas conservés (inutiles).
- État « configuré » → lien **Installer sur des dépôts** (`https://github.com/apps/<slug>/installations/new`) et liste des dépôts accessibles (toutes installations confondues).
- Bouton **Supprimer la liaison** : efface la ligne (l'app reste à supprimer côté GitHub, lien fourni).

### 3. Bouton « Brancher »

Formulaire par dépôt : `project_slug` (défaut : nom du dépôt en minuscules), déclencheur (`release publiée` coché ; option `captures` ajoute un exemple commenté).

Séquence (jeton d'installation, 1 h) :
1. Crée une clé d'API `github:<owner>/<repo>` (révoque la précédente de même nom si re-branchement).
2. Secret Actions `RELEASE_HUB_KEY` (chiffré sealed box avec la clé publique du dépôt).
3. Variables Actions `RELEASE_HUB_URL` (= `WEBHOOK_PUBLIC_URL`) et `RELEASE_HUB_PROJECT`.
4. Branche `release-hub/annonce` depuis la branche par défaut, fichier `.github/workflows/release-hub.yml`, PR « Annonces Discord via Release Hub ». Si la PR existe déjà, elle est mise à jour.
5. Renvoie le lien de la PR ; l'UI rappelle de créer l'abonnement côté serveur Discord avec le slug.

Table `github_links` : `repo_full_name`, `installation_id`, `project_slug`, `api_key_id`, `pr_url`, `created_at` — affiche l'état « branché » dans la liste. **Débrancher** révoque la clé (le workflow restant dans le dépôt échouera en 401, message explicite).

Workflow généré : déclenché sur `release: published`, `curl --form-string` vers `${{ vars.RELEASE_HUB_URL }}/api/webhooks/ingest` avec `x-api-key: ${{ secrets.RELEASE_HUB_KEY }}`, notes tronquées à 20 000 caractères ; aucune étape Tailscale.

### 4. Implémentation (repères)

- `apps/api/src/services/github.ts` : JWT RS256 (WebCrypto), jeton d'installation, appels REST via `fetch` ; interface injectable pour les tests (comme `DiscordOAuth`).
- Chiffrement sealed box : dépendance `libsodium-wrappers` (référence GitHub). *Choix : bibliothèque éprouvée plutôt qu'une implémentation maison.*
- Migration SQLite 2 : tables `github_app`, `github_links`.
- Routes `apps/api/src/routes/github.ts` sous `/api/github/*`, toutes derrière session + garde admin.
- UI : `apps/web/src/routes/github/+page.spd`.
- Tests : manifest/callback (state), garde admin, séquence « Brancher » contre un faux client GitHub (ordre des appels, contenu du workflow, secret chiffré déchiffrable avec la clé de test), limitation de débit.

## Laissé au constructeur

- Mise en forme de la page /github, textes.
- Gestion de la pagination des dépôts (`/installation/repositories`).
- Message d'erreur si `WEBHOOK_PUBLIC_URL` est vide (bouton « Brancher » désactivé avec explication).
