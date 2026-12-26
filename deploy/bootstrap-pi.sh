#!/usr/bin/env bash
# Initialise un Raspberry Pi 5 pour le déploiement continu de Release Hub,
# puis fournit à GitHub les secrets de l'environnement `production`.
#
# À lancer SUR LE PI, avec l'utilisateur qui fera tourner Docker :
#   curl -fsSL https://raw.githubusercontent.com/Ajustor/discord-release-hub/main/deploy/bootstrap-pi.sh -o bootstrap-pi.sh
#   bash bootstrap-pi.sh                # prépare le Pi, pousse les secrets si `gh` est connecté
#   bash bootstrap-pi.sh --no-push      # prépare le Pi, affiche les commandes à lancer depuis le PC
#
# Options :
#   --repo OWNER/NAME   dépôt GitHub            (défaut : Ajustor/discord-release-hub)
#   --dir CHEMIN        dossier de déploiement  (défaut : ~/release-hub)
#   --ref BRANCHE       branche d'où lire compose et .env.example (défaut : main)
#   --no-push           ne pas appeler `gh`, même s'il est disponible
#   --yes               aucune question : garde le .env existant / les valeurs par défaut
#   --public-url URL    force PUBLIC_URL (défaut : https://<pi>.<tailnet>.ts.net via `tailscale serve`)
#   --lan               rend aussi l'UI accessible depuis le réseau local (http://<ip-locale>:8080) ;
#                       sans cette option, un accès local ouvert auparavant est refermé
#   --https-port PORT   port HTTPS du tailnet pour l'UI (défaut : 443 ; ex. 8443 si 443 est déjà pris)
#   --no-serve          ne pas configurer `tailscale serve`
#   --public-webhook    publie sur Internet (Tailscale Funnel, port 10000) le SEUL chemin /api/webhooks,
#                       pour que les CI GitHub envoient sans rejoindre le tailnet (connecteur GitHub)
#
# Idempotent : relancer le script ne régénère ni la clé ni le .env existants.
set -euo pipefail

REPO="Ajustor/discord-release-hub"
DEPLOY_DIR="$HOME/release-hub"
PUSH=auto
REF=main
ASSUME_YES=false
PUBLIC_URL_OVERRIDE=''
SERVE=true
HTTPS_PORT=443
LAN=false
PUBLIC_WEBHOOK=false
while [ $# -gt 0 ]; do
  case "$1" in
    --repo) REPO=$2; shift 2 ;;
    --dir) DEPLOY_DIR=$2; shift 2 ;;
    --ref) REF=$2; shift 2 ;;
    --no-push) PUSH=no; shift ;;
    --yes) ASSUME_YES=true; shift ;;
    --public-url) PUBLIC_URL_OVERRIDE=${2%/}; shift 2 ;;
    --no-serve) SERVE=false; shift ;;
    --https-port) HTTPS_PORT=$2; shift 2 ;;
    --lan) LAN=true; shift ;;
    --public-webhook) PUBLIC_WEBHOOK=true; shift ;;
    -h|--help) sed -n '2,24p' "$0"; exit 0 ;;
    *) echo "Option inconnue : $1" >&2; exit 2 ;;
  esac
done

ENV_NAME=production
KEY_FILE="$HOME/.ssh/release-hub-deploy"
RAW="https://raw.githubusercontent.com/$REPO/$REF"
IMAGE_PREFIX="ghcr.io/$(echo "$REPO" | tr '[:upper:]' '[:lower:]')"

bold() { printf '\n\033[1m%s\033[0m\n' "$*"; }
ok() { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*"; }
die() { printf '  \033[31m✗\033[0m %s\n' "$*" >&2; exit 1; }
ask() { # ask VAR "Question" [défaut] [secret]
  local __var=$1 __q=$2 __def=${3:-} __secret=${4:-} __val=''
  if $ASSUME_YES; then printf -v "$__var" '%s' "$__def"; return; fi
  if [ -n "$__secret" ]; then read -rsp "  $__q : " __val </dev/tty; echo
  else read -rp "  $__q${__def:+ [$__def]} : " __val </dev/tty; fi
  printf -v "$__var" '%s' "${__val:-$__def}"
}

# ── 1. Prérequis ──────────────────────────────────────────────────────────────
bold "1. Prérequis"
[ "$(uname -m)" = aarch64 ] && ok "architecture arm64" || warn "architecture $(uname -m) (images publiées en linux/arm64)"
command -v docker >/dev/null || die "Docker absent : curl -fsSL https://get.docker.com | sh"
docker compose version >/dev/null 2>&1 || die "plugin docker compose absent (paquet docker-compose-plugin)"
docker info >/dev/null 2>&1 || die "$USER ne peut pas parler au démon Docker : sudo usermod -aG docker $USER, puis se reconnecter"
ok "docker $(docker version --format '{{.Server.Version}}') + compose"
command -v curl >/dev/null || die "curl absent"
command -v tailscale >/dev/null || die "Tailscale absent : curl -fsSL https://tailscale.com/install.sh | sh"
PI_HOST=$(tailscale ip -4 2>/dev/null | head -1 || true)
[ -n "$PI_HOST" ] || die "Tailscale non connecté : sudo tailscale up"
# Nom MagicDNS du Pi (premier DNSName du JSON = celui de « Self »), sans le point final.
PI_DNS=$(tailscale status --json 2>/dev/null | grep -o '"DNSName": *"[^"]*"' | head -1 | cut -d'"' -f4 | sed 's/\.$//' || true)
ok "Tailscale : $PI_HOST (${PI_DNS:-nom MagicDNS indisponible})"
systemctl is-active --quiet ssh 2>/dev/null || systemctl is-active --quiet sshd 2>/dev/null || warn "le service SSH ne semble pas actif"

# ── 2. Dossier de déploiement ────────────────────────────────────────────────
bold "2. Dossier $DEPLOY_DIR"
mkdir -p "$DEPLOY_DIR/data/sqlite" "$DEPLOY_DIR/data/artifacts"
# Les conteneurs tournent en uid 1000 (utilisateur bun de l'image).
if [ "$(stat -c %u "$DEPLOY_DIR/data/sqlite")" != 1000 ] || [ "$(stat -c %u "$DEPLOY_DIR/data/artifacts")" != 1000 ]; then
  sudo chown -R 1000:1000 "$DEPLOY_DIR/data/sqlite" "$DEPLOY_DIR/data/artifacts"
fi
ok "data/sqlite et data/artifacts (uid 1000)"
curl -fsSL "$RAW/deploy/docker-compose.yml" -o "$DEPLOY_DIR/docker-compose.yml"
ok "docker-compose.yml"

# ── 3. Fichier .env ──────────────────────────────────────────────────────────
bold "3. Configuration (.env)"
ENV_FILE="$DEPLOY_DIR/.env"
set_env() { # set_env CLÉ VALEUR — remplace ou ajoute, sans interpréter la valeur
  local key=$1 value=$2 tmp
  tmp=$(mktemp)
  # Valeurs passées par l'environnement : awk -v interpréterait les antislashs.
  K="$key" V="$value" awk 'BEGIN{k=ENVIRON["K"]; v=ENVIRON["V"]} index($0, k"=")==1 {print k"="v; done=1; next} {print} END{if(!done) print k"="v}' "$ENV_FILE" >"$tmp"
  cat "$tmp" >"$ENV_FILE"; rm -f "$tmp"
}
if [ -f "$ENV_FILE" ]; then
  ok ".env existant conservé"
else
  curl -fsSL "$RAW/deploy/.env.example" -o "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  set_env IMAGE_PREFIX "$IMAGE_PREFIX"
  echo "  Application Discord : https://discord.com/developers/applications"
  ask v "DISCORD_CLIENT_ID" ""; set_env DISCORD_CLIENT_ID "$v"
  ask v "DISCORD_CLIENT_SECRET (masqué)" "" secret; set_env DISCORD_CLIENT_SECRET "$v"
  ask v "DISCORD_TOKEN du bot (masqué)" "" secret; set_env DISCORD_TOKEN "$v"
  ask v "Serveur de test pour les commandes slash (optionnel)" ""; set_env DISCORD_DEV_GUILD_ID "$v"
  ask v "TUNNEL_TOKEN Cloudflare (optionnel, masqué)" "" secret; set_env TUNNEL_TOKEN "$v"
  ok ".env créé (chmod 600)"
fi

# ── 3 bis. Accès à l'UI : tailnet uniquement, en HTTPS ───────────────────────
bold "3 bis. Accès à l'UI (tailnet uniquement)"
WEB_PORT=$(grep -E '^WEB_PORT=' "$ENV_FILE" | cut -d= -f2- || true); WEB_PORT=${WEB_PORT:-8080}
if [ -n "$PUBLIC_URL_OVERRIDE" ]; then
  PUBLIC_URL=$PUBLIC_URL_OVERRIDE
elif [ -n "$PI_DNS" ]; then
  PUBLIC_URL="https://$PI_DNS"
  [ "$HTTPS_PORT" = 443 ] || PUBLIC_URL="$PUBLIC_URL:$HTTPS_PORT"
  if $SERVE; then
    # `tailscale serve` (et non funnel) : HTTPS avec certificat Tailscale, visible du tailnet seulement.
    # Port dédié : ne touche pas à ce qui est déjà servi sur 443 (Pi-hole, etc.).
    if tailscale serve status 2>/dev/null | grep -qF "$PUBLIC_URL"; then
      ok "tailscale serve déjà en place sur $PUBLIC_URL"
    elif timeout 30 sudo tailscale serve --bg --https="$HTTPS_PORT" "http://127.0.0.1:$WEB_PORT"; then
      ok "tailscale serve : $PUBLIC_URL → 127.0.0.1:$WEB_PORT"
    else
      warn "tailscale serve a échoué : activer MagicDNS et « HTTPS Certificates » (console → DNS), puis relancer"
    fi
  fi
else
  PUBLIC_URL="http://$PI_HOST:$WEB_PORT"
  warn "MagicDNS indisponible : repli sur $PUBLIC_URL (sans HTTPS)"
fi
set_env PUBLIC_URL "$PUBLIC_URL"
# Accessible depuis le tailnet : le port local doit écouter au-delà de 127.0.0.1 seulement
# si on n'utilise pas `tailscale serve`.
case "$PUBLIC_URL" in http://*) set_env WEB_BIND "$PI_HOST" ;; esac
ok "PUBLIC_URL=$PUBLIC_URL"
REDIRECTS="$PUBLIC_URL/api/auth/callback"
if $LAN; then
  # Adresse locale du Pi : celle de l'interface qui porte la route par défaut.
  # (À réserver dans le DHCP de la box : si elle change, le conteneur web ne démarre plus.)
  LAN_IP=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "src") print $(i + 1)}')
  if [ -n "$LAN_IP" ]; then
    set_env WEB_LAN_BIND "$LAN_IP"
    set_env WEB_LAN_PORT "$WEB_PORT"
    set_env EXTRA_URLS "http://$LAN_IP:$WEB_PORT"
    REDIRECTS="$REDIRECTS http://$LAN_IP:$WEB_PORT/api/auth/callback"
    ok "réseau local : http://$LAN_IP:$WEB_PORT (HTTP en clair, sessions limitées à 12 h)"
  else
    warn "adresse locale introuvable : --lan ignoré"
  fi
else
  # Sans --lan : on referme explicitement un accès local ouvert lors d'un précédent lancement.
  set_env WEB_LAN_BIND 127.0.0.1
  set_env WEB_LAN_PORT 8081
  set_env EXTRA_URLS ''
fi
WEBHOOK_PORT=$(grep -E '^WEBHOOK_PORT=' "$ENV_FILE" | cut -d= -f2- || true)
# Lien public d'ingestion (Funnel) : uniquement /api/webhooks, l'UI reste sur le tailnet.
if $PUBLIC_WEBHOOK; then
  if [ -z "$PI_DNS" ]; then
    warn "MagicDNS indisponible : --public-webhook ignoré"
  # Cible : le point d'entrée nginx dédié (port 8090), qui ne sert que /api/webhooks/.
  elif timeout 30 sudo tailscale funnel --bg --https=10000 --set-path=/api/webhooks "http://127.0.0.1:${WEBHOOK_PORT:-8090}/api/webhooks"; then
    set_env WEBHOOK_PUBLIC_URL "https://$PI_DNS:10000"
    ok "lien public d'ingestion : https://$PI_DNS:10000/api/webhooks/ingest (seul chemin exposé)"
  else
    warn "tailscale funnel a échoué : autoriser Funnel pour ce Pi dans la console (Access controls), puis relancer :"
    echo '     "nodeAttrs": [{ "target": ["'"$PI_HOST"'"], "attr": ["funnel"] }]'
  fi
elif tailscale funnel status 2>/dev/null | grep -q ':10000'; then
  warn "un Funnel est actif sur le port 10000 (non retiré) ; pour le couper : sudo tailscale funnel --https=10000 off"
fi
ok "redirects OAuth2 à déclarer dans le portail Discord :"
for r in $REDIRECTS; do echo "     $r"; done

# ── 4. Clé SSH de déploiement ────────────────────────────────────────────────
bold "4. Clé SSH de déploiement"
install -m 700 -d "$HOME/.ssh"
if [ ! -f "$KEY_FILE" ]; then
  ssh-keygen -q -t ed25519 -N '' -C "github-actions@$REPO" -f "$KEY_FILE"
  ok "clé générée : $KEY_FILE"
else
  ok "clé existante : $KEY_FILE"
fi
AUTH="$HOME/.ssh/authorized_keys"
touch "$AUTH"; chmod 600 "$AUTH"
PUB=$(cut -d' ' -f1-2 "$KEY_FILE.pub")
if ! grep -qF "$PUB" "$AUTH"; then
  # Restreinte au réseau Tailscale (100.64.0.0/10) et sans redirections.
  echo "from=\"100.64.0.0/10,fd7a:115c:a1e0::/48\",no-port-forwarding,no-agent-forwarding,no-X11-forwarding $(cat "$KEY_FILE.pub")" >>"$AUTH"
  ok "clé publique autorisée (depuis le tailnet uniquement)"
else
  ok "clé publique déjà autorisée"
fi

# Clé d'hôte, épinglée côté CI (StrictHostKeyChecking yes).
HOST_KEY_FILE=/etc/ssh/ssh_host_ed25519_key.pub
[ -r "$HOST_KEY_FILE" ] || die "$HOST_KEY_FILE illisible"
PI_HOST_KEY="$PI_HOST $(cut -d' ' -f1-2 "$HOST_KEY_FILE")"
ok "clé d'hôte : $(ssh-keygen -lf "$HOST_KEY_FILE" | cut -d' ' -f2)"

# ── 5. Secrets GitHub ────────────────────────────────────────────────────────
bold "5. Secrets GitHub ($REPO, environnement $ENV_NAME)"
declare -A SECRETS=(
  [PI_HOST]="$PI_HOST"
  [PI_USER]="$USER"
  [DEPLOY_PATH]="$DEPLOY_DIR"
  [PI_HOST_KEY]="$PI_HOST_KEY"
)

can_push=false
if [ "$PUSH" = auto ] && command -v gh >/dev/null && gh auth status >/dev/null 2>&1; then can_push=true; fi

if $can_push; then
  # Environnement restreint à `main` AVANT d'y déposer le moindre secret
  # (un PUT sans politique rouvrirait l'environnement à toutes les branches).
  echo '{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}' \
    | gh api -X PUT "repos/$REPO/environments/$ENV_NAME" --input - --silent
  gh api "repos/$REPO/environments/$ENV_NAME/deployment-branch-policies" --jq '.branch_policies[].name' | grep -qx main \
    || gh api -X POST "repos/$REPO/environments/$ENV_NAME/deployment-branch-policies" -f name=main -f type=branch --silent
  policies=$(gh api "repos/$REPO/environments/$ENV_NAME/deployment-branch-policies" --jq '.branch_policies[] | "\(.type // "branch"):\(.name)"')
  [ "$policies" = "branch:main" ] || die "politique de branches inattendue pour $ENV_NAME : $(echo $policies) — à corriger avant d'y déposer des secrets"
  ok "environnement $ENV_NAME limité à main"
  for name in "${!SECRETS[@]}"; do
    printf '%s' "${SECRETS[$name]}" | gh secret set "$name" --env "$ENV_NAME" --repo "$REPO"
    ok "$name"
  done
  gh secret set PI_SSH_KEY --env "$ENV_NAME" --repo "$REPO" <"$KEY_FILE"
  ok "PI_SSH_KEY"
  if gh secret list --env "$ENV_NAME" --repo "$REPO" | grep -q '^TS_OAUTH_SECRET'; then
    ok "TS_OAUTH_CLIENT_ID / TS_OAUTH_SECRET déjà présents"
  else
    echo "  Client OAuth Tailscale (console → Settings → OAuth clients, scope Auth Keys: Write, tag:ci)."
    ask ts_id "TS_OAUTH_CLIENT_ID (vide pour passer)" ""
    if [ -n "$ts_id" ]; then
      ask ts_secret "TS_OAUTH_SECRET (masqué)" "" secret
      printf '%s' "$ts_id" | gh secret set TS_OAUTH_CLIENT_ID --env "$ENV_NAME" --repo "$REPO"
      printf '%s' "$ts_secret" | gh secret set TS_OAUTH_SECRET --env "$ENV_NAME" --repo "$REPO"
      ok "TS_OAUTH_CLIENT_ID / TS_OAUTH_SECRET"
    else
      warn "secrets Tailscale à ajouter plus tard"
    fi
  fi
else
  # Pas de gh ici : on pousse depuis le PC, en lisant les valeurs à travers le tailnet
  # (rien n'est copié dans un fichier intermédiaire).
  warn "gh absent ou non connecté sur le Pi — à lancer depuis le PC (gh connecté, Tailscale actif) :"
  P="$USER@$PI_HOST"; E="--env $ENV_NAME --repo $REPO"
  cat <<CMDS

    echo '{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}' | gh api -X PUT repos/$REPO/environments/$ENV_NAME --input - --silent
    gh api -X POST repos/$REPO/environments/$ENV_NAME/deployment-branch-policies -f name=main -f type=branch --silent   # erreur 422 = déjà en place
    gh secret set PI_HOST     $E --body '$PI_HOST'
    gh secret set PI_USER     $E --body '$USER'
    gh secret set DEPLOY_PATH $E --body '$DEPLOY_DIR'
    gh secret set PI_HOST_KEY $E --body '$PI_HOST_KEY'
    ssh $P 'cat $KEY_FILE' | gh secret set PI_SSH_KEY $E
    gh secret set TS_OAUTH_CLIENT_ID $E      # saisie masquée
    gh secret set TS_OAUTH_SECRET    $E      # saisie masquée

CMDS
fi

# ── 6. Récapitulatif ─────────────────────────────────────────────────────────
bold "6. Reste à faire (console Tailscale → Access controls)"
cat <<ACL
    "tagOwners": { "tag:ci": ["autogroup:admin"] },
    "grants": [ { "src": ["tag:ci"], "dst": ["$PI_HOST"], "ip": ["tcp:22"] } ]
    (ou avec "acls" : { "action": "accept", "src": ["tag:ci"], "dst": ["$PI_HOST:22"] })
ACL
echo
echo "  Ensuite : merger la PR sur main → build arm64 → déploiement → /health."
echo "  Premier lancement manuel possible : cd $DEPLOY_DIR && docker compose pull && docker compose up -d"
