# Discord Release & Screenshot Hub

Système auto-hébergé (Raspberry Pi 5, `linux/arm64`) :

- **`apps/api`** — Elysia + Bun + SQLite. Reçoit les webhooks CI/CD, stocke les captures, gère la configuration par serveur, porte le **bot Discord** (discord.js) et l'authentification **OAuth2 Discord**.
- **`apps/web`** — [speedster-js](https://ajustor.github.io/speedster-js/) : administration des abonnements (à chaud, sans redémarrage) et galerie des captures.
- **`deploy/`** — `docker-compose.yml` ARM64 (nginx en entrée unique, volumes persistants, Cloudflare Tunnel optionnel).
- **`.github/workflows/deploy.yml`** — tests → images `linux/arm64` sur GHCR → déploiement SSH sur le Pi → vérification `/health`.

```
          CI/CD ──POST /api/webhooks/ingest (x-api-key)──┐
                                                         ▼
 navigateur ──► tunnel/TLS ──► web (nginx :80) ──/api──► api (Elysia :3001) ──► Discord
                               └─ statique speedster     ├─ SQLite   /data/sqlite
                                                         └─ fichiers /data/artifacts
```

## Démarrage local

```bash
bun run install:all
cp deploy/.env.example apps/api/.env      # renseigner DISCORD_* et PUBLIC_URL=http://localhost:3000
bun run dev:api                           # :3001
bun run dev:web                           # :3000, relaie /api vers :3001
bun run --cwd apps/api apikey create ci   # clé d'ingestion (affichée une seule fois)
bun run test
```

Sans `DISCORD_TOKEN`, l'API démarre quand même : les webhooks sont stockés mais pas diffusés.

## Application Discord

1. <https://discord.com/developers/applications> → *New Application*.
2. **Bot** : copier le token → `DISCORD_TOKEN`. Aucun intent privilégié n'est requis.
3. **OAuth2** : copier *Client ID* / *Client Secret* → `DISCORD_CLIENT_ID` / `DISCORD_CLIENT_SECRET`, et ajouter le redirect `${PUBLIC_URL}/api/auth/callback`.
4. Inviter le bot : le lien est proposé dans l'UI pour chaque serveur où il est absent (permissions : voir/envoyer, envoyer dans les fils, liens intégrés, fichiers, mentionner les rôles).

Commandes slash : `/latest project:<slug>` (avec autocomplétion) et `/config` (lien vers l'UI, réservé à « Gérer le serveur »). `DISCORD_DEV_GUILD_ID` les enregistre instantanément sur un serveur de test ; sinon l'enregistrement global peut prendre jusqu'à une heure.

## API

| Méthode | Route | Auth | Rôle |
| --- | --- | --- | --- |
| `POST` | `/api/webhooks/ingest` | `x-api-key` | Ingestion multipart (voir ci-dessous) |
| `GET` | `/api/guilds` | session | Serveurs administrables + présence du bot |
| `GET` | `/api/guilds/:id` | session + `MANAGE_GUILD` | Salons et rôles disponibles |
| `GET`/`PUT` | `/api/guilds/:id/subscriptions` | session + `MANAGE_GUILD` | Lecture / remplacement des abonnements |
| `GET` | `/api/artifacts?project_slug&kind&version&sort&page&page_size` | public¹ | Galerie paginée ; `sort=recent` (défaut) ou `project` (par projet, puis version décroissante) |
| `GET` | `/api/artifacts/:id/download[?download=true]` | public¹ | Fichier, `Content-Type` d'origine |
| `GET` | `/api/projects` | public¹ | Projets connus |
| `GET` | `/api/auth/login` · `/callback` · `/me` · `POST /logout` | — | OAuth2 Discord |
| `GET` | `/health` | — | `200` si la base répond (`discord: true/false` en info) |

¹ `GALLERY_PUBLIC=false` pour exiger une session.

### Ingestion depuis la CI

```bash
curl -fsS https://hub.example.com/api/webhooks/ingest \
  -H "x-api-key: $HUB_API_KEY" \
  -F project_slug=mon-mod -F kind=screenshot -F version=1.4.0 \
  -F commit_sha=$GITHUB_SHA -F title="Nightly" -F changelog="$(git log -1 --pretty=%B)" \
  -F 'files[]=@shots/menu.png' -F 'files[]=@shots/ingame.png'
```

- `kind` : `release` | `screenshot` | `alert`. `files[]` (ou `files`) : png, jpeg, webp, gif, avif.
- Au-delà de `COMPRESS_THRESHOLD_BYTES` (8 Mio par défaut), l'image est convertie en `.webp` (qualité dégressive) pour tenir sous la limite d'upload Discord. Les GIF sont laissés tels quels.
- Une `release` avec `changelog` crée aussi un artefact `release_note` (Markdown).
- Plus de 10 captures : l'envoi est découpé en plusieurs messages, la mention n'est faite qu'une fois.
- Réponse `201` : `{ artifacts: [...], dispatch: { delivered, failed } }`.

Gestion des clés : `bun run apikey create <nom> | list | revoke <id>` (en prod : `docker compose exec api bun run apikey …`).

### Abonnements

Un abonnement = (`project_slug`, `event_type`) → `channel_id`, avec `ping_role_id` optionnel. `project_slug = "*"` suit tous les projets. `template_json` personnalise l'embed : `{"title": "…", "description": "…", "content": "…", "color": 16711680}` avec les variables `{project}`, `{version}`, `{title}`, `{changelog}`, `{commit}`.

`format` choisit la présentation du message :

- `embed` (par défaut) : embed classique, avec la première capture en grand.
- `card` : carte Discord (Components V2), avec titre, notes de version, galerie de toutes les captures et bouton vers la galerie web. Le même modèle JSON s'applique ; le texte total est limité à 4000 caractères par Discord, le changelog est tronqué au besoin.

**Salons forum** : chaque événement crée un post, intitulé `projet version — titre` (ou selon `title` du modèle JSON). Les captures au-delà de 10 suivent dans le même post. Les tags du forum portant le nom du projet ou du type d'événement (`release`, `capture`, `alerte`…) sont appliqués ; si le forum exige un tag et qu'aucun ne correspond, le premier tag non réservé aux modérateurs est utilisé. Le bot doit avoir « Envoyer des messages dans les fils », sinon le forum n'apparaît pas dans la liste.

Les abonnements actifs sont mis en cache mémoire ; chaque `PUT` invalide ce cache, donc **le webhook suivant utilise la nouvelle configuration sans redémarrage**.

## Connecteur GitHub

Brancher un dépôt GitHub en un clic depuis l'UI (onglet **GitHub**, réservé à l'administrateur de l'instance : propriétaire de l'application Discord ou ID listé dans `ADMIN_USER_IDS`).

1. **Lien public d'ingestion** : sur le Pi, `bash bootstrap-pi.sh --public-webhook` publie via Tailscale Funnel (port 10000) **uniquement** `/api/webhooks/*` et remplit `WEBHOOK_PUBLIC_URL`. Funnel vise un point d'entrée nginx dédié (`127.0.0.1:8090`) qui ne sert que ce chemin, normalisé (un `%2e%2e` ne peut pas en ressortir). L'UI, l'API d'administration et la galerie restent sur le tailnet. Prérequis console Tailscale : `"nodeAttrs": [{ "target": ["<ip-tailscale-du-pi>"], "attr": ["funnel"] }]`. Côté API : clé vérifiée avant lecture du corps, 20 échecs par IP en 10 min → 429.
2. **Créer l'app GitHub** : bouton dans l'UI ; GitHub crée une app privée sur votre compte (permissions : contents, pull requests, workflows, secrets, variables Actions — aucun webhook) et renvoie ses identifiants au Hub, qui ne garde que l'identifiant et la clé privée.
3. **Installer sur des dépôts** : lien dans l'UI, choisir les dépôts sur GitHub.
4. **Brancher** un dépôt : le Hub crée une clé d'API limitée à ce projet, pose le secret `RELEASE_HUB_KEY` et les variables `RELEASE_HUB_URL` / `RELEASE_HUB_PROJECT`, puis ouvre une PR `release-hub/annonce` ajoutant `.github/workflows/release-hub.yml` (annonce sur `release: published`). Le Hub ne fusionne jamais la PR.
5. **Abonnement** : dans la page du serveur Discord, ajouter un abonnement et choisir le dépôt dans la liste « Projet ». L'administrateur de l'instance y voit tous les dépôts accessibles et peut brancher sur place ceux qui ne le sont pas ; les autres utilisateurs voient les projets déjà connus et peuvent saisir un nom.

**Débrancher** révoque la clé du dépôt ; **Supprimer la liaison** révoque toutes les clés (l'app reste à supprimer dans les réglages GitHub).

## Déploiement sur le Pi 5

Une fois sur le Pi :

```bash
mkdir -p ~/release-hub && cd ~/release-hub
# déposer deploy/.env.example sous le nom .env et le remplir (IMAGE_PREFIX=ghcr.io/<owner>/<repo>)
mkdir -p data/sqlite data/artifacts   # appartenant à l'uid 1000
```

### Initialisation automatique du Pi

`deploy/bootstrap-pi.sh` fait tout depuis le Pi : vérifie Docker et Tailscale, crée `~/release-hub` (dossiers `data/`, compose, `.env` interactif), génère la clé de déploiement (autorisée depuis le tailnet uniquement), relève l'IP Tailscale et la clé d'hôte, puis pousse les secrets dans l'environnement `production` (via `gh` sur le Pi, sinon il affiche les commandes à lancer depuis le PC).

```bash
curl -fsSL https://raw.githubusercontent.com/Ajustor/discord-release-hub/main/deploy/bootstrap-pi.sh -o bootstrap-pi.sh
bash bootstrap-pi.sh            # --no-push, --dir, --ref, --yes : voir --help
```

L'UI n'est **pas exposée sur Internet** : le script lance `tailscale serve` (HTTPS, certificat Tailscale, tailnet uniquement) et remplit `PUBLIC_URL=https://<pi>.<tailnet>.ts.net` automatiquement (`--public-url` pour forcer une autre valeur, `--no-serve` pour ne pas toucher à Tailscale). Prérequis : MagicDNS et *HTTPS Certificates* activés (console → DNS).

Accès depuis le réseau local : `bash bootstrap-pi.sh --lan` publie l'UI sur `http://<ip-locale>:8080` (liée à cette seule IP ; à réserver dans le DHCP de la box) et remplit `EXTRA_URLS`. HTTP en clair : les sessions ouvertes par cette adresse durent 12 h au plus. Relancer sans `--lan` referme l'accès. La connexion Discord y fonctionne aussi : déclarer `<adresse>/api/auth/callback` dans les *Redirects* du portail.

Seules les règles d'accès Tailscale et le client OAuth se créent à la main (console), comme décrit ci-dessous.

### Tailscale

Le runner GitHub rejoint le tailnet le temps du job (nœud éphémère `tag:ci`) et se connecte au Pi en SSH : aucun port n'est ouvert sur Internet.

1. **ACL** (admin console → *Access controls*) :
   ```jsonc
   "tagOwners": { "tag:ci": ["autogroup:admin"] },
   "acls": [
     // … règles existantes …
     { "action": "accept", "src": ["tag:ci"], "dst": ["<nom-du-pi>:22"] }
   ]
   ```
   (avec `grants` à la place d'`acls` : `{ "src": ["tag:ci"], "dst": ["<nom-du-pi>"], "ip": ["tcp:22"] }`).
2. **Client OAuth** (*Settings → OAuth clients*) : scope **Auth Keys → Write**, tag `tag:ci`.
3. **Clé de déploiement** : `ssh-keygen -t ed25519 -f deploy_key -N ""`, puis ajouter `deploy_key.pub` à `~/.ssh/authorized_keys` de l'utilisateur du Pi (membre du groupe `docker`).

Secrets GitHub, environnement `production` :

| Secret | Valeur |
| --- | --- |
| `TS_OAUTH_CLIENT_ID` / `TS_OAUTH_SECRET` | client OAuth Tailscale |
| `PI_HOST` | IP Tailscale du Pi (`tailscale ip -4`, ex. `100.x.y.z`) ou son nom MagicDNS |
| `PI_USER` | utilisateur du Pi |
| `PI_SSH_KEY` | contenu de `deploy_key` (clé privée) |
| `PI_HOST_KEY` | clé d'hôte du Pi, épinglée : sortie de `ssh-keyscan -t ed25519 <PI_HOST>` lancée depuis une machine du tailnet (vérifier l'empreinte avec `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` sur le Pi) |
| `DEPLOY_PATH` | ex. `/home/pi/release-hub` (doit contenir le `.env`) |

```bash
R=Ajustor/discord-release-hub
gh secret set PI_SSH_KEY --env production --repo $R < deploy_key
gh secret set PI_HOST    --env production --repo $R   # saisie interactive
```

À chaque `push` sur `main` : tests API + check/build web → images `linux/arm64` poussées sur GHCR (`:<sha>` et `:latest`) → copie du compose, `docker compose pull && up -d` avec le tag du commit épinglé dans `.env` → **échec du job si `/health` ne répond pas 200 en 2 minutes** (logs affichés).

### Exposition réseau

Le conteneur web n'écoute que sur `127.0.0.1:8080` et l'API n'a aucun port publié. Pour exposer :

- **Cloudflare Tunnel** : `TUNNEL_TOKEN` dans `.env`, `docker compose --profile tunnel up -d`, et dans le dashboard faire pointer le hostname vers `http://web:80`. Pour n'exposer que les webhooks et l'UI, ajouter une règle Cloudflare Access sur `/` en laissant `/api/webhooks/*` et `/api/auth/*` publics.
- **Reverse proxy TLS** (Caddy/Traefik/nginx du Pi) vers `127.0.0.1:8080`.

### Sauvegarde

Tout l'état est dans `DATA_ROOT` (`sqlite/hub.db` + `artifacts/`). `sqlite3 data/sqlite/hub.db ".backup hub.bak"` fonctionne à chaud (WAL).
